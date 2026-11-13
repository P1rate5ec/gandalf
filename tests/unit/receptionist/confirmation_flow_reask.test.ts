// Wave 2 task 11 (amendment "failed reply check", R2-W2-C6): what code says after the reply
// check kept a reply. The first unclear reply is re-asked with the read-back itself, the second
// asks for the keypad, and neither runs outside normal mode. Addition F: every keep path keeps
// EVENTS.unclear_reply's promise ("the system will ask again") in the same turn. The model is
// told "nothing was saved" whenever the caller's words were not taken as an answer.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { EVENTS, LINES } from "../../../src/receptionist/lines.js";
import {
	awaitedCall,
	contactRows,
	coreOf,
	reply,
} from "./confirmation_flow_support.js";
import {
	actionRow,
	audits,
	NAME_SENTENCE,
	proposingCall,
	report,
	saveDetails,
} from "./one_pending_support.js";
import {
	actionsOf,
	assistantTexts,
	auditCount,
	COLLECT_ONE_DIGIT,
	KEYPAD_WORDS,
	keypad,
	NOTHING_SAVED,
	REPLY_NOT_CHECKED,
	REPLY_NOT_UNDERSTOOD,
	reask,
	TOOL,
	tailOf,
	UNCLEAR_REPLY,
	userTexts,
} from "./reask_support.js";
import { auditActions, type Harness, played, said } from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

describe("the brief's new lines (task 11)", () => {
	test("LINES.reply_not_understood, EVENTS.reply_not_checked and EVENTS.nothing_saved are the brief's text", () => {
		const lines = LINES as unknown as Record<string, unknown>;
		const events = EVENTS as unknown as Record<string, unknown>;
		expect(lines.reply_not_understood).toBe(REPLY_NOT_UNDERSTOOD);
		expect(typeof events.reply_not_checked).toBe("function");
		expect((events.reply_not_checked as (t: string) => string)(TOOL)).toBe(
			REPLY_NOT_CHECKED(TOOL),
		);
		expect(events.nothing_saved).toBe(NOTHING_SAVED);
	});
});

describe("a kept reply is re-asked, then the keypad (task 11)", () => {
	test("first unclear is re-asked with the read-back itself", async () => {
		const call = await awaitedCall(
			[{ events: say("Take your time.") }, { events: say("Okay.") }],
			{ judge: ["unclear"] },
		);
		h = call.h;
		const events = await reply(h, "What happens next?");
		expect(said(events)[0]).toBe("Take your time."); // the model answered first
		expect(tailOf(events, reask(call.content))).toBe(reask(call.content));
		expect((await audits(h, "read_back_reasked")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL },
		]);
		expect(await auditActions(h)).not.toContain("read_back_keypad_prompted");
		expect(actionsOf(events)).not.toContainEqual(COLLECT_ONE_DIGIT);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		// The next request's history has the re-ask as exactly one assistant entry.
		await reply(h, "Okay.");
		const entries = assistantTexts(h.scripted.requests.at(-1));
		expect(entries.filter((t) => t === reask(call.content))).toHaveLength(1);
		expect(entries.filter((t) => t.includes(NAME_SENTENCE))).toHaveLength(1);
	});

	test("second unclear asks for the keypad", async () => {
		const call = await awaitedCall(
			[{ events: say("Take your time.") }, { events: say("No rush.") }],
			{ judge: ["unclear", "unclear"] },
		);
		h = call.h;
		// The re-ask is heard to the end, so the next reply is checked again.
		await played(h, await reply(h, "What day is it?"));
		expect(await auditCount(h, "read_back_reasked")).toBe(1);
		const events = await reply(h, "Hmm");
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toHaveLength(
			2,
		);
		expect(said(events)[0]).toBe("No rush.");
		expect(tailOf(events, keypad(call.content))).toBe(keypad(call.content));
		expect(actionsOf(events)).toContainEqual(COLLECT_ONE_DIGIT);
		expect(
			(await audits(h, "read_back_keypad_prompted")).map((a) => a.data),
		).toEqual([{ tool_name: TOOL }]);
		// One re-ask only: the second keep asked for the keypad instead.
		expect(await auditCount(h, "read_back_reasked")).toBe(1);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
	});

	test("no re-ask when the model turn fell back", async () => {
		const call = await awaitedCall(
			[{ error: "unavailable" }, { error: "unavailable" }],
			{ judge: ["unclear"] },
		);
		h = call.h;
		const events = await reply(h, "What happens next?");
		// The path ran: the reply was checked and kept, and the model failed.
		expect((await audits(h, "reply_checked")).map((a) => a.data)).toEqual([
			{ tool_name: TOOL, verdict: "unclear", failed: false, via: "judge" },
		]);
		expect(coreOf(h).mode).toBe("fallback");
		expect(said(events)).toContain(LINES.llm_fallback_apology);
		const actions = await auditActions(h);
		expect(actions).toContain("llm_fallback_entered");
		expect(actions).not.toContain("read_back_reasked");
		expect(actions).not.toContain("read_back_keypad_prompted");
		expect(actions).not.toContain("read_back_repeated");
		const text = said(events).join(" ");
		expect(text).not.toContain(NAME_SENTENCE);
		expect(text).not.toContain(KEYPAD_WORDS);
		expect(await contactRows(h)).toEqual([]);
	});
});

