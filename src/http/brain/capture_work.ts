import type { CallSession, OutputEvent } from "../../receptionist/types.js";

/*
 * Sweep SB-1, fix round 2, C1 (the round-1 check's SBC-1): the capture work of this process that
 * can still reach the spool, upstream of it.
 *
 * The brain's spool start-up lock is released only when the spool has no write queued or running
 * AND none of this work is outstanding (spool_lock_release.ts). Counted, each from the moment it
 * starts until it settles (a try that lost its bound is still counted: its inner work runs on):
 * - every item on a session's queue in the keeper of ended calls (ended_calls.ts): a keeper try
 *   (retries, shutdown's last tries, a capacity give-up's last try) and late input after `/end`,
 *   while it waits behind another item and while it runs;
 * - a call's end through the live calls (session.end and handing it to the keeper);
 * - a sweep (live_calls.ts sweepIdle: its idle ends, the keeper's tick, the orphan pass);
 * - a session's own work as the live calls see it (watchSession): its turns (greeting, input,
 *   transfer result) while they are iterated, its reports and its end.
 * Each next stage is counted before the stage that starts it stops being counted, so the count
 * never reaches zero while work is still on its way to the spool.
 */

export interface CaptureProbe {
	/** True while any capture work of this process is outstanding. */
	busy(): boolean;
	/** Resolves once no capture work is outstanding (at once when none is). */
	quiet(): Promise<void>;
}

export class CaptureWork implements CaptureProbe {
	private count = 0;
	private waiters: (() => void)[] = [];

	busy(): boolean {
		return this.count > 0;
	}

	quiet(): Promise<void> {
		if (this.count === 0) return Promise.resolve();
		return new Promise<void>((resolve) => {
			this.waiters.push(resolve);
		});
	}

	/** Counts one piece of work from now; the returned function (idempotent) ends it. */
	begin(): () => void {
		this.count++;
		let ended = false;
		return () => {
			if (ended) return;
			ended = true;
			this.count--;
			if (this.count === 0) for (const wake of this.waiters.splice(0)) wake();
		};
	}

	/** Counts `work` until it settles; returns it unchanged. */
	track<T>(work: Promise<T>): Promise<T> {
		const end = this.begin();
		work.then(end, end);
		return work;
	}
}

async function* counted(
	work: CaptureWork,
	events: AsyncIterable<OutputEvent>,
): AsyncGenerator<OutputEvent> {
	const end = work.begin();
	try {
		yield* events;
	} finally {
		end();
	}
}

async function* ownerTurnOf(
	session: CallSession,
	signal: AbortSignal | undefined,
): AsyncGenerator<OutputEvent> {
	if (session.ownerTurn !== undefined) yield* session.ownerTurn(signal);
}

/** The session as the live calls use it, with its turns, reports and end counted in `work`. */
export function watchSession(
	session: CallSession,
	work: CaptureWork,
): CallSession {
	const during = <T>(run: () => Promise<T>): Promise<T> =>
		work.track((async () => run())());
	return {
		get callId() {
			return session.callId;
		},
		greet: (signal) => counted(work, session.greet(signal)),
		handleInput: (input, signal) =>
			counted(work, session.handleInput(input, signal)),
		noteTransferResult: (result, signal) =>
			counted(work, session.noteTransferResult(result, signal)),
		...(session.ownerTurn === undefined
			? {}
			: {
					ownerTurn: (signal?: AbortSignal) =>
						counted(work, ownerTurnOf(session, signal)),
				}),
		get ownerHolds() {
			return session.ownerHolds === true;
		},
		resumeHeld: (call_id) =>
			during(async () => (await session.resumeHeld?.(call_id)) ?? false),
		suspendHeld: () =>
			during(async () => (await session.suspendHeld?.()) ?? false),
		noteSpoken: (turnId, spoken) =>
			during(() => session.noteSpoken(turnId, spoken)),
		applySpokenReport: (turnId, spoken) =>
			during(() => session.applySpokenReport(turnId, spoken)),
		unreportedTurn: () => session.unreportedTurn(),
		auditDroppedReport: (code) =>
			during(() => session.auditDroppedReport(code)),
		end: (reason) => during(() => session.end(reason)),
		captureUnwritten: () => session.captureUnwritten?.() === true,
		retryCapture: () =>
			during(async () => (await session.retryCapture?.()) ?? false),
	};
}
