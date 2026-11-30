// F-01, D-123: the digits of every caller free-text field one note shows are counted together. Four
// digits a field is under each field's own limit, but a name and three products make sixteen: a
// card. At 13 or more joined digits, every such field reads "not shown". Published test numbers only.
import { describe, expect, test } from "vitest";
import { digitCount } from "../../../src/domain/call_note/digits.js";
import { mayBeCard } from "../../../src/domain/call_note/strip.js";
import { lines, type Over, saved, sentText, text } from "./records_support.js";

const PRODUCT_NOT_SHOWN = "a product (name not shown)";
const THREE_HIDDEN = `Product inquiry: ${PRODUCT_NOT_SHOWN}, ${PRODUCT_NOT_SHOWN}, ${PRODUCT_NOT_SHOWN}.`;

/** No caller ID: the note's only digits are the caller's own words. */
const over = (name: string, products: readonly string[]): Over => ({
	call: { from_e164: null },
	details: [saved({ name })],
	products: [...products],
});

interface Split {
	readonly label: string;
	readonly name: string;
	readonly products: readonly string[];
	/** Each field's own digits as they would be shown: none may reach the note. */
	readonly pieces: readonly string[];
}

/** 4242 4242 4242 4242 (Luhn-valid), four digits a field: the name and three products. */
const VISA_16: Split = {
	label: "4242 4242 4242 4242 in plain digits",
	name: "Lee 4242",
	products: ["Bolt 4242", "Nut 4242", "Pipe 4242"],
	pieces: ["4242"],
};
/** 4222222222222 (Visa, 13 digits, Luhn-valid): exactly the limit. */
const VISA_13: Split = {
	label: "4222 2222 2222 2 in plain digits, exactly 13",
	name: "Lee 4222",
	products: ["Bolt 2222", "Nut 2222", "Pipe 2"],
	pieces: ["4222", "2222", "Pipe 2"],
};
/** The same 16 in words, Chinese numerals and full-width digits (D-116 counts each as a digit). */
const MIXED_16: Split = {
	label: "4242 4242 4242 4242 in words, Chinese numerals and full-width digits",
	name: "Lee four two four two",
	products: ["Bolt 四二四二", "Nut four two four two", "Pipe ４２４２"],
	pieces: ["four two", "四二", "４２４２", "4242"],
};
/** 4111 1111 1111 1111 with "oh" and CJK: words and numerals only. */
const SPOKEN_16: Split = {
	label: "4111 1111 1111 1111 in digit words and Chinese numerals",
	name: "Lee four one one one",
	products: ["Bolt 一一一一", "Nut one one one one", "Pipe 一一一一 x"],
	pieces: ["four one", "one one", "一一"],
};

describe.each([VISA_16, VISA_13, MIXED_16, SPOKEN_16])(
	"a card split across the name and three products: $label",
	({ name, products, pieces }) => {
		const o = over(name, products);

		test("no field's digits reach the page or the text", () => {
			const page = text(o);
			const sent = sentText(o);
			for (const piece of pieces) {
				expect(page, page).not.toContain(piece);
				expect(sent, sent).not.toContain(piece);
			}
		});

		test("the name shows nothing and each product reads as not shown", () => {
			const all = lines(o);
			expect(
				all.some((line) => line.startsWith("Lee")),
				all.join(" | "),
			).toBe(false);
			expect(all).toContain(THREE_HIDDEN);
		});

		test("the text holds fewer than 13 digits and no card", () => {
			const sent = sentText(o);
			expect(digitCount(sent), sent).toBeLessThan(13);
			expect(mayBeCard(sent), sent).toBe(false);
		});
	},
);

describe("a control: 12 joined digits or fewer are shown as before", () => {
	test("a name and two products, 4 digits each (12)", () => {
		const o = over("Lee 4242", ["Bolt 4242", "Nut 4242"]);
		expect(lines(o)).toEqual([
			"Lee 4242 (confirmed on this call).",
			"Product inquiry: Bolt 4242, Nut 4242.",
			"No number on record.",
			"Nothing for you to do.",
		]);
		expect(sentText(o)).toContain("Bolt 4242, Nut 4242");
	});

	test("a name and three products, 12 digits in words and Chinese numerals", () => {
		const o = over("Lee four two four", [
			"Bolt 四二四",
			"Nut two four two",
			"Pipe 四二四",
		]);
		expect(lines(o)).toEqual([
			"Lee four two four (confirmed on this call).",
			"Product inquiry: Bolt 四二四, Nut two four two, Pipe 四二四.",
			"No number on record.",
			"Nothing for you to do.",
		]);
	});
});
