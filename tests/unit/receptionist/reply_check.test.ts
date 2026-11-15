// Wave 2 task 10 (K-04): checkReply decides a reply to the awaited, heard read-back, in this
// order: low confidence; the plain lists; the model-call cap; the judge, raced against the
// session's own timer; a judged "agreed" outside the allow-list is unclear. It audits
// `reply_checked` and never the reply.
import { afterEach, describe, expect, test, vi } from "vitest";
import type {
	ReplyJudge,
	ReplyJudgement,
} from "../../../src/adapters/reply_judge/port.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	type AwaitedCall,
	awaitedCall,
	coreOf,
} from "./confirmation_flow_support.js";
import { audits } from "./one_pending_support.js";
import { auditOf, type Harness } from "./support.js";

type CheckReply = (
	core: ReturnType<typeof coreOf>,
	heard: AwaitedCall["heard"],
	text: string,
	confidence: number | undefined,
) => Promise<{ verdict: string; failed: boolean; via: string }>;

/** Loaded per test, so a missing module fails each test by name rather than the whole file. */
async function loadCheckReply(): Promise<CheckReply> {
	const module = (await import(
		"../../../src/receptionist/reply_check.js"
	)) as unknown as { checkReply: CheckReply };
	return module.checkReply;
}

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** An awaited call ready for checkReply; the judge answers `judge` in order. */
async function setup(
	options: Parameters<typeof awaitedCall>[1] = {},
): Promise<AwaitedCall & { core: ReturnType<typeof coreOf> }> {
	const call = await awaitedCall([], options);
	h = call.h;
	return { ...call, core: coreOf(call.h) };
}

/** A judge whose promise never settles, even after the abort; it records the signal. */
function neverSettles(): ReplyJudge & { signals: AbortSignal[] } {
	const signals: AbortSignal[] = [];
	return {
		signals,
		judge: (_input, signal) => {
			signals.push(signal);
			return new Promise<ReplyJudgement>(() => {});
		},
	};
}

/**
 * Runs `check` with only setTimeout and clearTimeout faked, so the session's own judge timer
 * is moved by the test: nothing is settled 1 ms before `timeoutMs`, and the check is settled
 * once the clock reaches it. The database (PGlite) keeps its real timers' behaviour for what
 * it does not schedule; elapsed wall time is never read.
 */
async function settlesExactlyAt<T>(
	timeoutMs: number,
	check: () => Promise<T>,
): Promise<T> {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	try {
		let settled = false;
		const pending = check().finally(() => {
			settled = true;
		});
		await vi.advanceTimersByTimeAsync(timeoutMs - 1);
		expect(settled, "settled before the session's own timeout").toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		return await pending;
	} finally {
		vi.useRealTimers();
	}
}

