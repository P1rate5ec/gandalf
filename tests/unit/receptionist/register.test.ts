// The fixed lines sound like a person: the keypad is offered only after an unclear answer, and
// nothing is promised before there is a number.
import { describe, expect, test } from "vitest";
import { FallbackConversation } from "../../../src/receptionist/fallback_mode.js";
import { LINES } from "../../../src/receptionist/lines.js";

const KEYPAD = /\bpress\b|\bkey\b|\bpound\b/i;
const speech = (text: string) => ({ kind: "speech" as const, text });
const convo = (caller_id: string | null) =>
	new FallbackConversation({ caller_id, default_country: "CA" });

describe("keypad wording only after an unclear answer", () => {
	test("the number: first asked plainly, then with the keypad, and never called a menu", () => {
		const c = convo(null);
		c.start(LINES.llm_fallback_apology);
		const first = c.handle(speech("Ana Lima"));
		expect(first.lines.join(" ")).not.toMatch(KEYPAD);
		// The keys still work from the first question on.
		expect(first.actions.map((a) => a.kind)).toEqual(["collect_dtmf"]);
		expect(c.handle(speech("four one six")).lines.join(" ")).toMatch(KEYPAD);
	});

	test("the caller ID and the read-back: the same", () => {
		const c = convo("+14165550101");
		c.start(LINES.llm_fallback_apology);
		expect(c.handle(speech("Ana Lima")).lines.join(" ")).not.toMatch(KEYPAD);
		expect(c.handle(speech("hmm")).lines.join(" ")).toMatch(KEYPAD);
		const read = c.handle(speech("416 555 0199"));
		expect(read.lines).toEqual([
			"I have 4 1 6, 5 5 5, 0 1 9 9. Is that right?",
		]);
		expect(c.handle(speech("hmm")).lines.join(" ")).toMatch(KEYPAD);
		expect(c.handle(speech("no")).lines).toEqual([
			LINES.fallback_ask_right_number,
		]);
	});
});

test("no line of the fallback promises a call before a number is known", () => {
	for (const line of [
		LINES.spool_apology,
		LINES.llm_fallback_apology,
		LINES.fallback_bounded_close,
	])
		expect(line).not.toMatch(/call you back|follow up/i);
});
