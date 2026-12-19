import { HELD_CHAT_IDLE_MS } from "../../domain/shared/chat_hold.js";
import type { CallEndReason } from "../../domain/shared/enums.js";
import { createCallSession } from "../../receptionist/call_session.js";
import type {
	CallerInput,
	CallSession,
	CallSummary,
	OutputEvent,
	SpokenResult,
} from "../../receptionist/types.js";
import { CallLock } from "./call_lock.js";
import { CaptureWork, watchSession } from "./capture_work.js";
import {
	applyEmbeddedReport,
	type DroppedReportCode,
	type SpokenReport,
} from "./embedded_report.js";
import { DEFAULT_LATE_INPUT_GRACE_MS, EndedCalls } from "./ended_calls.js";
import { BrainHttpError } from "./errors.js";
import { greetingEvents } from "./greeting_events.js";
import type {
	BegunInput,
	LiveCallsDeps,
	ResumeParams,
	StartParams,
	StartResult,
} from "./live_types.js";
import { OrphanPass } from "./orphan_pass.js";
import { endWithoutSession } from "./session_lost.js";
import { Tombstones } from "./tombstones.js";
import { turnStream } from "./turn_stream.js";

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

export const DEFAULT_MAX_ACTIVE_CALLS = 20;
export const DEFAULT_IDLE_SESSION_MS = 15 * 60_000;

export type * from "./live_types.js"; // the seven public types, unchanged

interface Live {
	id: string;
	providerKey: string;
	session: CallSession;
	lastActivityMs: number;
	/** K-07: serialises this call's turns (greeting included) and its /spoken reports. */
	lock: CallLock;
	ending: Promise<CallSummary> | undefined;
	/** BR-1: the running turn, and how to cut it. */
	running?: { turn_id: string | undefined; cut: () => void } | undefined;
	/** EC-8: when the end began (services clock), and whether `/end` ended it (late input). */
	ended_ms?: number;
	late: boolean;
	ready: Promise<string>;
}

interface CutBy {
	spoken?: SpokenReport | undefined;
	interrupt?: boolean | undefined;
}

const providerKey = (provider: string, id: string): string =>
	`${provider}\u0000${id}`;

export class LiveCalls {
	private readonly byProvider = new Map<string, Live>();
	private readonly byId = new Map<string, Live>();
	private readonly tombstones = new Tombstones();
	private readonly maxActive: number;
	private readonly idleMs: number;
	private readonly heldIdleMs: number;
	private readonly orphans: OrphanPass;
	private readonly ended: EndedCalls;
	readonly work: CaptureWork; // SB-1 r2 C1: capture work upstream of the spool

	constructor(private readonly deps: LiveCallsDeps) {
		this.work = deps.capture_work ?? new CaptureWork();
		this.maxActive = deps.limits?.max_active_calls ?? DEFAULT_MAX_ACTIVE_CALLS;
		this.idleMs = deps.limits?.idle_session_ms ?? DEFAULT_IDLE_SESSION_MS;
		// D-190: never shorter than the ordinary limit.
		this.heldIdleMs = Math.max(
			this.idleMs,
			deps.limits?.held_idle_session_ms ?? HELD_CHAT_IDLE_MS,
		);
		this.orphans = new OrphanPass(deps.services, deps.logger, this.idleMs);
		this.ended = new EndedCalls({
			now: () => this.nowMs(),
			grace_ms: deps.limits?.late_input_grace_ms ?? DEFAULT_LATE_INPUT_GRACE_MS,
			logger: deps.logger,
			io_timer: deps.io_timer,
			work: this.work,
		});
	}

	get idleSessionMs(): number {
		return this.idleMs;
	}

	/** D-190: how long a chat the owner holds may stay silent. */
	get heldIdleSessionMs(): number {
		return this.heldIdleMs;
	}

	get maxActiveCalls(): number {
		return this.maxActive;
	}

