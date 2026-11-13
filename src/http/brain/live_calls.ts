import type { LlmClient } from "../../adapters/llm/port.js";
import type { ReplyJudge } from "../../adapters/reply_judge/port.js";
import type { LeadSpool } from "../../adapters/spool/port.js";
import type { EmergencyLexicon } from "../../domain/safety/index.js";
import type { CallEndReason } from "../../domain/shared/enums.js";
import { createCallSession } from "../../receptionist/call_session.js";
import type {
	CallerInput,
	CallSession,
	CallSummary,
	OutputEvent,
	SessionLogger,
} from "../../receptionist/types.js";
import { endCall, getCallDetail } from "../../services/calls.js";
import type { ServiceDeps } from "../../services/deps.js";
import type { ToolRegistry } from "../../tools/registry.js";
import { BrainHttpError } from "./errors.js";

/**
 * Live sessions of this process.
 *
 * SINGLE-PROCESS STATE. Sessions exist only in this process's memory. A restart loses every
 * live session; the transport then calls `/end` for each call, which still works because a
 * call id with no session is ended through the services (the call row is finalized; the
 * in-memory transcript, fact ledger and any unconfirmed read-back are gone). Input for such
 * a call is a 404. Running two brain processes behind one transport would split sessions
 * and is not supported.
 */

export interface CallStartInfo {
	provider: string;
	provider_call_id: string;
}

export type LlmSource = LlmClient | ((call: CallStartInfo) => LlmClient);

export interface BrainLimits {
	max_active_calls?: number;
	idle_session_ms?: number;
}

export const DEFAULT_MAX_ACTIVE_CALLS = 20;
export const DEFAULT_IDLE_SESSION_MS = 15 * 60_000;
const MAX_TOMBSTONES = 1000;

export interface LiveCallsDeps {
	services: ServiceDeps;
	llm: LlmSource;
	registry: ToolRegistry;
	lexicon: EmergencyLexicon;
	spool: LeadSpool;
	logger?: SessionLogger;
	monotonic_ms: () => number;
	llm_timeout_ms: number;
	reply_judge: ReplyJudge;
	reply_judge_timeout_ms: number;
	limits?: BrainLimits;
}

export interface StartParams {
	provider: string;
	provider_call_id: string;
	from_e164: string | null;
	to_e164: string | null;
}

export type StartResult =
	| { resumed: true; call_id: string }
	| {
			resumed: false;
			call_id: string;
			events: AsyncGenerator<OutputEvent>;
	  };

interface Live {
	id: string;
	providerKey: string;
	session: CallSession;
	lastActivityMs: number;
	busy: boolean;
	ending: Promise<CallSummary> | undefined;
	ready: Promise<string>;
}

interface Tombstone {
	providerKey: string;
	summary: CallSummary;
}

const providerKey = (provider: string, id: string): string =>
	`${provider}\u0000${id}`;

export class LiveCalls {
	private readonly byProvider = new Map<string, Live>();
	private readonly byId = new Map<string, Live>();
	private readonly tombstones = new Map<string, Tombstone>();
	private readonly tombstoneByProvider = new Map<string, string>();
	private readonly maxActive: number;
	private readonly idleMs: number;

	constructor(private readonly deps: LiveCallsDeps) {
		this.maxActive = deps.limits?.max_active_calls ?? DEFAULT_MAX_ACTIVE_CALLS;
		this.idleMs = deps.limits?.idle_session_ms ?? DEFAULT_IDLE_SESSION_MS;
	}

	get idleSessionMs(): number {
		return this.idleMs;
	}

	activeCount(): number {
		return this.byProvider.size;
	}

	private nowMs(): number {
		return this.deps.services.clock.now().getTime();
	}

