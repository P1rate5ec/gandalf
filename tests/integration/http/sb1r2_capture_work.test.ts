// Sweep SB-1, fix round 2, C1 (SBC-1): the capture work of this process that can still reach the
// spool, upstream of it, and the release rule that waits for it.
//
// CaptureWork counts every capture try still outstanding: a keeper try (busy, or given up by its
// bound while its inner attempt runs), a session queue item (late input, a retry), a call's end,
// a sweep, and a session's own turns and reports. `releaseAfterLastWrite` releases the start-up
// lock only when, at one synchronous check, the spool has no write queued or running AND no
// capture work is outstanding; it waits for both under the one bound of the injected timer; when
// the bound passes, or the app cannot tell, the lock is kept with one line; no write is refused.
//
// Ordering is by gates the test opens and by the injected timer; nothing waits for time.
import type { Logger } from "pino";
import { afterEach, describe, expect, test } from "vitest";
import type { LeadSpool } from "../../../src/adapters/spool/port.js";
import {
	CaptureWork,
	watchSession,
} from "../../../src/http/brain/capture_work.js";
import {
	DEFAULT_LATE_INPUT_GRACE_MS,
	EndedCalls,
} from "../../../src/http/brain/ended_calls.js";
import { releaseAfterLastWrite } from "../../../src/http/brain/spool_lock_release.js";
import type {
	CallSession,
	OutputEvent,
} from "../../../src/receptionist/types.js";
import { nextMacrotask, until } from "../../support/until.js";
import {
	GatedTimer,
	hold,
	settleFiring,
} from "../../unit/receptionist/w2_15r2_support.js";

const NOW = Date.UTC(2030, 0, 7, 15);
const ID = "00000000-0000-4000-8000-00000000000a";

const releases: (() => void)[] = [];
let timer = new GatedTimer();
const logged: Record<string, unknown>[] = [];
afterEach(() => {
	for (const release of releases.splice(0)) release();
	timer.fireAll();
	timer = new GatedTimer();
	logged.length = 0;
});

function held() {
	const h = hold();
	releases.push(h.release);
	return h;
}

function fakeLogger(): Logger {
	const logger: Record<string, unknown> = {};
	for (const level of ["trace", "debug", "info", "warn", "error", "fatal"])
		logger[level] = (fields: unknown): void => {
			if (fields !== null && typeof fields === "object")
				logged.push(fields as Record<string, unknown>);
		};
	logger.child = () => logger;
	return logger as unknown as Logger;
}

/** A stand-in session: an unwritten capture whose retry waits on `retry`; late input on `input`. */
function stand(parts: {
	retry?: () => Promise<boolean>;
	input?: () => Promise<void>;
}): { session: CallSession; unwritten: boolean } {
	const state = {
		session: undefined as unknown as CallSession,
		unwritten: true,
	};
	state.session = {
		callId: ID,
		captureUnwritten: () => state.unwritten,
		retryCapture: async () => {
			const landed = (await parts.retry?.()) ?? true;
			if (landed) state.unwritten = false;
			return landed;
		},
		handleInput: async function* (): AsyncGenerator<OutputEvent> {
			await parts.input?.();
			yield* []; // the session emits nothing after the end
		},
	} as unknown as CallSession;
	return state;
}

function keeper(work: CaptureWork): EndedCalls {
	return new EndedCalls({
		now: () => NOW,
		grace_ms: DEFAULT_LATE_INPUT_GRACE_MS,
		io_timer: timer,
		work,
	});
}

describe("SB-1 r2 C1 the capture work upstream of the spool", () => {
	test("SB-1 r2 C1 a keeper's last try at shutdown that lost its bound, its inner attempt still pending, is outstanding until it settles", async () => {
		const work = new CaptureWork();
		const ended = keeper(work);
		const stuck = held();
		const s = stand({
			retry: async () => {
				await stuck.wait;
				return true;
			},
		});
		ended.add(ID, s.session, NOW, true);
		await settleFiring(ended.shutdown(), timer); // the keeper's bound passes; shutdown returns
		expect(work.busy(), "the inner attempt is still pending").toBe(true);
		let quiet = false;
		void work.quiet().then(() => {
			quiet = true;
		});
		await nextMacrotask();
		expect(quiet).toBe(false);
		stuck.release();
		await until(() => quiet);
		expect(work.busy()).toBe(false);
		expect(s.unwritten, "the try landed after all").toBe(false);
	});

	test("SB-1 r2 C1 a session queue item (late input after /end) is outstanding while it waits and runs", async () => {
		const work = new CaptureWork();
		const ended = keeper(work);
		const first = held();
		const second = held();
		const inputs = [first.wait, second.wait];
		const s = stand({ input: () => inputs.shift() ?? Promise.resolve() });
		s.unwritten = false;
		ended.add(ID, s.session, NOW, true);
		expect(work.busy(), "nothing queued yet").toBe(false);
		const one = ended.keepLate(ID, { kind: "speech", text: "one" });
		one.catch(() => undefined);
		const two = ended.keepLate(ID, { kind: "speech", text: "two" });
		two.catch(() => undefined);
		expect(work.busy(), "two items are queued").toBe(true);
		first.release();
		await expect(one).rejects.toMatchObject({ status: 202 });
		expect(work.busy(), "the second item is still queued or running").toBe(
			true,
		);
		second.release();
		await expect(two).rejects.toMatchObject({ status: 202 });
		await nextMacrotask();
		expect(work.busy()).toBe(false);
	});

	test("SB-1 r2 C1 a watched session's end and its turns are outstanding while they run", async () => {
		const work = new CaptureWork();
		const ending = held();
		const turning = held();
		const inner = {
			callId: ID,
			end: async () => {
				await ending.wait;
				return { call_id: ID };
			},
			handleInput: async function* (): AsyncGenerator<OutputEvent> {
				await turning.wait;
				yield { type: "done" } as unknown as OutputEvent;
			},
		} as unknown as CallSession;
		const session = watchSession(inner, work);
		expect(session.callId).toBe(ID);
		const turn = session.handleInput({ kind: "speech", text: "x" });
		expect(work.busy(), "a turn not started yet runs nothing").toBe(false);
		const iterator = turn[Symbol.asyncIterator]();
		const step = iterator.next();
		expect(work.busy(), "a turn is running").toBe(true);
		turning.release();
		await step;
		expect(work.busy(), "a turn suspended between its events").toBe(true);
		expect((await iterator.next()).done).toBe(true);
		await nextMacrotask();
		expect(work.busy()).toBe(false);
		const end = session.end("caller_hangup");
		expect(work.busy(), "an end is running").toBe(true);
		ending.release();
		await end;
		await nextMacrotask();
		expect(work.busy()).toBe(false);
	});
});