describe("checkReply", () => {
	test("plain yes is agreed without the judge", async () => {
		const checkReply = await loadCheckReply();
		const { core, heard } = await setup({ judge: [] });
		const before = core.modelCalls;
		expect(await checkReply(core, heard, "Yes.", undefined)).toEqual({
			verdict: "agreed",
			failed: false,
			via: "plain",
		});
		expect(h?.judge.requests).toHaveLength(0);
		expect(core.modelCalls).toBe(before);
	});

	test("a question is never plain", async () => {
		const checkReply = await loadCheckReply();
		const { core, heard } = await setup({ judge: ["unclear"] });
		expect(await checkReply(core, heard, "Yes?", undefined)).toEqual({
			verdict: "unclear",
			failed: false,
			via: "judge",
		});
		// The judge receives the stored read-back and the one reply, nothing else.
		expect(h?.judge.requests).toEqual([
			{ read_back: heard.readBack, reply: "Yes?" },
		]);
	});

	test("a low-confidence plain yes is unclear and the judge is not called", async () => {
		const checkReply = await loadCheckReply();
		const { core, heard } = await setup({ judge: [] });
		expect(await checkReply(core, heard, "Yes.", 0.3)).toEqual({
			verdict: "unclear",
			failed: false,
			via: "low_confidence",
		});
		expect(h?.judge.requests).toHaveLength(0);
	});

	test("a missing confidence does not skip the check", async () => {
		const checkReply = await loadCheckReply();
		const { core, heard } = await setup({ judge: ["agreed"] });
		const before = core.modelCalls;
		expect(await checkReply(core, heard, "sounds good", undefined)).toEqual({
			verdict: "agreed",
			failed: false,
			via: "judge",
		});
		expect(h?.judge.requests).toHaveLength(1);
		// R2-W2-E1: a judge request is a model request.
		expect(core.modelCalls).toBe(before + 1);
	});

	test("a judged agreed with a correction cue is unclear", async () => {
		const checkReply = await loadCheckReply();
		const { core, heard } = await setup({ judge: ["agreed"] });
		expect(
			await checkReply(core, heard, "yes but it ends in 0124", undefined),
		).toEqual({ verdict: "unclear", failed: false, via: "judge_hedged" });
	});

	test("the audit holds verdict, failed and via, never the reply", async () => {
		const checkReply = await loadCheckReply();
		const { h: harness, core, heard } = await setup({ judge: ["agreed"] });
		await checkReply(core, heard, "sounds good", undefined);
		const rows = await audits(harness, "reply_checked");
		expect(rows).toHaveLength(1);
		const data = rows[0]?.data as Record<string, unknown>;
		expect(Object.keys(data).sort()).toEqual([
			"failed",
			"tool_name",
			"verdict",
			"via",
		]);
		expect(data).toEqual({
			tool_name: "save_caller_details",
			verdict: "agreed",
			failed: false,
			via: "judge",
		});
		const everything = JSON.stringify(
			(await auditOf(harness.db)).map((a) => a.data),
		).toLowerCase();
		expect(everything).not.toContain("sounds good");
	});

	// Coordinator's addition B: the session does not trust the judge to stop.
	test("a judge whose promise never settles, even after the abort, fails within the session's own timeout", async () => {
		const checkReply = await loadCheckReply();
		const judge = neverSettles();
		const { core, heard } = await setup({
			reply_judge: judge,
			reply_judge_timeout_ms: 50,
		});
		expect(
			await settlesExactlyAt(50, () =>
				checkReply(core, heard, "sounds good", undefined),
			),
		).toEqual({ verdict: "unclear", failed: true, via: "judge_failed" });
		expect(judge.signals).toHaveLength(1);
		expect(judge.signals[0]?.aborted).toBe(true);
	});

	// Coordinator's addition C: a failed check adds a fixed failure word, never text; the
	// session's own timer is "timeout", a throw is "provider_error", the cap has none.
	test("a failed check's audit adds failure_kind, a fixed word, and never the reply", async () => {
		const checkReply = await loadCheckReply();
		const timed = await setup({
			reply_judge: neverSettles(),
			reply_judge_timeout_ms: 50,
		});
		await settlesExactlyAt(50, () =>
			checkReply(timed.core, timed.heard, "sounds good", undefined),
		);
		const [timeout] = await audits(timed.h, "reply_checked");
		expect(Object.keys(timeout?.data as object).sort()).toEqual([
			"failed",
			"failure_kind",
			"tool_name",
			"verdict",
			"via",
		]);
		expect(timeout?.data).toEqual({
			tool_name: "save_caller_details",
			verdict: "unclear",
			failed: true,
			via: "judge_failed",
			failure_kind: "timeout",
		});
		await timed.h.close();
		h = undefined;

		const thrown = await setup({ judge: [{ throw: true }] });
		expect(
			await checkReply(thrown.core, thrown.heard, "sounds good", undefined),
		).toEqual({ verdict: "unclear", failed: true, via: "judge_failed" });
		const [provider] = await audits(thrown.h, "reply_checked");
		expect(provider?.data).toEqual({
			tool_name: "save_caller_details",
			verdict: "unclear",
			failed: true,
			via: "judge_failed",
			failure_kind: "provider_error",
		});
		expect(JSON.stringify(provider?.data)).not.toContain("sounds good");
	});

	// R2-W2-E1: the judge counts toward the per-call model-call cap.
	test("at the model-call cap the judge is not called: unclear, failed, cap_reached, no failure_kind", async () => {
		const checkReply = await loadCheckReply();
		const { h: harness, core, heard } = await setup({ judge: ["agreed"] });
		const cap = harness.config.limits.max_model_calls_per_call;
		core.modelCalls = cap;
		expect(await checkReply(core, heard, "sounds good", undefined)).toEqual({
			verdict: "unclear",
			failed: true,
			via: "cap_reached",
		});
		expect(harness.judge.requests).toHaveLength(0);
		expect(core.modelCalls).toBe(cap);
		const [row] = await audits(harness, "reply_checked");
		expect(row?.data).toEqual({
			tool_name: "save_caller_details",
			verdict: "unclear",
			failed: true,
			via: "cap_reached",
		});
		// The judge was never asked: its one scripted step is still queued.
		expect(harness.judge.remaining()).toBe(1);
	});
});