	async start(params: StartParams): Promise<StartResult> {
		const key = providerKey(params.provider, params.provider_call_id);
		const existing = this.byProvider.get(key);
		if (existing !== undefined) {
			existing.lastActivityMs = this.nowMs();
			return { resumed: true, call_id: await existing.ready };
		}
		const endedId = this.tombstoneByProvider.get(key);
		if (endedId !== undefined) return { resumed: true, call_id: endedId };
		if (this.byProvider.size >= this.maxActive) {
			throw new BrainHttpError(429, "too_many_calls");
		}
		const { llm, services } = this.deps;
		const client =
			typeof llm === "function"
				? llm({
						provider: params.provider,
						provider_call_id: params.provider_call_id,
					})
				: llm;
		const session = createCallSession(
			{
				services,
				llm: client,
				registry: this.deps.registry,
				lexicon: this.deps.lexicon,
				spool: this.deps.spool,
				monotonic_ms: this.deps.monotonic_ms,
				llm_timeout_ms: this.deps.llm_timeout_ms,
				reply_judge: this.deps.reply_judge,
				reply_judge_timeout_ms: this.deps.reply_judge_timeout_ms,
				...(this.deps.logger === undefined ? {} : { logger: this.deps.logger }),
			},
			{ ...params, is_simulated: false },
		);
		let resolveReady: (id: string) => void = () => {};
		let rejectReady: (error: unknown) => void = () => {};
		const ready = new Promise<string>((resolve, reject) => {
			resolveReady = resolve;
			rejectReady = reject;
		});
		ready.catch(() => {});
		const live: Live = {
			id: "",
			providerKey: key,
			session,
			lastActivityMs: this.nowMs(),
			busy: true,
			ending: undefined,
			ready,
		};
		this.byProvider.set(key, live);
		const greeting = session.greet()[Symbol.asyncIterator]();
		let first: IteratorResult<OutputEvent>;
		try {
			first = await greeting.next();
		} catch (error) {
			this.byProvider.delete(key);
			rejectReady(error);
			await session.end("internal_failure").catch(() => undefined);
			throw error;
		}
		// With the database down the session runs in spool mode and has no call row: the brain issues the handle.
		live.id = session.callId !== "" ? session.callId : services.ids.uuid();
		this.byId.set(live.id, live);
		resolveReady(live.id);
		const nowMs = (): number => this.nowMs();
		async function* events(): AsyncGenerator<OutputEvent> {
			try {
				let current = first;
				while (current.done !== true) {
					yield current.value;
					current = await greeting.next();
				}
			} finally {
				live.busy = false;
				live.lastActivityMs = nowMs();
			}
		}
		return { resumed: false, call_id: live.id, events: events() };
	}

	/** A live session that can take work, or a 404 for anything else (unknown, ended, ending). */
	private liveOrNotFound(id: string): Live {
		const live = this.byId.get(id);
		if (live === undefined || live.ending !== undefined) {
			throw new BrainHttpError(404, "call_not_found");
		}
		live.lastActivityMs = this.nowMs();
		return live;
	}

	/** Runs one turn-producing operation; a second one at the same time is refused. */
	turn(
		id: string,
		run: (session: CallSession) => AsyncIterable<OutputEvent>,
	): AsyncGenerator<OutputEvent> {
		const live = this.liveOrNotFound(id);
		if (live.busy) throw new BrainHttpError(409, "turn_in_progress");
		live.busy = true;
		const nowMs = (): number => this.nowMs();
		async function* events(): AsyncGenerator<OutputEvent> {
			try {
				yield* run(live.session);
			} finally {
				live.busy = false;
				live.lastActivityMs = nowMs();
			}
		}
		return events();
	}

	handleInput(id: string, input: CallerInput): AsyncGenerator<OutputEvent> {
		return this.turn(id, (session) => session.handleInput(input));
	}

	transferResult(
		id: string,
		result: "connected" | "failed",
	): AsyncGenerator<OutputEvent> {
		return this.turn(id, (session) => session.noteTransferResult(result));
	}

