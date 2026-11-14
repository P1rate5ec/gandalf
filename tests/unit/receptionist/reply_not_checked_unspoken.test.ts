// Wave 2 task 13, fix round 1, ruling U.1 (review Minor 1): after a failed reply check,
// `reply_not_checked` is added to the model's history only once the keypad prompt was actually
// spoken. The gap: the action is still promptable when the failure path starts, but lapses
// before the keypad prompt (here, while "Sorry, I didn't catch that." is being said: the
// ManualClock is moved inside `speakCode` for that line), so the prompt is never spoken.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { awaitedCall, coreOf, reply } from "./confirmation_flow_support.js";
import { actionRow, audits, CA } from "./one_pending_support.js";
import {
	KEYPAD_WORDS,
	READ_BACK_LAPSED,
	REPLY_NOT_CHECKED,
	TOOL,
	userTexts,
} from "./reask_support.js";
import { auditActions, type Harness, said } from "./support.js";

const TTL = { ...CA, limits: { pending_action_ttl_seconds: 180 } };

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

function historyTexts(harness: Harness): string[] {
	return coreOf(harness)
		.history.snapshot()
		.filter((m) => m.role === "user")
		.map((m) => (m as { text: string }).text);
}

describe("U.1: reply_not_checked only after the keypad prompt was spoken", () => {
	test("the read-back lapses while the 'not caught' line is said: no keypad prompt, and no reply_not_checked in the history", async () => {
		const call = await awaitedCall(
			[{ events: say("Let me take a message.") }, { events: say("Sure.") }],
			{ config: TTL, judge: [{ fail: true }] },
		);
		h = call.h;
		const harness = h;
		const core = coreOf(harness);
		const speak = core.speakCode.bind(core);
		core.speakCode = (turn, lines) => {
			if (lines.includes(LINES.reply_not_understood))
				harness.services.clock.advance(200_000);
			return speak(turn, lines);
		};
		const events = await reply(harness, "Probably");
		// The failure path ran (the judge failed) and its first line was said.
		expect((await audits(harness, "reply_checked"))[0]?.data).toMatchObject({
			failed: true,
		});
		expect(said(events)).toContain(LINES.reply_not_understood);
		// The keypad prompt was not spoken: it lapsed first.
		expect(said(events).join(" ")).not.toContain(KEYPAD_WORDS);
		expect(await auditActions(harness)).not.toContain(
			"read_back_keypad_prompted",
		);
		expect((await actionRow(harness, call.actionId)).status).toBe("expired");
		// So the model is told of the lapse, never that the reply went unchecked.
		expect(historyTexts(harness)).toContain(READ_BACK_LAPSED(TOOL));
		expect(historyTexts(harness)).not.toContain(REPLY_NOT_CHECKED(TOOL));
		const request = harness.scripted.requests.at(-1);
		expect(userTexts(request)).not.toContain(REPLY_NOT_CHECKED(TOOL));
	});
});
