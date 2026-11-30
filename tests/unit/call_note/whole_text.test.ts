// F-01, D-124 (C-1): the note is checked as a whole. Each field and each number passes its own
// check, but the name's digits and a shown number's digits can still add up to a card across the
// lines of one text. When `mayBeCard` holds for the whole, the caller's free-text fields (name,
// products) are not shown; if it still holds, the numbers are not shown either. A number that is
// fine once the name is gone still shows, so the lead is kept (invariant 7). Fictional numbers;
// the cards are published test numbers.
import { describe, expect, test } from "vitest";
import { mayBeCard } from "../../../src/domain/call_note/strip.js";
import {
	lines,
	type Over,
	proposed,
	saved,
	sentText,
} from "./records_support.js";

interface Case {
	readonly label: string;
	readonly over: Over;
	/** The caller's own words that, with the numbers, make the card: none may be shown. */
	readonly hidden: readonly string[];
	/** The number's line, fine once the words are gone: it still shows. */
	readonly kept: string;
}

const CASES: readonly Case[] = [
	{
		// 4111 + 416 555 0123 07: 4111416555012307, Visa-shaped and Luhn-valid (the check's own input).
		label: 'name "Unit 4111" and the saved "+14165550123 ext 07"',
		over: {
			call: { from_e164: null },
			details: [saved({ name: "Unit 4111", phone: "+14165550123 ext 07" })],
		},
		hidden: ["Unit 4111", "Unit"],
		kept: "Call back 416 555 0123 ext 07 (confirmed on this call).",
	},
	{
		// 4242 + 424242424242: 4242 4242 4242 4242.
		label: 'name "4242" and the saved "+424242424242"',
		over: {
			call: { from_e164: null },
			details: [saved({ name: "4242", phone: "+424242424242" })],
		},
		hidden: ["4242 (confirmed on this call). Left"],
		kept: "Call back +424242424242 (confirmed on this call).",
	},
	{
		// 4111 + 1111 1111 1111: 4111 1111 1111 1111.
		label: 'name "Visa 4111" and the saved "1111 1111 1111"',
		over: {
			call: { from_e164: null },
			details: [saved({ name: "Visa 4111", phone: "1111 1111 1111" })],
		},
		hidden: ["Visa 4111", "Visa"],
		kept: "Call back 1111 1111 1111 (confirmed on this call).",
	},
	{
		// The caller ID line: 4242 + 424242424242, no number saved.
		label: 'name "4242" and the caller ID "+424242424242"',
		over: {
			call: { from_e164: "+424242424242" },
			details: [saved({ name: "4242" })],
		},
		hidden: ["4242 (confirmed on this call). Left"],
		kept: "They called from +424242424242 (not proof of who called).",
	},
	{
		// A product's name: 4111 + 1111 1111 1111.
		label: 'product "Bolt 4111" and the saved "1111 1111 1111"',
		over: {
			call: { from_e164: null },
			details: [saved({ phone: "1111 1111 1111" })],
			products: ["Bolt 4111"],
		},
		hidden: ["Bolt 4111", "Bolt"],
		kept: "Call back 1111 1111 1111 (confirmed on this call).",
	},
];

describe.each(CASES)(
	"the whole note may be a card: $label",
	({ over, hidden, kept }) => {
		test("neither the page's lines nor the text may hold a card", () => {
			const page = lines(over).join(" ");
			const sent = sentText(over);
			expect(mayBeCard(page), page).toBe(false);
			expect(mayBeCard(sent), sent).toBe(false);
		});

		test("the caller's own words are not shown", () => {
			const page = lines(over).join(" ");
			const sent = sentText(over);
			for (const words of hidden) {
				expect(page, page).not.toContain(words);
				expect(sent, sent).not.toContain(words);
			}
		});

		test("the number, fine on its own, still shows", () => {
			expect(lines(over)).toContain(kept);
			expect(sentText(over)).toContain(kept);
		});
	},
);

test("a product hidden by the whole check still says a product was asked about", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ phone: "1111 1111 1111" })],
		products: ["Bolt 4111"],
	};
	expect(sentText(over)).toContain("Product inquiry");
});

// D-124's second step: with no words left to hide, the numbers that make a card together go too.
// The proposed number is the page's only (S-8), so this one is the page's lines: 4242 4242 and
// +42424242 make 4242 4242 4242 4242.
test("two numbers that make a card together are not both shown on the page", () => {
	const over: Over = {
		call: { from_e164: "+42424242" },
		details: [proposed({ phone: "4242 4242" })],
	};
	const page = lines(over).join(" ");
	expect(mayBeCard(page), page).toBe(false);
	expect(mayBeCard(sentText(over)), sentText(over)).toBe(false);
});

describe("controls: a whole note that is fine shows everything", () => {
	test("a name with no digits and a number with an extension", () => {
		const over: Over = {
			call: { from_e164: null },
			details: [saved({ name: "Maria Lopez", phone: "+14165550123 ext 07" })],
		};
		expect(lines(over)).toEqual([
			"Maria Lopez (confirmed on this call).",
			"Left no request.",
			"Call back 416 555 0123 ext 07 (confirmed on this call).",
			"Nothing for you to do.",
		]);
		expect(sentText(over)).toBe(lines(over).join(" "));
	});

	test("a name with a few digits and a number", () => {
		const over: Over = {
			call: { from_e164: null },
			details: [saved({ name: "Unit 12", phone: "+14165550123" })],
			products: ["Bolt 8"],
		};
		expect(lines(over)).toEqual([
			"Unit 12 (confirmed on this call).",
			"Product inquiry: Bolt 8.",
			"Call back 416 555 0123 (confirmed on this call).",
			"Nothing for you to do.",
		]);
	});

	test("a name and the caller ID line", () => {
		const over: Over = { details: [saved({ name: "Unit 12" })] };
		expect(lines(over)).toEqual([
			"Unit 12 (confirmed on this call).",
			"Left no request.",
			"They called from 416 555 0199 (not proof of who called).",
			"Nothing for you to do.",
		]);
	});
});
