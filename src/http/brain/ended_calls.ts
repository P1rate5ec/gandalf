import {
	bounded,
	type IoTimer,
	realIoTimer,
} from "../../receptionist/io_bound.js";
import type {
	CallerInput,
	CallSession,
	OutputEvent,
	SessionLogger,
	SpokenResult,
} from "../../receptionist/types.js";
import type { CaptureWork } from "./capture_work.js";
import { BrainHttpError } from "./errors.js";

/*
 * Task 15 rebuild (D-027), EC-8 and the review's OR-4: what the brain keeps of a call after `/end`.
 *
 * - Late input. For `late_input_grace_ms` after the end (default 60 s, by the services' clock,
 *   measured from the moment `/end` arrived) caller input is screened and kept by the session
 *   (`keepInputAfterEnd`: never spoken, no model call, no tool) and answered 202 `call_ended`.
 *   After the grace it is refused with 410 `call_ended` and one `late_input_refused` log line
 *   (the call id only). BR-3: a late `/spoken` (it can only shorten the record) and a late transfer
 *   result (recorded, never answered) are taken within the same grace.
 * - The capture. A call whose spool write failed at the end (the database was down and the spool
 *   refused writes) is kept until a write lands. The end's failure is logged once at error level
 *   (`spool_capture_unwritten`). Retries ride the brain's scheduled tick and are due by the
 *   services' clock: 30 s, 60 s, then every 120 s. At 30 minutes after the end a last try is made
 *   and, if it fails, the capture is given up with one error-level `spool_capture_abandoned` line
 *   (the call id and the number of tries) and freed. At shutdown each unwritten capture gets one
 *   last try, and the same line when it fails; nothing is retried after shutdown.
 * - The bound. At most MAX_ENDED sessions are kept. Past it the oldest entry with nothing left to
 *   write is dropped first; when every entry still holds an unwritten capture, the oldest gets one
 *   last try (ER-5) and is given up (logged as above) only when it fails. Late input, retries and
 *   shutdown tries of one session run one at a time (a queue per session), so two writes never
 *   race.
 * - No wait without limit (ER-1). Every try is bounded by the injected timer (`io_timer`), and
 *   the tries of different entries run side by side: one stuck entry blocks no other entry, no
 *   other call's late input, not the brain's orphan pass (live_calls.ts runs it beside this tick)
 *   and not shutdown. An entry whose try is still running is not tried again until it settles.
 * - Sweep SB-1 r2 C1: every queue item (a try, late input) is counted in `work` (capture_work.ts)
 *   from the moment it is queued until it settles, after shutdown too: the brain's spool lock is
 *   released only when none is outstanding.
 *
 * Logs carry the call id, an event name and counts: never caller data or error messages.
 */

export const DEFAULT_LATE_INPUT_GRACE_MS = 60_000;
/** Sessions kept after their end, at most (memory bound under a flood of ended calls). */
export const MAX_ENDED = 500;
const RETRY_DELAYS_MS = [30_000, 60_000, 120_000] as const;
/** A capture is given up this long after the end (the coordinator's bound: 10 min to 1 hour). */
export const GIVE_UP_AFTER_MS = 30 * 60_000;

/** The brain's log surface: `error` when the logger has one (pino does), else `warn`. */
export interface BrainLogger extends SessionLogger {
	error?(fields: Record<string, unknown>, message: string): void;
}

interface EndingCall {
	session: CallSession;
	ended_ms?: number | undefined;
}

interface Capture {
	tries: number;
	due_ms: number;
	give_up_ms: number;
}

interface Entry {
	id: string;
	session: CallSession;
	ended_ms: number;
	/** Ended by `/end`: late input is kept within the grace (an idle sweep's end is not). */
	late: boolean;
	capture: Capture | undefined;
	/** `spool_capture_unwritten` is logged once per call. */
	logged: boolean;
	/** A try of this entry is still running (bounded for the keeper, maybe not settled). */
	busy: boolean;
	/** ER-5: the last try before a capacity give-up was started. */
	lastTry: boolean;
}

const queues = new WeakMap<CallSession, Promise<unknown>>();

/** Runs `run` after everything queued for the session before it (late input, a retry). */
function onQueue<T>(
	session: CallSession,
	run: () => Promise<T>,
	work: CaptureWork | undefined,
): Promise<T> {
	const next = (queues.get(session) ?? Promise.resolve()).then(run, run);
	queues.set(
		session,
		next.catch(() => undefined),
	);
	return work?.track(next) ?? next;
}

