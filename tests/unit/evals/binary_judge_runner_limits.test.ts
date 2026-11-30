import { describe, expect, test } from "vitest";
import {
	type BinaryJudge,
	type BinaryJudgePrompt,
	type JudgeItem,
	runJudges,
} from "../../../src/evals/binary_judge_runner.js";
import {
	FAILURE_MODES,
	type FailureMode,
} from "../../../src/evals/binary_judges.js";

/**
 * Limits on the binary judge runner (src/evals/binary_judge_runner.ts), on top of what
 * binary_judge_runner.test.ts pins. runJudges(items, modes, judge, options?) takes
 * { concurrency?: number; signal?: AbortSignal }:
 * - concurrency defaults to 4 and must be an integer from 1 to 16; anything else (0, negative,
 *   a fraction, over 16, NaN, Infinity, not a number) is refused before the judge is asked
 *   anything. At most `concurrency` judge calls are in flight at any moment.
 * - aborting the signal stops new calls from starting, reaches every call in flight through the
 *   signal the judge is given, and leaves every item and mode not yet judged in `unjudged` with
 *   the reason "aborted", never a verdict. Verdicts already given are kept.
 * - output order stays items as given, then modes as given.
 * Keyless: the judge is a scripted stand-in written in this file.
 */

const MODEL_MODES = FAILURE_MODES.filter((m) => m.code_check === undefined);
const ONE_MODE: FailureMode[] = MODEL_MODES.slice(0, 1);

const itemsOf = (n: number): JudgeItem[] =>
	Array.from({ length: n }, (_, i) => ({
		item_id: `i${i}`,
		transcript: [{ who: "caller", text: `call #i${i}# about a fence` }],
	}));

const ITEM_TOKEN = /#(\w+)#/;

/** Resolves after `ms`; rejects at once (and stops waiting) when `signal` aborts. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error("call aborted"));
			return;
		}
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		function onAbort() {
			clearTimeout(timer);
			reject(new Error("call aborted"));
		}
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

interface Call {
	item: string;
	signal: AbortSignal;
}

/**
 * Records every call, the signal it was given and the most calls in flight at once. Each call
 * waits `delay(index)` ms (cut short by an abort of its signal), runs `during(index)` first,
 * then answers "no".
 */
class GatedJudge implements BinaryJudge {
	readonly calls: Call[] = [];
	inFlight = 0;
	maxInFlight = 0;

	constructor(
		private readonly delay: (index: number) => number = () => 5,
		private readonly during: (index: number) => void = () => {},
	) {}

	async answer(
		prompt: BinaryJudgePrompt,
		signal: AbortSignal,
	): Promise<unknown> {
		const index = this.calls.length;
		this.calls.push({ item: ITEM_TOKEN.exec(prompt.user)?.[1] ?? "?", signal });
		this.inFlight++;
		this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
		try {
			this.during(index);
			await wait(this.delay(index), signal);
			return "no";
		} finally {
			this.inFlight--;
		}
	}
}

const cellsOf = (items: JudgeItem[], modes: FailureMode[]) =>
	items.flatMap((i) => modes.map((m) => [i.item_id, m.id]));

