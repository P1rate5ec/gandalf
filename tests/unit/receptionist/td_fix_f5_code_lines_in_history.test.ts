// td-fix F-5 (test day 2026-11-30, call 4da95d10): after a keypad yes booked a visit, code said
// "Your visit number is 3 7 7 1, 2 5 4 8", then the model said "I don't have a visit number from
// the system, so please disregard the number I gave". The number was real.
//
// What the model receives today (found by this test's author): the commit outcome is spoken by
// code (`speakCode`, keypad_flow.ts / confirmation_flow.ts) and enters the history only as a plain
// assistant message, indistinguishable from the model's own words; the outcome event that follows
// (`commitEvent`, EVENTS.action_outcome) carries only status, code and data (no visit number, no
// spoken words), and the confirmed-state note strips every numeral. So the system never vouches
// for the number, and the hard rules ("facts only from tool results") make the model retract it.
//
// Frozen expectation, at the level of what the model is sent: after a commit spoken by code, the
// NEXT model request carries the exact words code spoke (a) as assistant-said text, as today, and
// (b) attributed to the system: inside a code event (a user message starting with "[") or a tool
// message, as a tool's own words are (`spoken_to_caller_by_system`). Both the keypad yes and the
// spoken yes (reply check) paths, for a booking and for saved details.
//
// Code-spoken paths reviewed (src/receptionist): speakCode (greeting, fallback lines, limits,
// silence, emergency follow-up, other language, card lines, commit outcomes) adds assistant text;
// speakToolWords and a tool's read-back prompt reach history as the tool message's
// spoken_to_caller_by_system; the acknowledgement line via speakForLastTool; the emergency script
// via scriptInHistory; code prompts via emitPrompt's assistant entry. Of these, only the commit
// outcome states a fact (a visit number, a booked time) that no system message backs.

import { afterEach, describe, expect, test } from "vitest";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { awaitedCall, reply, SAVED_LINE } from "./confirmation_flow_support.js";
import { press } from "./keypad_flow_support.js";
import { type Harness, said } from "./support.js";
import { bookingHeard } from "./w2_15r_support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const VISIT_LINE =
	/^You're booked for .+\. Your visit number is \d \d \d \d, \d \d \d \d\./;

function assistantTexts(request: LlmRequest | undefined): string[] {
	return (request?.messages ?? []).flatMap((m) =>
		m.role === "assistant" ? [m.text] : [],
	);
}

/** Texts the system vouches for: code events (user messages starting with "[") and tool results. */
function systemTexts(request: LlmRequest | undefined): string[] {
	return (request?.messages ?? []).flatMap((m) => {
		if (m.role === "user" && m.text.startsWith("[")) return [m.text];
		if (m.role === "tool") return [m.content];
		return [];
	});
}

/** The spoken words as they may appear inside an event or JSON (quotes possibly escaped). */
function containsSpoken(texts: string[], spoken: string): boolean {
	const escaped = JSON.stringify(spoken).slice(1, -1);
	return texts.some((t) => t.includes(spoken) || t.includes(escaped));
}

function expectCodeLineVouched(
	request: LlmRequest | undefined,
	spoken: string,
) {
	expect(
		assistantTexts(request).join("\n"),
		"said, as assistant text",
	).toContain(spoken);
	expect(
		containsSpoken(systemTexts(request), spoken),
		`the system vouches for the words it spoke: ${JSON.stringify(systemTexts(request))}`,
	).toBe(true);
}

describe("F-5: words code spoke for a commit reach the next model request as the system's", () => {
	test("keypad 1 books a visit: the visit number line is vouched for by the system", async () => {
		const call = await bookingHeard([{ events: say("Anything else?") }]);
		h = call.h;
		const events = await press(h, "1");
		const spoken = said(events)[0] ?? "";
		expect(spoken).toMatch(VISIT_LINE);
		expectCodeLineVouched(h.scripted.requests.at(-1), spoken);
	});

	test("a spoken yes books a visit: the visit number line is vouched for by the system", async () => {
		const call = await bookingHeard([{ events: say("Anything else?") }]);
		h = call.h;
		const events = await reply(h, "Yes.");
		const spoken = said(events)[0] ?? "";
		expect(spoken).toMatch(VISIT_LINE);
		expectCodeLineVouched(h.scripted.requests.at(-1), spoken);
	});

	test("the visit number stays vouched for in a later turn", async () => {
		const call = await bookingHeard([
			{ events: say("Anything else?") },
			{ events: say("Sure.") },
		]);
		h = call.h;
		const events = await press(h, "1");
		const spoken = said(events)[0] ?? "";
		await reply(h, "What was my visit number again?");
		expectCodeLineVouched(h.scripted.requests.at(-1), spoken);
	});

	test("keypad 1 saves details: the saved line is vouched for by the system", async () => {
		const call = await awaitedCall([{ events: say("Anything else?") }]);
		h = call.h;
		const events = await press(h, "1");
		expect(said(events)[0]).toBe(SAVED_LINE);
		expectCodeLineVouched(h.scripted.requests.at(-1), SAVED_LINE);
	});
});
