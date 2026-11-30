// F-01, D-124 (C-2), changed by RD-2 (RD-N16; D-132, D-133): digits are judged as printed, without
// the unprinted 1 of a stored E.164. These two numbers with their extensions print no window, so
// they are shown whole (before: "416 555 0101 (extension not shown)"). The lead is kept
// (invariant 7) and no card's digits are formed (invariant 6). A number whose own digits may be a
// card is still hidden. Fictional 555-01xx numbers; the card is a published test number.
import { describe, expect, test } from "vitest";
import { mayBeCard } from "../../../src/domain/call_note/strip.js";
import {
	lines,
	type Over,
	proposed,
	saved,
	sentText,
} from "./records_support.js";

const HIDDEN = "A number was given and is not shown (it may be a card number).";

/** No caller ID and no name: the number's line is the note's only digits. */
const given = (phone: string, agreed = true): Over => ({
	call: { from_e164: null },
	details: [agreed ? saved({ phone }) : proposed({ phone })],
});

/**
 * Each base number alone is 11 digits, no card. Joined with its extension: 1416555010112 (13,
 * Luhn-valid) and 14165550109123 (14, Luhn-valid).
 */
const JOINED = [
	{ phone: "+14165550101 ext 12", shown: "416 555 0101", ext: "12" },
	{ phone: "+14165550109 ext 123", shown: "416 555 0109", ext: "123" },
] as const;

describe.each(JOINED)(
	"only the join with its extension may be a card: $phone",
	({ phone, shown, ext }) => {
		test("the fixture: the number alone is fine, the whole may be a card", () => {
			expect(mayBeCard(phone.replace(/ ext \d+$/, ""))).toBe(false);
			expect(mayBeCard(phone)).toBe(true);
		});

		// RD-N16: was "the number is shown, the extension is not".
		test("the number is shown whole, with the extension", () => {
			const o = given(phone);
			// RD-N16
			expect(lines(o).join(" ")).toContain(`Call back ${shown} ext ${ext}`);
			const sent = sentText(o);
			// RD-N16
			expect(sent).toContain(`${shown} ext ${ext}`);
			expect(sent).not.toContain("extension not shown");
			expect(sent).not.toContain(HIDDEN);
			expect(mayBeCard(sent), sent).toBe(false);
		});

		test("never agreed to: the page shows it the same way, marked", () => {
			const page = lines(given(phone, false)).join(" ");
			// RD-N16: shown whole.
			expect(page).toContain(`${shown} ext ${ext}`);
			expect(page).not.toContain("extension not shown");
			expect(mayBeCard(page), page).toBe(false);
		});
	},
);

describe("a number whose own digits may be a card is still hidden", () => {
	test.each(["+378282246310005", "+378282246310005 ext 12"])("%s", (phone) => {
		const o = given(phone);
		expect(lines(o)).toContain(HIDDEN);
		const page = lines(o).join(" ");
		expect(page).not.toContain("378282246310005");
		expect(page).not.toContain("extension not shown");
	});
});

test("a control: a number and extension that are fine show both", () => {
	const o = given("+14165550123 ext 07");
	expect(mayBeCard("+14165550123 ext 07")).toBe(false);
	expect(lines(o)).toEqual([
		"Left no request.",
		"Call back 416 555 0123 ext 07 (confirmed on this call).",
		"Nothing for you to do.",
	]);
});