async function drain(events: AsyncIterable<OutputEvent>): Promise<void> {
	for await (const _event of events) {
		// The session emits nothing after the end; the turn is run to its end.
	}
}

const unwritten = (session: CallSession): boolean =>
	session.captureUnwritten?.() === true;

export class EndedCalls {
	private readonly entries = new Map<string, Entry>();
	private stopped = false;

	constructor(
		private readonly opts: {
			now: () => number;
			grace_ms: number;
			logger?: BrainLogger | undefined;
			io_timer?: IoTimer | undefined;
			work?: CaptureWork | undefined;
		},
	) {}

	private get timer(): IoTimer {
		return this.opts.io_timer ?? realIoTimer;
	}

	get size(): number {
		return this.entries.size;
	}

	/** `/end` ended the call and its session is still kept. */
	has(id: string): boolean {
		return this.entries.get(id)?.late === true;
	}

	/** A session whose end() resolved: kept for the grace, and until its capture is written. */
	add(id: string, session: CallSession, ended_ms: number, late: boolean): void {
		const entry: Entry = {
			id,
			session,
			ended_ms,
			late,
			capture: undefined,
			logged: false,
			busy: false,
			lastTry: false,
		};
		this.entries.delete(id);
		this.entries.set(id, entry);
		this.track(entry);
		if (this.stopped) void this.lastTry(entry, "shutdown");
		this.bound();
	}

	/**
	 * Input for a call that has ended (`ending`: the session whose end() is still running).
	 * Always throws: 202 when the input was kept, 410 after the grace.
	 */
	async keepLate(
		id: string,
		input: CallerInput,
		ending?: EndingCall,
	): Promise<never> {
		await this.late(id, (s) => drain(s.handleInput(input)), ending);
		throw new BrainHttpError(202, "call_ended");
	}

	/** BR-3: a transfer result for a call that has ended. Always throws: 202, or 410 after the grace. */
	async keepLateTransfer(
		id: string,
		result: "connected" | "failed",
		ending?: EndingCall,
	): Promise<never> {
		await this.late(id, (s) => drain(s.noteTransferResult(result)), ending);
		throw new BrainHttpError(202, "call_ended");
	}

	/** BR-3: a report of what was heard of a call that has ended; it can only shorten the record. */
	keepLateReport(
		id: string,
		turnId: string,
		spoken: { text: string; was_interrupted: boolean },
		ending?: EndingCall,
	): Promise<SpokenResult> {
		return this.late(id, (s) => s.applySpokenReport(turnId, spoken), ending);
	}

	private async late<T>(
		id: string,
		run: (session: CallSession) => Promise<T>,
		ending: EndingCall | undefined,
	): Promise<T> {
		const kept = this.entries.get(id);
		const entry = kept?.late === true ? kept : undefined;
		const held = ending ?? entry;
		const now = this.opts.now();
		if (
			held === undefined ||
			now - (held.ended_ms ?? now) > this.opts.grace_ms
		) {
			this.opts.logger?.warn(
				{ call_id: id, event: "late_input_refused" },
				"input after the end of the call refused",
			);
			throw new BrainHttpError(410, "call_ended");
		}
		const { session } = held;
		let answer: T;
		try {
			answer = await onQueue(session, () => run(session), this.opts.work);
		} catch (error) {
			this.error(
				{
					call_id: id,
					event: "late_input_failed",
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
				},
				"input after the end of the call could not be kept",
			);
			throw error;
		}
		if (entry !== undefined) this.track(entry);
		return answer;
	}

	/** The scheduled tick: due retries, then entries past the grace with nothing to write. */
	async tick(): Promise<void> {
		if (this.stopped) return;
		const now = this.opts.now();
		await Promise.all(
			[...this.entries.values()].map(async (entry) => {
				if (entry.busy) return;
				if (entry.capture !== undefined) await this.retry(entry, now);
				if (
					entry.capture === undefined &&
					now - entry.ended_ms > this.opts.grace_ms &&
					this.entries.get(entry.id) === entry
				)
					this.entries.delete(entry.id);
			}),
		);
	}

