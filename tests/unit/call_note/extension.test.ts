// F-01, D-124 (C-2): a number that passes on its own, but whose digits joined with its extension
// may be a card, is shown without the extension: "416 555 0101 (extension not shown)". The lead is
// kept (invariant 7) and the card's digits are never formed (invariant 6). A number whose own
// digits may be a card is still hidden. Fictional 555-01xx numbers; the card is a published test
// number.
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

		test("the number is shown, the extension is not", () => {
			const o = given(phone);
			expect(lines(o).join(" ")).toContain(
				`Call back ${shown} (extension not shown)`,
			);
			const sent = sentText(o);
			expect(sent).toContain(`${shown} (extension not shown)`);
			expect(sent).not.toContain(`ext ${ext}`);
			expect(sent).not.toContain(HIDDEN);
			expect(mayBeCard(sent), sent).toBe(false);
		});

		test("never agreed to: the page shows it the same way, marked", () => {
			const page = lines(given(phone, false)).join(" ");
			expect(page).toContain(`${shown} (extension not shown)`);
			expect(page).not.toContain(`ext ${ext}`);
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