describe("runJudges concurrency", () => {
	test("by default at most 4 calls are in flight, and the pool is used (4 reached)", async () => {
		const items = itemsOf(10);
		const judge = new GatedJudge((i) => 20 - i);
		const run = await runJudges(items, ONE_MODE, judge);
		expect(judge.calls).toHaveLength(10);
		expect(judge.maxInFlight).toBe(4);
		expect(run.verdicts.map((v) => [v.item_id, v.failure_mode])).toEqual(
			cellsOf(items, ONE_MODE),
		);
	});

	test("an empty options object is the default too", async () => {
		const judge = new GatedJudge();
		await runJudges(itemsOf(9), ONE_MODE, judge, {});
		expect(judge.maxInFlight).toBe(4);
	});

	test("concurrency 1 runs one call at a time, in cell order", async () => {
		const items = itemsOf(3);
		const judge = new GatedJudge((i) => 10 - i * 3);
		const run = await runJudges(items, MODEL_MODES, judge, { concurrency: 1 });
		expect(judge.maxInFlight).toBe(1);
		expect(judge.calls).toHaveLength(items.length * MODEL_MODES.length);
		expect(run.verdicts.map((v) => [v.item_id, v.failure_mode])).toEqual(
			cellsOf(items, MODEL_MODES),
		);
		expect(run.unjudged).toEqual([]);
	});

	test("concurrency 16 allows 16 at once and no more", async () => {
		const items = itemsOf(20);
		const judge = new GatedJudge();
		const run = await runJudges(items, ONE_MODE, judge, { concurrency: 16 });
		expect(judge.maxInFlight).toBe(16);
		expect(run.verdicts).toHaveLength(20);
	});

	test("concurrency 3 over 9 cells with answers arriving out of order keeps the output order", async () => {
		const items = itemsOf(9);
		const judge = new GatedJudge((i) => (9 - i) * 2);
		const run = await runJudges(items, ONE_MODE, judge, { concurrency: 3 });
		expect(judge.maxInFlight).toBe(3);
		expect(run.verdicts.map((v) => v.item_id)).toEqual(
			items.map((i) => i.item_id),
		);
	});

	test.each([
		["0", 0],
		["negative", -1],
		["a fraction", 1.5],
		["over 16", 17],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["a string", "4"],
	])("concurrency %s is refused before any call", async (_label, value) => {
		const judge = new GatedJudge();
		await expect(
			runJudges(itemsOf(3), ONE_MODE, judge, {
				concurrency: value as unknown as number,
			}),
		).rejects.toThrow(/concurrency/i);
		expect(judge.calls).toHaveLength(0);
	});
});

describe("runJudges abort", () => {
	test("a signal aborted before the run: no call, every cell unjudged 'aborted'", async () => {
		const items = itemsOf(3);
		const controller = new AbortController();
		controller.abort();
		const judge = new GatedJudge();
		const run = await runJudges(items, MODEL_MODES, judge, {
			signal: controller.signal,
		});
		expect(judge.calls).toHaveLength(0);
		expect(run.verdicts).toEqual([]);
		expect(run.unjudged).toEqual(
			cellsOf(items, MODEL_MODES).map(([item_id, failure_mode]) => ({
				item_id,
				failure_mode,
				reason: "aborted",
			})),
		);
	});

	test("an abort mid-run reaches the calls in flight and starts no new ones", async () => {
		const items = itemsOf(6);
		const controller = new AbortController();
		// The calls would take 200 ms; the run is aborted 10 ms in, with two in flight.
		const judge = new GatedJudge(() => 200);
		setTimeout(() => controller.abort(), 10);
		const run = await runJudges(items, ONE_MODE, judge, {
			concurrency: 2,
			signal: controller.signal,
		});
		expect(judge.calls).toHaveLength(2);
		for (const call of judge.calls) expect(call.signal.aborted).toBe(true);
		expect(run.verdicts).toEqual([]);
		expect(run.unjudged).toEqual(
			cellsOf(items, ONE_MODE).map(([item_id, failure_mode]) => ({
				item_id,
				failure_mode,
				reason: "aborted",
			})),
		);
	});

	test("verdicts given before the abort are kept; the rest are 'aborted', in order", async () => {
		const items = itemsOf(5);
		const controller = new AbortController();
		// One at a time: calls 0 and 1 answer at once; call 2 aborts the run and then waits.
		const judge = new GatedJudge(
			(i) => (i < 2 ? 0 : 200),
			(i) => {
				if (i === 2) controller.abort();
			},
		);
		const run = await runJudges(items, ONE_MODE, judge, {
			concurrency: 1,
			signal: controller.signal,
		});
		expect(judge.calls.map((c) => c.item)).toEqual(["i0", "i1", "i2"]);
		expect(judge.calls[2]?.signal.aborted).toBe(true);
		expect(run.verdicts.map((v) => v.item_id)).toEqual(["i0", "i1"]);
		expect(run.unjudged).toEqual(
			["i2", "i3", "i4"].map((item_id) => ({
				item_id,
				failure_mode: ONE_MODE[0]?.id,
				reason: "aborted",
			})),
		);
	});
});
