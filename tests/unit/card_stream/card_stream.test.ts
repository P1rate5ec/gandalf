import { describe, expect, test } from "vitest";
import type { LlmMessage } from "../../../src/adapters/llm/port.js";
import {
	CardDigitTrail,
	digitRuns,
} from "../../../src/domain/safety/card_stream.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/redact_card_numbers.js";
import { guardCallerCardTexts } from "../../../src/receptionist/provider_card_guard.js";

const PAN = "4111111111111111";

describe("digit runs", () => {
	test("a digit word glued to digits is one run", () => {
		const runs = digitRuns(`four111 ${PAN.slice(4)}`);
		expect(runs.map((run) => run.digits).join("")).toBe(PAN);
	});

	test("fillers between groups stay inside the run", () => {
		expect(digitRuns("4111 uh 1111 um 1111 er 1111")[0]?.digits).toBe(PAN);
	});

	test("a lone digit word is a one-digit run and does not start a card", () => {
		expect(
			digitRuns("I need one estimate on Tuesday").map((run) => run.digits),
		).toEqual(["1"]);
		const trail = new CardDigitTrail();
		expect(trail.push(0, "I need one estimate on Tuesday").redactions).toBe(0);
		const later = trail.push(1, "411111111111111");
		expect(later.burned).toEqual([]);
	});
});

describe("a card split across the call", () => {
	test("three turns, none of them a card alone, redact every turn", () => {
		const trail = new CardDigitTrail();
		const first = trail.push(0, PAN.slice(0, 6));
		const second = trail.push(1, PAN.slice(6, 12));
		const third = trail.push(2, PAN.slice(12));
		expect(first.redactions).toBe(0);
		expect(second.redactions).toBe(0);
		expect(third.text).toContain(CARD_REDACTION_MARK);
		expect(third.text).not.toMatch(/\d/);
		expect(third.burned.map((item) => item.seq).sort()).toEqual([0, 1]);
		for (const item of third.burned) expect(item.text).not.toMatch(/\d/);
	});

	test("a glued word on one turn is redacted before it is stored", () => {
		const trail = new CardDigitTrail();
		const result = trail.push(0, `card four111 ${PAN.slice(4)} please`);
		expect(result.text).toContain(CARD_REDACTION_MARK);
		expect(result.text).not.toContain("1111");
		expect(result.text).not.toContain("four111");
	});

	test("a corrected phone number is not glued to the previous one", () => {
		const trail = new CardDigitTrail();
		trail.push(0, "I'm Ana Lima, my number is 416 555 01 15.");
		const corrected = trail.push(1, "No, it's 416 555 01 50.");
		expect(corrected.redactions).toBe(0);
		expect(corrected.text).toContain("416 555 01 50");
		expect(corrected.burned).toEqual([]);
	});

	test("a phone number is left until something completes a card", () => {
		const trail = new CardDigitTrail();
		const phone = trail.push(0, "call me on 4165550199");
		expect(phone.redactions).toBe(0);
		expect(phone.text).toContain("4165550199");
	});

	test("keypad digits continue a spoken prefix", () => {
		const messages: LlmMessage[] = [
			{ role: "user", text: `The number is ${PAN.slice(0, 8)}` },
			{ role: "user", text: "[transfer failed]" },
			{
				role: "user",
				text: `[keypad: caller pressed ${PAN.slice(8)}]`,
			},
		];
		const guarded = guardCallerCardTexts(messages);
		expect(guarded[0]).toMatchObject({
			text: expect.stringContaining(CARD_REDACTION_MARK),
		});
		expect(JSON.stringify(guarded)).not.toContain(PAN.slice(0, 8));
		expect(JSON.stringify(guarded)).not.toContain(PAN.slice(8));
		expect(guarded[1]).toEqual(messages[1]);
	});

	test("a card begun with one or two digits at the end of a sentence about it is completed", () => {
		for (const said of ["my card is 4", "It's my Visa, four", "the card: 41"]) {
			const begun = said.endsWith("41") ? 2 : 1;
			const trail = new CardDigitTrail();
			expect(trail.push(0, said).redactions).toBe(0);
			const rest = trail.push(1, PAN.slice(begun));
			expect(rest.text, said).not.toMatch(/\d/);
			expect(rest.burned.map((item) => item.seq)).toEqual([0]);
		}
	});

	test("a short number at the end of any other sentence starts nothing", () => {
		const trail = new CardDigitTrail();
		trail.push(0, "We are at unit 4");
		const later = trail.push(1, PAN.slice(1));
		expect(later.burned).toEqual([]);
	});

	test("names the earlier digits of a card only when whole entries make it up", () => {
		const trail = new CardDigitTrail();
		trail.push(0, PAN.slice(0, 12));
		expect(trail.push(1, PAN.slice(12)).card_parts).toEqual([PAN.slice(0, 12)]);
		expect(new CardDigitTrail().push(0, "4165550199").card_parts).toEqual([]);
	});

	test("eight quiet turns forget a phone number, so a later card stands alone", () => {
		const trail = new CardDigitTrail();
		trail.push(0, "4165550199");
		for (let seq = 1; seq <= 8; seq++) trail.push(seq, "yes please");
		const later = trail.push(9, PAN);
		expect(later.burned).toEqual([]);
		expect(later.text).toContain(CARD_REDACTION_MARK);
	});
});
