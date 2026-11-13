// biome-ignore-all lint/suspicious/noThenProperty: the ReplyStep and ReplyJudgeStep shapes (`then`) are fixed by the brief
/** The reply judge's scripted stand-in, used by session tests and the simulator. */
import { describe, expect, test } from "vitest";
import type { ReplyJudgement } from "../../../src/adapters/reply_judge/port.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";

const INPUT = { read_back: "Tuesday at ten. Is that right?", reply: "hmm" };
const FAILED: ReplyJudgement = { verdict: "unclear", failed: true };
const live = () => new AbortController().signal;

describe("ScriptedReplyJudge", () => {
	test("a verdict step gives that verdict, not failed", async () => {
		const j = new ScriptedReplyJudge([
			"agreed",
			"declined",
			"changed",
			"unclear",
		]);
		const out: ReplyJudgement[] = [];
		for (let i = 0; i < 4; i++) out.push(await j.judge(INPUT, live()));
		expect(out).toEqual([
			{ verdict: "agreed", failed: false },
			{ verdict: "declined", failed: false },
			{ verdict: "changed", failed: false },
			{ verdict: "unclear", failed: false },
		]);
	});

	test("an answer step goes through parseReplyVerdict", async () => {
		const j = new ScriptedReplyJudge([
			{ answer: " Changed. " },
			{ answer: "AGREED!" },
		]);
		expect(await j.judge(INPUT, live())).toEqual({
			verdict: "changed",
			failed: false,
		});
		expect(await j.judge(INPUT, live())).toEqual({
			verdict: "agreed",
			failed: false,
		});
	});

	test.each(["PROBABLY", "yes", "", "agreed declined", "I think agreed"])(
		"an out-of-set answer %j is unclear and failed",
		async (answer) => {
			const j = new ScriptedReplyJudge([{ answer }]);
			expect(await j.judge(INPUT, live())).toEqual(FAILED);
		},
	);

	test("a fail step is unclear and failed", async () => {
		const j = new ScriptedReplyJudge([{ fail: true }]);
		expect(await j.judge(INPUT, live())).toEqual(FAILED);
	});

	test("a throw step rejects (a contract violation the session must survive)", async () => {
		const j = new ScriptedReplyJudge([{ throw: true }]);
		await expect((async () => j.judge(INPUT, live()))()).rejects.toThrow();
	});

	test("a hang step settles only by rejecting when the signal aborts", async () => {
		const j = new ScriptedReplyJudge([{ hang: true }]);
		const controller = new AbortController();
		let settled = false;
		const pending = (async () => j.judge(INPUT, controller.signal))().finally(
			() => {
				settled = true;
			},
		);
		pending.catch(() => undefined);
		await new Promise((r) => setTimeout(r, 100));
		expect(settled).toBe(false);
		controller.abort();
		await expect(pending).rejects.toThrow();
		expect(settled).toBe(true);
	});

	test("a delay step waits, then gives its inner step", async () => {
		const j = new ScriptedReplyJudge([
			{ delay_ms: 60, then: "changed" },
			{ delay_ms: 10, then: { fail: true } },
			{ delay_ms: 10, then: { delay_ms: 10, then: { answer: "declined." } } },
		]);
		const started = Date.now();
		expect(await j.judge(INPUT, live())).toEqual({
			verdict: "changed",
			failed: false,
		});
		expect(Date.now() - started).toBeGreaterThanOrEqual(55);
		expect(await j.judge(INPUT, live())).toEqual(FAILED);
		expect(await j.judge(INPUT, live())).toEqual({
			verdict: "declined",
			failed: false,
		});
	});

	test("requests records each input in order; remaining() counts the steps left", async () => {
		const j = new ScriptedReplyJudge(["agreed", { fail: true }, "unclear"]);
		expect(j.remaining()).toBe(3);
		expect(j.requests).toEqual([]);
		await j.judge({ read_back: "A", reply: "first" }, live());
		expect(j.remaining()).toBe(2);
		await j.judge({ read_back: "B", reply: "second" }, live());
		expect(j.remaining()).toBe(1);
		expect(j.requests).toEqual([
			{ read_back: "A", reply: "first" },
			{ read_back: "B", reply: "second" },
		]);
	});

	test('an exhausted queue throws "reply judge script ran out"', async () => {
		const empty = new ScriptedReplyJudge([]);
		expect(empty.remaining()).toBe(0);
		await expect((async () => empty.judge(INPUT, live()))()).rejects.toThrow(
			"reply judge script ran out",
		);
		const one = new ScriptedReplyJudge(["agreed"]);
		await one.judge(INPUT, live());
		expect(one.remaining()).toBe(0);
		await expect((async () => one.judge(INPUT, live()))()).rejects.toThrow(
			"reply judge script ran out",
		);
	});
});