	async noteSpoken(
		id: string,
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
	): Promise<void> {
		const live = this.liveOrNotFound(id);
		await live.session.noteSpoken(turnId, spoken);
	}

	/** Ends a call: through its session when there is one, through the services when the session is gone. */
	async end(
		id: string,
		reason: CallEndReason,
	): Promise<Record<string, unknown>> {
		const live = this.byId.get(id);
		if (live !== undefined) return { ...(await this.finalize(live, reason)) };
		const tomb = this.tombstones.get(id);
		if (tomb !== undefined) return { ...tomb.summary };
		return this.endWithoutSession(id, reason);
	}

	private finalize(live: Live, reason: CallEndReason): Promise<CallSummary> {
		live.ending ??= (async () => {
			try {
				const summary = await live.session.end(reason);
				this.remember(live, summary);
				return summary;
			} finally {
				this.byId.delete(live.id);
				this.byProvider.delete(live.providerKey);
			}
		})();
		return live.ending;
	}

	private remember(live: Live, summary: CallSummary): void {
		this.tombstones.set(live.id, { providerKey: live.providerKey, summary });
		this.tombstoneByProvider.set(live.providerKey, live.id);
		while (this.tombstones.size > MAX_TOMBSTONES) {
			const oldest = this.tombstones.keys().next().value;
			if (oldest === undefined) break;
			const gone = this.tombstones.get(oldest);
			this.tombstones.delete(oldest);
			if (gone !== undefined) this.tombstoneByProvider.delete(gone.providerKey);
		}
	}

	private async endWithoutSession(
		id: string,
		reason: CallEndReason,
	): Promise<Record<string, unknown>> {
		const { services } = this.deps;
		const before = await getCallDetail(services, id);
		if (!before.ok) throw new BrainHttpError(404, "call_not_found");
		await endCall(services, id, reason);
		const detail = await getCallDetail(services, id);
		if (!detail.ok) throw new BrainHttpError(404, "call_not_found");
		const ids = (entity: string, actions?: readonly string[]): string[] => [
			...new Set(
				detail.value.audit_events
					.filter(
						(e) =>
							e.entityType === entity &&
							e.entityId !== null &&
							(actions === undefined || actions.includes(e.action)),
					)
					.map((e) => e.entityId as string),
			),
		];
		return {
			call_id: id,
			end_reason: detail.value.call.endReason ?? reason,
			contact_id: detail.value.call.contactId,
			lead_ids: ids("lead", ["lead_created"]),
			appointment_ids: ids("appointment"),
			task_ids: ids("task", ["task_created"]),
			product_request_ids: ids("product_request"),
			is_urgent: detail.value.call.urgent,
			turn_count: detail.value.turns.length,
			metrics: [],
			session_lost: true,
		};
	}

	/** Finalizes sessions idle for at least idle_session_ms with end reason provider_failure. */
	async sweepIdle(): Promise<void> {
		const now = this.nowMs();
		const idle = [...this.byId.values()].filter(
			(live) =>
				!live.busy &&
				live.ending === undefined &&
				now - live.lastActivityMs >= this.idleMs,
		);
		await this.endMany(idle, "provider_failure", "idle_session_finalized");
	}

	/** Shutdown: every live session is finalized. */
	async endAll(reason: CallEndReason): Promise<void> {
		await this.endMany(
			[...this.byId.values()],
			reason,
			"session_finalized_on_shutdown",
		);
	}

	private async endMany(
		lives: Live[],
		reason: CallEndReason,
		event: string,
	): Promise<void> {
		await Promise.all(
			lives.map(async (live) => {
				try {
					await this.finalize(live, reason);
					this.deps.logger?.warn({ call_id: live.id, event }, event);
				} catch (error) {
					this.deps.logger?.warn(
						{
							call_id: live.id,
							event: `${event}_failed`,
							error_class:
								error instanceof Error ? error.constructor.name : typeof error,
						},
						`${event} failed`,
					);
				}
			}),
		);
	}
}
