// F-01, Task 2: what a note may show of a name, a catalogue name and a number. It reaches the
// owner's lock screen, so the caller's own words are the attack (Review Focus 1 and 2). Every card
// is a published test number.
import { describe, expect, test } from "vitest";
import {
	MAX_SHOWN_NAME,
	mayBeCard,
	shownName,
	shownPhone,
} from "../../../src/domain/call_note/strip.js";
import {
	CARD_REDACTION_MARK,
	NUMBER_REMOVED_MARK,
	SECURITY_CODE_REDACTION_MARK,
} from "../../../src/domain/safety/index.js";

const NAMES: [unknown, string | null][] = [
	["Maria Lopez", "Maria Lopez"],
	// What cannot be seen, or turns the text round.
	["Maria‮ zepoL\u0000", "Maria zepoL"],
	["Ma​ria  \n Lopez", "Maria Lopez"],
	["\u001b[31mMaria\u001b[0m Lopez", "Maria Lopez"],
	["\u{E0041}\u{E0042}", null],
	["   ", null],
	["", null],
	// Links, in every dress. Catches: a check on "http" only; on ASCII only; before NFKC; before
	// the invisible characters are gone; a dot that only a browser reads as one.
	["Maria https://evil.example/x", "Maria"],
	["Maria evil.example", "Maria"],
	["Maria (evil.example)", "Maria"],
	["Maria www.evil.example.", "Maria"],
	["Maria evil2.example", "Maria"],
	["Maria пример.рф", "Maria"],
	["Maria ｅｖｉｌ．ｅｘａｍｐｌｅ", "Maria"],
	["Maria evil․example", "Maria"],
	["Maria evil。example", "Maria"],
	["Maria evil｡example", "Maria"],
	["Maria evil.​example", "Maria"],
	["Maria ev­il.example", "Maria"],
	["Maria ℀", "Maria"],
	["Maria \\\\server\\x", "Maria"],
	["Maria <b>x</b>", "Maria"],
	["Maria ﹤b﹥", "Maria"],
	["a@b.co", null],
	["evil.example", null],
	// Digits and marks: nothing of such a name is shown.
	["Call four one six five five five oh one oh seven", null],
	["Maria 416 555 0107", null],
	["4111 1111 1111 1111", null],
	["Maria ４１１１１１１１", null],
	["Maria ٤١١١١١١١", null],
	["Maria 41​11​111", null],
	[`Maria ${CARD_REDACTION_MARK}`, null],
	[`Maria ${CARD_REDACTION_MARK.toUpperCase()}`, null],
	[`Maria ${SECURITY_CODE_REDACTION_MARK}`, null],
	[`Maria ${NUMBER_REMOVED_MARK}`, null],
	// Not text. Catches: a name coerced.
	[{ toString: () => "x" }, null],
	[["Maria"], null],
	[7, null],
	[true, null],
	[null, null],
	[undefined, null],
	// People's real names stay as they are. Catches: a rule that drops a name for an accent, an
	// apostrophe, initials, a script of its own or a hyphen that `maskLongNumbers` rewrites.
	["J. Lee", "J. Lee"],
	["J.R. Smith", "J.R. Smith"],
	["Anne-Marie O'Neil", "Anne-Marie O'Neil"],
	["Siobhán O’Neil", "Siobhán O’Neil"],
	["José Núñez", "José Núñez"],
	["李小龍", "李小龍"],
	["ليلى حسن", "ليلى حسن"],
	["Apartment 12 Maria", "Apartment 12 Maria"],
];

describe("a name", () => {
	test.each(NAMES)("%j", (given, shown) => {
		expect(shownName(given)).toBe(shown);
	});

	test("a hyphen of another kind does not lose the name", () => {
		expect(shownName("Anne‑Marie")).toMatch(/^Anne[-‐]Marie$/);
	});

	// Catches: a second reading (the page's, then the text's) that finds something the first made.
	test("what is shown is shown the same again", () => {
		for (const [given] of NAMES) {
			const once = shownName(given);
			if (once !== null) expect(shownName(once)).toBe(once);
		}
	});

	test("sixty, and no half of a pair", () => {
		expect(MAX_SHOWN_NAME).toBe(60);
		const long = shownName(`${"a".repeat(59)}😀😀`);
		expect(long).toBe("a".repeat(59));
		expect(shownName("b".repeat(90))).toHaveLength(60);
		expect(shownName("c".repeat(60))).toBe("c".repeat(60));
		// Two full-width letters become one each, a ligature becomes many: cut after, not before.
		expect((shownName("ﷺ".repeat(60)) ?? "").length).toBeLessThanOrEqual(60);
	});

	// Catches: the link looked for after the cut, so that half a link is left standing.
	test("a link across the sixtieth letter goes whole", () => {
		const shown = shownName(`${"a".repeat(52)} evil.example/path`);
		expect(shown).toBe("a".repeat(52));
	});
});

test.each([
	["+14165550107", "416 555 0107"],
	["+14165550107 ext 12", "416 555 0107 ext 12"],
	["+12025550123", "202 555 0123"],
	["+442071838750", "+442071838750"],
	["5550107", "5550107"],
	["4165550107", "4165550107"],
])("phone %s", (stored, shown) => {
	expect(shownPhone(stored)).toBe(shown);
});

describe("a possible card", () => {
	const CARDS = [
		"4111111111111111",
		"4012888888881881",
		"378282246310005",
		"6011000990139424",
		"5425233430109903",
	];
	test.each(CARDS)("%s in any dress", (card) => {
		const four = card.match(/.{1,4}/g) ?? [];
		for (const dressed of [
			card,
			four.join(" "),
			`+${card}`,
			`+1${card}`,
			`${four.join("-")} ext 1`,
			card.replace(/\d/g, (d) => String.fromCodePoint(0xff10 + Number(d))),
		])
			expect(mayBeCard(dressed), dressed).toBe(true);
	});

	// Both are numbers `normalizePhone` takes. Catches: a check on the number and the extension
	// apart, or on the text alone (`redactCardNumbers` finds nothing in either).
	test.each(["+14242424242 ext 424242", "+14012888888 ext 881881"])(
		"a card said as a number and its extension: %s",
		(stored) => expect(mayBeCard(stored)).toBe(true),
	);

	test.each([
		"+14165550107",
		"+14165550107 ext 12",
		"+442071838750",
		"5550107",
		"",
	])("an ordinary number is not one: %j", (stored) =>
		expect(mayBeCard(stored)).toBe(false),
	);
});