/** A spool whose write state the test sets; `idle()` resolves when the test says. */
function fakeSpool(steps: string[]) {
	const state = { writing: false, idle: Promise.resolve() };
	const spool: LeadSpool = {
		append: async () => {},
		readPending: async () => ({ records: [], corrupt_lines: [] }),
		markReplayed: async () => {},
		idle: () => {
			steps.push("idle");
			return state.idle;
		},
		writing: () => state.writing,
	};
	return { spool, state };
}

const lockOf = (steps: string[]) => ({
	release: async () => {
		steps.push("released");
	},
});

describe("SB-1 r2 C1 releaseAfterLastWrite: the spool idle AND no capture work outstanding, at one check", () => {
	test("SB-1 r2 C1 the spool is idle but a capture try is outstanding: released only once it settles", async () => {
		const steps: string[] = [];
		const { spool } = fakeSpool(steps);
		const work = new CaptureWork();
		const done = work.begin();
		const releasing = releaseAfterLastWrite(
			{ spool, spool_lock: lockOf(steps), io_timer: timer, capture_work: work },
			fakeLogger(),
		);
		await nextMacrotask();
		expect(steps, "not released while the try is outstanding").not.toContain(
			"released",
		);
		done();
		await releasing;
		expect(steps.at(-1)).toBe("released");
		expect(logged).toEqual([]);
	});

	test("SB-1 r2 C1 the bound passes while a capture try is outstanding: the lock is kept, one line", async () => {
		const steps: string[] = [];
		const { spool } = fakeSpool(steps);
		const work = new CaptureWork();
		work.begin();
		await settleFiring(
			releaseAfterLastWrite(
				{
					spool,
					spool_lock: lockOf(steps),
					io_timer: timer,
					capture_work: work,
				},
				fakeLogger(),
			),
			timer,
		);
		expect(steps).not.toContain("released");
		expect(logged).toEqual([{ event: "spool_start_lock_kept" }]);
	});

	test("SB-1 r2 C1 the app cannot tell (no capture work given): the lock is kept, one line, without waiting", async () => {
		const steps: string[] = [];
		const { spool } = fakeSpool(steps);
		await releaseAfterLastWrite(
			{ spool, spool_lock: lockOf(steps), io_timer: timer },
			fakeLogger(),
		);
		expect(steps).not.toContain("released");
		expect(logged).toEqual([{ event: "spool_start_lock_kept" }]);
	});

	test("SB-1 r2 C1 a write queued after the capture work went quiet: the release waits again, then releases", async () => {
		const steps: string[] = [];
		const { spool, state } = fakeSpool(steps);
		const work = new CaptureWork();
		const done = work.begin();
		const landing = held();
		const releasing = releaseAfterLastWrite(
			{ spool, spool_lock: lockOf(steps), io_timer: timer, capture_work: work },
			fakeLogger(),
		);
		await nextMacrotask();
		// The try's last act: a spool write, queued as the try settles.
		state.writing = true;
		state.idle = landing.wait;
		done();
		await nextMacrotask();
		expect(steps, "a write is queued: not released; idle asked again").toEqual([
			"idle",
			"idle",
		]);
		state.writing = false;
		landing.release();
		await releasing;
		expect(steps).toEqual(["idle", "idle", "released"]);
		expect(logged).toEqual([]);
	});

	test("SB-1 r2 C1 a spool that cannot say whether it is writing: the lock is kept (fail closed)", async () => {
		const steps: string[] = [];
		const { spool } = fakeSpool(steps);
		delete (spool as { writing?: unknown }).writing;
		await settleFiring(
			releaseAfterLastWrite(
				{
					spool,
					spool_lock: lockOf(steps),
					io_timer: timer,
					capture_work: new CaptureWork(),
				},
				fakeLogger(),
			),
			timer,
		);
		expect(steps).not.toContain("released");
		expect(logged).toEqual([{ event: "spool_start_lock_kept" }]);
	});
});