// Addition F: EVENTS.unclear_reply tells the model "the system will ask again"; on every keep
// path code speaks the re-ask (or the keypad prompt) in that same turn.
describe("every keep keeps the promise of unclear_reply (addition F)", () => {
	test.each([
		{ path: "low confidence", text: "Yes.", confidence: 0.3, judge: [] },
		{ path: "judge unclear", text: "Hmm, let me think.", judge: ["unclear"] },
		{ path: "judge hedged", text: "Yes, cancel it.", judge: ["agreed"] },
	] as const)(
		"$path: the model is told it will be asked again, and code asks in the same turn",
		async ({ text, judge, ...rest }) => {
			const call = await awaitedCall([{ events: say("Okay.") }], {
				judge: [...judge],
			});
			h = call.h;
			const events = await reply(
				h,
				text,
				"confidence" in rest ? rest.confidence : undefined,
			);
			expect(userTexts(h.scripted.requests.at(-1)).at(-1)).toBe(
				UNCLEAR_REPLY(TOOL),
			);
			expect(said(events)[0]).toBe("Okay.");
			expect(tailOf(events, reask(call.content))).toBe(reask(call.content));
			expect(await auditCount(h, "read_back_reasked")).toBe(1);
			expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		},
	);
});

describe("the nothing-saved event (R2-W2-C6)", () => {
	test("a nothing-saved event reaches the model when an action is pending but not awaited", async () => {
		const call = await proposingCall([
			saveDetails(),
			{ events: say("Great.") },
		]);
		h = call.h;
		// The read-back was interrupted: heard only in part, so nothing is awaited.
		expect(await report(h, call.turnId, NAME_SENTENCE, true)).toEqual({
			ok: true,
		});
		await reply(h, "Sounds good.");
		expect(h.judge.requests).toHaveLength(0);
		expect(await auditActions(h)).not.toContain("reply_checked");
		const users = userTexts(h.scripted.requests[1]);
		expect(users).toContain("Sounds good.");
		expect(users).toContain(NOTHING_SAVED);
		expect(users.indexOf(NOTHING_SAVED)).toBeGreaterThan(
			users.indexOf("Sounds good."),
		);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
	});

	test("a plain yes with nothing pending is told nothing was saved; other words are not", async () => {
		const call = await awaitedCall([
			{ events: say("What should I change?") },
			{ events: say("Okay.") },
			{ events: say("We open at eight.") },
		]);
		h = call.h;
		await reply(h, "No."); // closes the action: nothing is pending any more
		expect((await actionRow(h, call.actionId)).status).toBe("declined");
		await reply(h, "Yes.");
		expect(userTexts(h.scripted.requests[2]).slice(-2)).toEqual([
			"Yes.",
			NOTHING_SAVED,
		]);
		await reply(h, "What are your hours?");
		expect(userTexts(h.scripted.requests[1])).not.toContain(NOTHING_SAVED);
		expect(userTexts(h.scripted.requests[3]).at(-1)).toBe(
			"What are your hours?",
		);
		expect(
			userTexts(h.scripted.requests[3]).filter((t) => t === NOTHING_SAVED),
		).toHaveLength(1); // only the earlier turn's
	});

	test("no nothing-saved event when the reply check ran this turn", async () => {
		const call = await awaitedCall([{ events: say("Take your time.") }], {
			judge: ["unclear"],
		});
		h = call.h;
		await reply(h, "Hmm, let me think.");
		expect(await auditCount(h, "reply_checked")).toBe(1); // the check ran
		expect(userTexts(h.scripted.requests[1])).not.toContain(NOTHING_SAVED);
	});
});