	/** Whether the call has a session here that has not begun to end. */
	isLive(id: string): boolean {
		const live = this.byId.get(id);
		return live !== undefined && live.ending === undefined;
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
		const endedId = this.tombstones.idOfProvider(key);
		if (endedId !== undefined) return { resumed: true, call_id: endedId };
		if (this.byProvider.size >= this.maxActive) {
			throw new BrainHttpError(429, "too_many_calls");
		}
		const { services } = this.deps;
		const session = this.sessionOf(params);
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
			late: false,
			ready,
		};
		this.byProvider.set(key, live);
		const release = (await claimed) ?? (() => {});
		const gone = new AbortController();
		const greeting = session.greet(gone.signal)[Symbol.asyncIterator]();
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
		// SBD-1, SCR-4: the greeting is closed first, then the turn lock released (greeting_events.ts).
		const running: NonNullable<Live["running"]> = {
			turn_id: undefined,
			cut: () => {
				if (live.running === running) lock.yieldTurn();
				gone.abort();
			},
		};
		live.running = running;
		const events = greetingEvents(first, greeting, () => {
			if (live.running === running) live.running = undefined;
			release();
			live.lastActivityMs = this.nowMs();
		});
		return {
			resumed: false,
			call_id: live.id,
			events: turnStream(events, running.cut),
		};
	}

	private sessionOf(params: StartParams): CallSession {
		const { llm, services } = this.deps;
		const client =
			typeof llm === "function"
				? llm({
						provider: params.provider,
						provider_call_id: params.provider_call_id,
					})
				: llm;
		const created = createCallSession(
			{
				services,
				llm: client,
				registry: this.deps.registry,
				lexicon: this.deps.lexicon,
				spool: this.deps.spool,
				monotonic_ms: this.deps.monotonic_ms,
				llm_timeout_ms: this.deps.llm_timeout_ms,
				...(this.deps.model_failures_tolerated === undefined
					? {}
					: { model_failures_tolerated: this.deps.model_failures_tolerated }),
				reply_judge: this.deps.reply_judge,
				reply_judge_timeout_ms: this.deps.reply_judge_timeout_ms,
				...(this.deps.logger === undefined ? {} : { logger: this.deps.logger }),
				...(this.deps.io_timer === undefined
					? {}
					: { io_timer: this.deps.io_timer }),
				...(this.deps.owner_alerts === undefined
					? {}
					: { owner_alerts: this.deps.owner_alerts }),
				...(this.deps.live_requests === undefined
					? {}
					: { live_requests: this.deps.live_requests }),
			},
			{ ...params, is_simulated: false },
		);
		return watchSession(created, this.work);
	}

	/**
	 * D-189: takes up an open web chat the owner holds (a restart lost its session). No greeting,
	 * no new row: the session stands in for the stored call, held from its first turn. False, with
	 * nothing kept, when the call is already here or ended here, the slots are full, or the
	 * database no longer says the chat is held.
	 */
	async resume(params: ResumeParams): Promise<boolean> {
		const key = providerKey(params.provider, params.provider_call_id);
		if (
			this.byProvider.has(key) ||
			this.byId.has(params.call_id) ||
			this.tombstones.idOfProvider(key) !== undefined ||
			this.tombstones.get(params.call_id) !== undefined ||
			this.byProvider.size >= this.maxActive
		)
			return false;
		const { call_id, last_activity_ms, ...start } = params;
		const session = this.sessionOf({
			...start,
			to_e164: null,
			channel: "text",
		});
		const live: Live = {
			id: call_id,
			providerKey: key,
			session,
			lastActivityMs: last_activity_ms,
			lock: new CallLock(),
			ending: undefined,
			late: false,
			ready: Promise.resolve(call_id),
		};
		// Held before the first await, as start() does: a second resume or start finds it.
		this.byProvider.set(key, live);
		const release = await live.lock.acquireTurn();
		let resumed = false;
		try {
			resumed = (await session.resumeHeld?.(call_id)) === true;
		} finally {
			release?.();
			if (resumed) this.byId.set(call_id, live);
			else this.byProvider.delete(key);
		}
		return resumed;
	}

	/** A live session that can take work, or a 404 for anything else (unknown, ended, ending). */
	private liveOrNotFound(id: string, opts: { touch?: boolean } = {}): Live {
		const live = this.byId.get(id);
		if (live === undefined || live.ending !== undefined) {
			throw new BrainHttpError(404, "call_not_found");
		}
		if (opts.touch !== false) live.lastActivityMs = this.nowMs();
		return live;
	}

	/**
	 * Runs one turn-producing operation. The turn lock is claimed synchronously, before any
	 * await: a second turn at the same time is refused (409), and a turn queued behind a
	 * report starts once the report is done. The generator's `finally` releases the lock on
	 * every path (finished, failed, or abandoned by a client that went away). BR-1: a stream
	 * given up early, or cut by the caller's next words, aborts the turn and runs it to its end
	 * (turn_stream.ts); the next turn then waits for that instead of being refused.
	 */
	turn(
		id: string,
		run: (
			session: CallSession,
			signal: AbortSignal,
		) => AsyncIterable<OutputEvent>,
		afterEnd?: (live: Live) => Promise<never> | undefined,
		opts: { quiet?: boolean } = {},
	): AsyncGenerator<OutputEvent> {
		// A quiet turn (an owner-request poll) counts as activity only if it says or does something
		// (a bare turn_end is not).
		const quiet = opts.quiet === true;
		const live = this.liveOrNotFound(id, { touch: !quiet });
		const claimed = live.lock.acquireTurn();
		const nowMs = (): number => this.nowMs();
		const gone = new AbortController();
		const running: NonNullable<Live["running"]> = {
			turn_id: undefined,
			cut: () => {
				if (live.running === running) live.lock.yieldTurn();
				gone.abort();
			},
		};
		let said = false;
		async function* events(): AsyncGenerator<OutputEvent> {
			const release = await claimed;
			if (release === undefined)
				throw new BrainHttpError(409, "turn_in_progress");
			try {
				// The call may have ended while this turn waited behind a report.
				if (live.ending !== undefined) {
					await afterEnd?.(live);
					throw new BrainHttpError(404, "call_not_found");
				}
				live.running = running;
				for await (const event of run(live.session, gone.signal)) {
					if (event.type === "say") running.turn_id = event.turn_id;
					if (event.type !== "turn_end") said = true;
					yield event;
				}
			} finally {
				if (live.running === running) live.running = undefined;
				release();
				if (!quiet || said) live.lastActivityMs = nowMs();
			}
		}
		return turnStream(events(), running.cut);
	}

	/** BR-1: the caller's new words cut the running turn (said so, or its report says so). */
	private cutRunning(live: Live | undefined, by: CutBy): void {
		const running = live?.running;
		if (running === undefined) return;
		const reported =
			by.spoken?.was_interrupted === true &&
			by.spoken.turn_id === running.turn_id;
		if (by.interrupt === true || reported) running.cut();
	}

	/**
	 * One caller input. A report carried with it is applied first, inside the turn and under
	 * its lock (see embedded_report.ts); a dropped report never stops the input.
	 */
	beginInput(
		id: string,
		input: CallerInput,
		spoken?: SpokenReport,
		interrupt?: boolean,
	): BegunInput {
		let dropped: DroppedReportCode | undefined;
		// EC-8: input after `/end` is kept (202) within the grace, refused (410) after it.
		const late = (live?: Live) => this.ended.keepLate(id, input, live);
		const known = this.byId.get(id);
		if (this.endedByTransport(id, known))
			return { events: settleLate(() => late(known)), droppedReport: () => {} };
		if (known?.ending === undefined)
			this.cutRunning(known, { spoken, interrupt });
		const events = this.turn(
			id,
			async function* (session, signal) {
				if (spoken !== undefined)
					dropped = await applyEmbeddedReport(session, spoken);
				yield* session.handleInput(input, signal);
			},
			(live) => (live.late ? late(live) : undefined),
		);
		return { events, droppedReport: () => dropped };
	}

	/** EC-8: `/end` ended the call here (its session is kept, or only its summary is). */
	private endedHere(id: string): boolean {
		return this.ended.has(id) || this.tombstones.get(id)?.late === true;
	}

	/** `/end` ended the call here, or is ending it. */
	private endedByTransport(id: string, known: Live | undefined): boolean {
		return known === undefined
			? this.endedHere(id)
			: known.late && known.ending !== undefined;
	}

	transferResult(
		id: string,
		result: "connected" | "failed",
	): AsyncGenerator<OutputEvent> {
		const late = (live?: Live) => this.ended.keepLateTransfer(id, result, live);
		const known = this.byId.get(id);
		if (this.endedByTransport(id, known)) return settleLate(() => late(known));
		return this.turn(
			id,
			(session, signal) => session.noteTransferResult(result, signal),
			(live) => (live.late ? late(live) : undefined),
		);
	}

	/**
	 * D-165: a turn that carries out only the owner's open requests (web chat polls for them). A
	 * call whose turn is running answers nothing now (the next turn takes the requests); an unknown
	 * or ended call is a 404.
	 */
	ownerTurn(id: string): AsyncGenerator<OutputEvent> | undefined {
		// FL-331: a poll is not activity. Only a turn that says something keeps the call alive, so
		// a chat tab left open does not hold an idle session forever.
		const live = this.liveOrNotFound(id, { touch: false });
		if (live.lock.busy || live.session.ownerTurn === undefined)
			return undefined;
		return this.turn(
			id,
			async function* (session, signal) {
				if (session.ownerTurn !== undefined) yield* session.ownerTurn(signal);
			},
			undefined,
			{ quiet: true },
		);
	}

	/** A /spoken report: it waits behind the running turn and earlier reports of the call. */
	async noteSpoken(
		id: string,
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
	): Promise<SpokenResult> {
		const known = this.byId.get(id);
		const late = (live?: Live) =>
			this.ended.keepLateReport(id, turnId, spoken, live);
		if (this.endedByTransport(id, known)) return late(known);
		const live = this.liveOrNotFound(id);
		const release = await live.lock.acquireReport();
		try {
			// The call may have ended while this report waited.
			if (live.ending !== undefined) {
				if (live.late) return await late(live);
				throw new BrainHttpError(404, "call_not_found");
			}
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
		if (live !== undefined) {
			live.late = true;
			return { ...(await this.finalize(live, reason)) };
		}
		const tomb = this.tombstones.get(id);
		if (tomb !== undefined) return { ...tomb.summary };
		return endWithoutSession(this.deps.services, id, reason);
	}

	/** EC-8: a failed end() keeps the session; an ended one is kept by `ended` (ended_calls.ts). */
	private finalize(live: Live, reason: CallEndReason): Promise<CallSummary> {
		live.ending ??= this.work.track(this.ending(live, reason)); // SB-1 r2 C1: counted
		return live.ending;
	}

	private async ending(
		live: Live,
		reason: CallEndReason,
	): Promise<CallSummary> {
		live.ended_ms ??= this.nowMs();
		const summary = await live.session.end(reason).catch((error: unknown) => {
			live.ending = undefined;
			throw error;
		});
		this.byId.delete(live.id);
		this.byProvider.delete(live.providerKey);
		const { providerKey, late } = live;
		this.tombstones.remember(live.id, { providerKey, summary, late });
		this.ended.add(live.id, live.session, live.ended_ms, live.late);
		return summary;
	}

	/**
	 * Finalizes sessions idle for at least idle_session_ms with end reason provider_failure;
	 * then (task 13) closes the pending actions of open calls with no session here (every call
	 * this process holds, started or starting, is live) and idle (ruling S; orphan_pass.ts).
	 * With `wait` false (the scheduled sweep) that pass is not awaited: on one PGlite connection
	 * it would queue behind a busy call's open transaction. It never rejects. SB-1 r2 C1: counted.
	 */
	sweepIdle(wait = true): Promise<void> {
		return this.work.track(this.sweep(wait));
	}

	private async sweep(wait: boolean): Promise<void> {
		const now = this.nowMs();
		const idle = [...this.byId.values()].filter(
			(live) =>
				!live.lock.busy &&
				live.ending === undefined &&
				// D-190 (FL-338): a chat the owner holds has its own, longer limit.
				now - live.lastActivityMs >=
					(live.session.ownerHolds === true ? this.heldIdleMs : this.idleMs),
		);
		await this.endMany(idle, "provider_failure", "idle_session_finalized");
		// EC-8: due capture retries and the grace's end ride this tick (never a timer of their own).
		// ER-1: beside the orphan pass, never before it (a stuck capture never delays it).
		const keeping = this.ended.tick().catch(() => undefined);
		const held = [...this.byProvider.values()].map((l) => l.session.callId);
		const live = [...this.byId.keys(), ...held];
		await this.orphans.run(live, wait);
		await keeping;
	}

	/** Shutdown: every live session is finalized; each unwritten capture gets one last try. */
	async endAll(reason: CallEndReason): Promise<void> {
		await this.suspendHeld();
		await this.endMany(
			[...this.byId.values()],
			reason,
			"session_finalized_on_shutdown",
		);
		await this.ended.shutdown();
	}

	/**
	 * D-189: at a shutdown a chat the owner holds is not ended: its session is dropped and its call
	 * row stays open for the next process (resume). A session that cannot say it is safe to drop
	 * (a turn running, something owed to storage, the record unreadable) is ended like the rest.
	 */
	private async suspendHeld(): Promise<void> {
		for (const live of [...this.byId.values()]) {
			if (live.ending !== undefined || live.session.ownerHolds !== true)
				continue;
			const release = await live.lock.acquireTurn();
			if (release === undefined) continue;
			try {
				if (
					live.ending !== undefined ||
					(await live.session.suspendHeld?.()) !== true
				)
					continue;
				this.byId.delete(live.id);
				this.byProvider.delete(live.providerKey);
				this.deps.logger?.warn(
					{ call_id: live.id, event: "held_chat_kept_for_restart" },
					"held chat kept for restart",
				);
			} catch {
				// Not safe to drop: it is ended below.
			} finally {
				release();
			}
		}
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

/** A stream whose first step settles a late input (it always throws: 202 or 410). */
async function* settleLate(keep: () => Promise<never>): AsyncGenerator<never> {
	yield await keep();
}