	/** Shutdown: one last try for each unwritten capture; nothing is retried after this. */
	async shutdown(): Promise<void> {
		this.stopped = true;
		await Promise.all(
			[...this.entries.values()].map((entry) =>
				this.lastTry(entry, "shutdown"),
			),
		);
		this.entries.clear();
	}

	/** Starts retrying a capture the session holds unwritten (logged once per call). */
	private track(entry: Entry): void {
		if (entry.capture !== undefined || !unwritten(entry.session)) return;
		if (!entry.logged) {
			entry.logged = true;
			this.error(
				{ call_id: entry.id, event: "spool_capture_unwritten" },
				"the call's capture could not be written to the spool; the brain keeps it and retries",
			);
		}
		entry.capture = {
			tries: 0,
			due_ms: this.opts.now() + RETRY_DELAYS_MS[0],
			give_up_ms: entry.ended_ms + GIVE_UP_AFTER_MS,
		};
	}

	/** One try, bounded by the timer; the entry stays busy until the try itself settles. */
	private async tryOnce(entry: Entry): Promise<boolean> {
		const { session } = entry;
		entry.busy = true;
		const work = onQueue(
			session,
			async () =>
				unwritten(session) ? ((await session.retryCapture?.()) ?? false) : true,
			this.opts.work,
		);
		work
			.catch(() => false)
			.finally(() => {
				entry.busy = false;
			});
		const outcome = await bounded(work, this.timer).catch(() => ({
			done: false as const,
		}));
		if (entry.capture !== undefined) entry.capture.tries++;
		return outcome.done && outcome.value;
	}

	private async retry(entry: Entry, now: number): Promise<void> {
		const capture = entry.capture;
		if (capture === undefined) return;
		if (!unwritten(entry.session)) {
			entry.capture = undefined;
			return;
		}
		if (now < capture.due_ms) return;
		if (await this.tryOnce(entry)) {
			entry.capture = undefined;
			return;
		}
		if (now >= capture.give_up_ms) {
			this.abandon(entry, "gave_up");
			return;
		}
		const delay =
			RETRY_DELAYS_MS[Math.min(capture.tries, RETRY_DELAYS_MS.length - 1)] ??
			RETRY_DELAYS_MS[0];
		capture.due_ms = now + delay;
	}

	private async lastTry(entry: Entry, why: string): Promise<void> {
		if (entry.capture === undefined && !unwritten(entry.session)) return;
		entry.capture ??= { tries: 0, due_ms: 0, give_up_ms: 0 };
		if (await this.tryOnce(entry)) entry.capture = undefined;
		else if (this.entries.get(entry.id) === entry) this.abandon(entry, why);
	}

	/** ER-5: the capacity give-up's one last try; the bound is applied again after it. */
	private async lastTryForCapacity(entry: Entry): Promise<void> {
		entry.lastTry = true;
		await this.lastTry(entry, "capacity");
		entry.lastTry = false;
		this.bound();
	}

	/** Gives the capture up: one error-level line, and the session is freed. */
	private abandon(entry: Entry, why: string): void {
		this.error(
			{
				call_id: entry.id,
				event: "spool_capture_abandoned",
				attempts: entry.capture?.tries ?? 0,
				reason: why,
			},
			"the call's capture was never written to the spool and is given up",
		);
		entry.capture = undefined;
		if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id);
	}

	/**
	 * Past MAX_ENDED: the oldest entry with nothing to write goes first; when every entry holds a
	 * capture, the oldest not yet in its last try gets one (ER-5): until it settles the keeper
	 * holds one entry more than the bound per try in flight (each bounded by the timer).
	 */
	private bound(): void {
		const all = [...this.entries.values()];
		let excess = all.length - all.filter((e) => e.lastTry).length - MAX_ENDED;
		for (const entry of all) {
			if (excess <= 0) return;
			if (entry.capture === undefined && !entry.lastTry) {
				this.entries.delete(entry.id);
				excess--;
			}
		}
		for (const entry of all) {
			if (excess <= 0) return;
			if (entry.lastTry || !this.entries.has(entry.id)) continue;
			void this.lastTryForCapacity(entry);
			excess--;
		}
	}

	private error(fields: Record<string, unknown>, message: string): void {
		const logger = this.opts.logger;
		if (logger?.error !== undefined) logger.error(fields, message);
		else logger?.warn(fields, message);
	}
}