// Wave 2 task 11, review focus 1: a judge that is slow, down or out-of-set fails the check
// (the flow then asks for the keypad at once). Pins of Task 10's checkReply (addition A): see
// the report for the mutation that turns each one red.
describe("checkReply: the judge slow, down or out-of-set (task 11, review focus 1)", () => {
	const FAILED = { verdict: "unclear", failed: true, via: "judge_failed" };

	test("a judge that hangs fails within the timeout", async () => {
		const checkReply = await loadCheckReply();
		const { core, heard } = await setup({
			judge: [{ hang: true }],
			reply_judge_timeout_ms: 200,
		});
		expect(
			await settlesExactlyAt(200, () =>
				checkReply(core, heard, "hmm maybe", undefined),
			),
		).toEqual(FAILED);
		// The judge really was asked (the path ran), and its one step is used.
		expect(h?.judge.requests).toHaveLength(1);
	});

	test("a judge that throws fails", async () => {
		const checkReply = await loadCheckReply();
		const { core, heard } = await setup({ judge: [{ throw: true }] });
		expect(await checkReply(core, heard, "hmm maybe", undefined)).toEqual(
			FAILED,
		);
		expect(h?.judge.requests).toHaveLength(1);
	});

	test("a provider failure reported by the adapter fails", async () => {
		const checkReply = await loadCheckReply();
		const { core, heard } = await setup({ judge: [{ fail: true }] });
		expect(await checkReply(core, heard, "hmm maybe", undefined)).toEqual(
			FAILED,
		);
		expect(h?.judge.requests).toHaveLength(1);
		expect((await audits(h as Harness, "reply_checked"))[0]?.data).toEqual({
			tool_name: "save_caller_details",
			...FAILED,
			failure_kind: "provider_error",
		});
	});

	test("an out-of-set answer fails", async () => {
		const checkReply = await loadCheckReply();
		const { core, heard } = await setup({ judge: [{ answer: "PROBABLY" }] });
		expect(await checkReply(core, heard, "hmm maybe", undefined)).toEqual(
			FAILED,
		);
		expect(h?.judge.requests).toHaveLength(1);
		expect((await audits(h as Harness, "reply_checked"))[0]?.data).toEqual({
			tool_name: "save_caller_details",
			...FAILED,
			failure_kind: "bad_answer",
		});
	});
});

// Coordinator's addition D: isLowConfidence is false for every confidence when the threshold
// is NaN, so the configuration must refuse a NaN or out-of-range threshold at load.
describe("the low-confidence threshold fails closed at load", () => {
	test.each([Number.NaN, -0.01, 1.01, Number.POSITIVE_INFINITY])(
		"limits.low_confidence_threshold %s is refused",
		(threshold) => {
			expect(() =>
				parseBusinessConfig({
					limits: { low_confidence_threshold: threshold },
				}),
			).toThrow(/low_confidence_threshold/);
		},
	);

	test("0, 0.6 and 1 are accepted", () => {
		for (const threshold of [0, 0.6, 1])
			expect(
				parseBusinessConfig({ limits: { low_confidence_threshold: threshold } })
					.limits.low_confidence_threshold,
			).toBe(threshold);
	});
});
