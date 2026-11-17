// Task 15 round 2: the keeper of ended calls (`src/http/brain/ended_calls.ts`) at its own entry
// point, with stand-in sessions (a capture still unwritten or not, a retry that fails or lands).
//
// EC-12 (security re-review ER-5): a capture is never given up for capacity without one last
// try. Past MAX_ENDED kept sessions, when every entry still holds an unwritten capture, the oldest
// is tried once more before it is given up; when that try lands nothing is given up. Today the
// oldest is given up at once, with no try.
// EC-12 ACCEPTED LIMIT (registered; far beyond this business's call volume): under a flood of
// more than MAX_ENDED calls ended inside one grace period, the oldest entries with nothing left to
// write are dropped, so late input for such a call is refused (410) inside its grace. Pinned as
// today's behaviour so that a change to it is a decision, not an accident.
//
// EC-16 (surviving mutations):
// - the keeper drops an entry with nothing to write before one that still holds a capture;
// - grace clean-up: an entry past its grace with nothing to write is freed (and one still holding
//   a capture is not).
import { afterEach, describe, expect, test } from "vitest";
import {
	DEFAULT_LATE_INPUT_GRACE_MS,
	EndedCalls,
	MAX_ENDED,
} from "../../../src/http/brain/ended_calls.js";
import { BrainHttpError } from "../../../src/http/brain/errors.js";
import type {
	CallerInput,
	CallSession,
	OutputEvent,
} from "../../../src/receptionist/types.js";
import { until } from "../../support/until.js";
import { GatedTimer } from "../receptionist/w2_15r2_support.js";

const START_MS = Date.UTC(2030, 0, 7, 15);
const SPEECH: CallerInput = { kind: "speech", text: "One more thing." };

interface Stand {
	session: CallSession;
	inputs: CallerInput[];
	retries: number;
	unwritten: boolean;
}

/** A stand-in session: `retry` decides each capture retry (default: it fails). */
function stand(unwritten: boolean, retry?: () => Promise<boolean>): Stand {
	const state: Stand = {
		session: undefined as unknown as CallSession,
		inputs: [],
		retries: 0,
		unwritten,
	};
	state.session = {
		captureUnwritten: () => state.unwritten,
		retryCapture: async () => {
			state.retries++;
			const landed = await (retry?.() ?? Promise.resolve(false));
			if (landed) state.unwritten = false;
			return landed;
		},
		handleInput: (input: CallerInput): AsyncIterable<OutputEvent> => {
			state.inputs.push(input);
			return (async function* () {})();
		},
	} as unknown as CallSession;
	return state;
}

const logged: { level: string; fields: Record<string, unknown> }[] = [];
let now = START_MS;
let timer = new GatedTimer();
afterEach(() => {
	logged.length = 0;
	now = START_MS;
	timer.fireAll();
	timer = new GatedTimer();
});

function keeper(): EndedCalls {
	const at =
		(level: string) =>
		(fields: Record<string, unknown>): void => {
			logged.push({ level, fields });
		};
	const options = {
		now: () => now,
		grace_ms: DEFAULT_LATE_INPUT_GRACE_MS,
		logger: { warn: at("warn"), error: at("error") },
		io_timer: timer,
	};
	return new EndedCalls(options as ConstructorParameters<typeof EndedCalls>[0]);
}

const abandoned = () =>
	logged.filter((e) => e.fields.event === "spool_capture_abandoned");

/** The HTTP status keepLate answers with (it always throws a BrainHttpError). */
async function lateStatus(k: EndedCalls, id: string): Promise<number> {
	try {
		await k.keepLate(id, SPEECH);
	} catch (error) {
		if (error instanceof BrainHttpError) return error.status;
		throw error;
	}
	throw new Error("keepLate returned without an answer");
}

const idOf = (i: number) =>
	`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

describe("EC-12 (ER-5): a capture is never given up for capacity without one last try", () => {
	test("EC-12a: past MAX_ENDED unwritten captures, the oldest is tried once more before it is given up", async () => {
		const k = keeper();
		const all: Stand[] = [];
		for (let i = 0; i <= MAX_ENDED; i++) {
			const s = stand(true);
			all.push(s);
			k.add(idOf(i), s.session, now, true);
		}
		const oldest = all[0] as Stand;
		await until(() => abandoned().length > 0);
		expect(abandoned()).toHaveLength(1);
		expect(abandoned()[0]?.fields.call_id).toBe(idOf(0));
		expect(oldest.retries, "one last try before giving up").toBe(1);
		expect(abandoned()[0]?.level).toBe("error");
	});

	test("EC-12b: when that last try lands, nothing is given up", async () => {
		const k = keeper();
		const all: Stand[] = [];
		for (let i = 0; i <= MAX_ENDED; i++) {
			const s = stand(true, async () => i === 0);
			all.push(s);
			k.add(idOf(i), s.session, now, true);
		}
		const oldest = all[0] as Stand;
		await until(() => abandoned().length > 0 || oldest.retries > 0);
		// Let the try's outcome be handled before reading what the keeper decided.
		await until(() => abandoned().length > 0 || !oldest.unwritten);
		expect(abandoned(), "the oldest was written, not given up").toEqual([]);
		expect(oldest.unwritten).toBe(false);
	});

	test("EC-12 ACCEPTED LIMIT (regression pin): a flood of MAX_ENDED + 1 calls ended inside one grace: the oldest idle entry is dropped and its late input refused (410); the newest is kept (202)", async () => {
		const k = keeper();
		for (let i = 0; i <= MAX_ENDED; i++)
			k.add(idOf(i), stand(false).session, now, true);
		expect(k.size).toBe(MAX_ENDED);
		now += 1_000; // well inside the grace
		expect(await lateStatus(k, idOf(0))).toBe(410);
		expect(await lateStatus(k, idOf(MAX_ENDED))).toBe(202);
	});
});

describe("EC-16: the keeper's bound and grace clean-up", () => {
	test("EC-16e (regression pin): past MAX_ENDED, an entry with nothing to write is dropped before one that still holds a capture", async () => {
		const k = keeper();
		const holder = stand(true);
		k.add(idOf(0), holder.session, now, true);
		for (let i = 1; i <= MAX_ENDED; i++)
			k.add(idOf(i), stand(false).session, now, true);
		expect(k.size).toBe(MAX_ENDED);
		expect(abandoned(), "the capture was not given up").toEqual([]);
		now += 1_000;
		expect(await lateStatus(k, idOf(1)), "the oldest idle one went").toBe(410);
		expect(await lateStatus(k, idOf(0)), "the capture is still kept").toBe(202);
		const before = holder.retries;
		now += 10 * 60_000;
		const ticking = k.tick();
		await until(() => holder.retries > before);
		timer.fireAll();
		await ticking;
	});

	test("EC-16f (regression pin): grace clean-up frees an entry past its grace with nothing to write, never one that still holds a capture", async () => {
		const k = keeper();
		k.add(idOf(1), stand(false).session, now, true);
		const holder = stand(true);
		k.add(idOf(2), holder.session, now, true);
		now += DEFAULT_LATE_INPUT_GRACE_MS - 1_000;
		await k.tick();
		expect(k.size, "inside the grace both are kept").toBe(2);
		now += 2_000;
		const ticking = k.tick();
		await until(() => k.size <= 1 || holder.retries > 0);
		timer.fireAll();
		await ticking;
		expect(k.size, "the idle entry past its grace is freed").toBe(1);
		expect(abandoned()).toEqual([]);
		expect(await lateStatus(k, idOf(1))).toBe(410);
	});
});
