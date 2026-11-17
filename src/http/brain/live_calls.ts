import type { LlmClient } from "../../adapters/llm/port.js";
import type { ReplyJudge } from "../../adapters/reply_judge/port.js";
import type { LeadSpool } from "../../adapters/spool/port.js";
import type { EmergencyLexicon } from "../../domain/safety/index.js";
import type { CallEndReason } from "../../domain/shared/enums.js";
import { createCallSession } from "../../receptionist/call_session.js";
import type { OwnerAlerts } from "../../receptionist/owner_alerts.js";
import type {
	CallerInput,
	CallSession,
	CallSummary,
	OutputEvent,
	SessionLogger,
	SpokenResult,
} from "../../receptionist/types.js";
import type { ServiceDeps } from "../../services/deps.js";
import type { ToolRegistry } from "../../tools/registry.js";
import { CallLock } from "./call_lock.js";
import {
	applyEmbeddedReport,
	type DroppedReportCode,
	type SpokenReport,
} from "./embedded_report.js";
import { BrainHttpError } from "./errors.js";
import { OrphanPass } from "./orphan_pass.js";
import { endWithoutSession } from "./session_lost.js";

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
	/** D-030 round 3: every session's owner alerts go through the app's one tracker. */
	owner_alerts?: OwnerAlerts;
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

/** An input's turn, and the code of the report it carried when that report was dropped. */
export interface BegunInput {
	events: AsyncGenerator<OutputEvent>;
	droppedReport(): DroppedReportCode | undefined;
}

interface Live {
	id: string;
	providerKey: string;
	session: CallSession;
	lastActivityMs: number;
	/** K-07: serialises this call's turns (greeting included) and its /spoken reports. */
	lock: CallLock;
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
	private readonly orphans: OrphanPass;

	constructor(private readonly deps: LiveCallsDeps) {
		this.maxActive = deps.limits?.max_active_calls ?? DEFAULT_MAX_ACTIVE_CALLS;
		this.idleMs = deps.limits?.idle_session_ms ?? DEFAULT_IDLE_SESSION_MS;
		this.orphans = new OrphanPass(deps.services, deps.logger, this.idleMs);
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
				...(this.deps.owner_alerts === undefined
					? {}
					: { owner_alerts: this.deps.owner_alerts }),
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
		const lock = new CallLock();
		// The greeting is this call's first turn; a fresh lock grants it at once.
		const claimed = lock.acquireTurn();
		const live: Live = {
			id: "",
			providerKey: key,
			session,
			lastActivityMs: this.nowMs(),
			lock,
			ending: undefined,
			ready,
		};
		this.byProvider.set(key, live);
		const release = (await claimed) ?? (() => {});
		const greeting = session.greet()[Symbol.asyncIterator]();
		let first: IteratorResult<OutputEvent>;
		try {
			first = await greeting.next();
		} catch (error) {
			release();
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
				release();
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

	/**
	 * Runs one turn-producing operation. The turn lock is claimed synchronously, before any
	 * await: a second turn at the same time is refused (409), and a turn queued behind a
	 * report starts once the report is done. The generator's `finally` releases the lock on
	 * every path (finished, failed, or abandoned by a client that went away).
	 */
	turn(
		id: string,
		run: (session: CallSession) => AsyncIterable<OutputEvent>,
	): AsyncGenerator<OutputEvent> {
		const live = this.liveOrNotFound(id);
		const claimed = live.lock.acquireTurn();
		const nowMs = (): number => this.nowMs();
		async function* events(): AsyncGenerator<OutputEvent> {
			const release = await claimed;
			if (release === undefined)
				throw new BrainHttpError(409, "turn_in_progress");
			try {
				// The call may have ended while this turn waited behind a report.
				if (live.ending !== undefined)
					throw new BrainHttpError(404, "call_not_found");
				yield* run(live.session);
			} finally {
				release();
				live.lastActivityMs = nowMs();
			}
		}
		return events();
	}

	/**
	 * One caller input. A report carried with it is applied first, inside the turn and under
	 * its lock (see embedded_report.ts); a dropped report never stops the input.
	 */
	beginInput(
		id: string,
		input: CallerInput,
		spoken?: SpokenReport,
	): BegunInput {
		let dropped: DroppedReportCode | undefined;
		const events = this.turn(id, async function* (session) {
			if (spoken !== undefined)
				dropped = await applyEmbeddedReport(session, spoken);
			yield* session.handleInput(input);
		});
		return { events, droppedReport: () => dropped };
	}

	transferResult(
		id: string,
		result: "connected" | "failed",
	): AsyncGenerator<OutputEvent> {
		return this.turn(id, (session) => session.noteTransferResult(result));
	}

	/** A /spoken report: it waits behind the running turn and earlier reports of the call. */
	async noteSpoken(
		id: string,
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
	): Promise<SpokenResult> {
		const live = this.liveOrNotFound(id);
		const release = await live.lock.acquireReport();
		try {
			// The call may have ended while this report waited.
			if (live.ending !== undefined)
				throw new BrainHttpError(404, "call_not_found");
			return await live.session.noteSpoken(turnId, spoken);
		} finally {
			release();
			live.lastActivityMs = this.nowMs();
		}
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
		return endWithoutSession(this.deps.services, id, reason);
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

	/**
	 * Finalizes sessions idle for at least idle_session_ms with end reason provider_failure;
	 * then (task 13) closes the pending actions of open calls with no session here (every call
	 * this process holds, started or starting, is live) and idle (ruling S; orphan_pass.ts).
	 * With `wait` false (the scheduled sweep) that pass is not awaited: on one PGlite connection
	 * it would queue behind a busy call's open transaction. It never rejects.
	 */
	async sweepIdle(wait = true): Promise<void> {
		const now = this.nowMs();
		const idle = [...this.byId.values()].filter(
			(live) =>
				!live.lock.busy &&
				live.ending === undefined &&
				now - live.lastActivityMs >= this.idleMs,
		);
		await this.endMany(idle, "provider_failure", "idle_session_finalized");
		const held = [...this.byProvider.values()].map((l) => l.session.callId);
		const live = [...this.byId.keys(), ...held];
		await this.orphans.run(live, wait);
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
