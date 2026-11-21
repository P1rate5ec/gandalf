import { describe, expect, test } from "vitest";
import { noteKinds, render, say } from "./support.js";

/**
 * The governing rule of fix round 1: a token is rendered only on POSITIVE evidence of what it
 * is; on doubt it is left as written with a note. Each block names the review finding it pins
 * (stages/07_review/output/2026-11-21-speech-rendering-review.md).
 */

describe("SPR-1: an amount followed by a magnitude word", () => {
	test.each([
		["$1.5 million", "one point five million dollars"],
		["$5 thousand", "five thousand dollars"],
		["$2 billion", "two billion dollars"],
		["$5 hundred", "five hundred dollars"],
		["-$1.5 million", "minus one point five million dollars"],
		["EUR 1.5 million", "one point five million euros"],
		[
			"The budget is $2.25 million.",
			"The budget is two point two five million dollars.",
		],
	])("%s is said with the magnitude inside the amount", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test.each([
		["$5 grand"],
		["$20 k"],
		["$20k"],
		["$20K"],
		["$5 K"],
		["$3 mil"],
		["$2 bn"],
		["$5 thousands"],
		["$1–2 million"],
		["$1-$2 million"],
		["$5 to $10 million"],
	])("%s is left as written with a note", (written) => {
		expect(say(written)).toBe(written);
		expect(noteKinds(written)).toContain("left_alone");
	});
});

describe("SPR-2: ddd-dddd is a phone number only on positive evidence", () => {
	const LOCAL = "five five five, zero one four two";
	test.each([
		["Call 555-0142.", `Call ${LOCAL}.`],
		["Our number is 555-0142.", `Our number is ${LOCAL}.`],
		["Tel. 555-0142", `Tel. ${LOCAL}`],
		["Text 555-0142 to confirm.", `Text ${LOCAL} to confirm.`],
		["fax 555-0142", `fax ${LOCAL}`],
	])("phone after a call word: %s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test.each([
		[
			"We laid 500-1000 blocks.",
			"We laid five hundred to one thousand blocks.",
		],
		[
			"It costs 150-2000 TTD.",
			"It costs one hundred fifty to two thousand TT dollars.",
		],
		[
			"About 100-2000 people came.",
			"About one hundred to two thousand people came.",
		],
		["200-3000 sq ft", "two hundred to three thousand square feet"],
	])("range before a unit, currency or plural noun: %s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test.each([
		["555-0142"],
		["Ref 555-0142."],
		["Call us about 500-1000 blocks."],
		["Option 555-1234 works"],
	])("no evidence, or both kinds, left as written: %s", (written) => {
		expect(say(written)).toBe(written);
		expect(noteKinds(written)).toContain("left_alone");
	});
});

describe("SPR-10: a phone number written with a space and a hyphen", () => {
	test("868 555-0199 is one phone number", () => {
		const result = render("868 555-0199");
		expect(result.spoken).toBe(
			"eight six eight, five five five, zero one nine nine",
		);
		expect(result.segments.map((s) => s.kind)).toEqual(["phone"]);
	});

	test("555 0199 after a call word is one phone number", () => {
		const result = render("Call 555 0199.");
		expect(result.spoken).toBe("Call five five five, zero one nine nine.");
		expect(result.segments.filter((s) => s.kind === "phone")).toHaveLength(1);
	});

	test("555 0199 with no sign of a phone is left as written, not half a quantity", () => {
		expect(say("555 0199")).toBe("555 0199");
		expect(noteKinds("555 0199")).toContain("left_alone");
		expect(say("We laid 120 1500 sheets")).toBe(
			"We laid one hundred twenty one thousand five hundred sheets",
		);
	});
});

describe("SPR-7: dates that do not exist, written with a month name", () => {
	test.each([
		["on February 30th"],
		["June 31st"],
		["February 29, 2027"],
		["29 February 2027"],
		["Feb 29, 2027"],
		["31st of April"],
	])("left as written and noted: %s", (written) => {
		expect(say(written)).toBe(written);
		expect(noteKinds(written)).toContain("invalid_value");
	});

	test("a real February 29th is still said", () => {
		expect(say("February 29, 2028")).toBe(
			"February twenty-ninth, twenty twenty-eight",
		);
	});
});

describe("SPR-8: a yearless numeric date needs what follows to allow a date", () => {
	const order = { dateOrder: "month_day" } as const;
	test.each([
		["Hang it on 5/8 drywall."],
		["Lay it on 3/4 plywood."],
		["The deposit is due 1/2 up front."],
	])("a fraction before a noun stays as written: %s", (written) => {
		expect(say(written, order)).toBe(written);
		expect(noteKinds(written, order)).toContain("left_alone");
	});

	test.each([
		["on 11/21.", "on November twenty-first."],
		["due 11/21, please", "due November twenty-first, please"],
		["on 11/21 at 9 AM", "on November twenty-first at nine in the morning"],
		["until 11/21", "until November twenty-first"],
		["starting 11/21 Monday", "starting November twenty-first Monday"],
	])("still a date: %s", (written, spoken) => {
		expect(say(written, order)).toBe(spoken);
	});
});

describe("SPR-9: identifiers digit by digit", () => {
	test.each([
		[
			"If you are in danger, hang up and call 911 now.",
			"If you are in danger, hang up and call nine one one now.",
		],
		["Call 811 before you dig.", "Call eight one one before you dig."],
		["999", "nine nine nine"],
		["112", "one one two"],
		["dial 119", "dial one one nine"],
		["110", "one one zero"],
		["311", "three one one"],
		["Your code is 123456.", "Your code is one two three four five six."],
		["Your code is 4821.", "Your code is four eight two one."],
		[
			"confirmation number 48213",
			"confirmation number four eight two one three",
		],
		["zip 33101", "zip three three one zero one"],
		["postal code 33101", "postal code three three one zero one"],
		["PIN 4821", "PIN four eight two one"],
		["Order 48213.", "Order four eight two one three."],
		["Room 101 is ready.", "Room one zero one is ready."],
		["unit 12", "unit one two"],
		["ticket: 4821", "ticket: four eight two one"],
		["reference #4821", "reference number four eight two one"],
		["press 12", "press one two"],
		["Order #1234", "Order number one two three four"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test.each([
		["order 12 posts", "order twelve posts"],
		["Ship to 90210.", "Ship to ninety thousand two hundred ten."],
		["For 3 posts.", "For three posts."],
		["#12", "number twelve"],
	])("a quantity stays a quantity: %s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});
});

describe("SPR-11: the 17th of November", () => {
	test("the article is not said twice", () => {
		expect(say("on the 17th of November")).toBe(
			"on the seventeenth of November",
		);
		expect(say("17th of November")).toBe("the seventeenth of November");
	});
});

describe("SPR-12: more decimals than the currency has", () => {
	test.each([["$5.000"], ["$3.459"], ["¥500.50"], ["¥500.00"]])(
		"%s is left as written with a note",
		(written) => {
			expect(say(written)).toBe(written);
			expect(noteKinds(written)).toContain("left_alone");
		},
	);

	test("fewer decimals than the currency has are still read", () => {
		expect(say("$1249.5")).toBe(
			"one thousand two hundred forty-nine dollars and fifty cents",
		);
	});
});

describe("SPR-13: no abbreviation inside a spelled email address", () => {
	test.each([
		["info at qty dot com"],
		["j o e at appt dot co"],
		["qty at example dot com"],
		["info at example dot qty"],
	])("%s", (written) => {
		expect(say(written)).toBe(written);
	});

	test("an abbreviation after the word 'at' is still expanded", () => {
		expect(say("at approx. 10 AM")).toBe("at approximately ten in the morning");
	});
});

describe("SPR-14: an amount-first code is money only when configured", () => {
	test("three capitals after a whole number before a word are not money", () => {
		const result = render("We need 3 CAD drawings.");
		expect(result.spoken).toBe("We need three CAD drawings.");
		expect(result.segments.some((s) => s.kind === "money")).toBe(false);
	});

	test("a code with no configured name is not said as money", () => {
		const result = render("Use 12 AWG wire.");
		expect(result.spoken).toBe("Use twelve AWG wire.");
		expect(result.segments.some((s) => s.kind === "money")).toBe(false);
		expect(result.notes).toEqual([]);
	});

	test("a configured code with decimals, or at the end, is money", () => {
		expect(say("1,249.50 EUR is due")).toBe(
			"one thousand two hundred forty-nine euros and fifty cents is due",
		);
		expect(say("Pay 3 CAD.")).toBe("Pay three Canadian dollars.");
	});
});

describe("SPR-15: d:dd is a time only on evidence", () => {
	test.each([
		["A 1:50 scale drawing."],
		["The score was 21:14."],
		["Roof pitch 4:12"],
		["mix 1:30 ratio"],
		["9:30"],
		["14:00"],
		["10:00"],
	])("left as written with a note: %s", (written) => {
		expect(say(written)).toBe(written);
		expect(noteKinds(written)).toContain("left_alone");
	});

	test.each([
		["at 9:30", "at nine thirty"],
		["by 14:00", "by two in the afternoon"],
		["Tuesday 9:30", "Tuesday nine thirty"],
		["9:30 on Tuesday", "nine thirty on Tuesday"],
		["Nov 17, 9:30", "November seventeenth, nine thirty"],
		["09:05", "nine oh five in the morning"],
		["00:15", "twelve fifteen at night"],
		["from 9:30 to 10:30", "from nine thirty to ten thirty"],
		["at 9:00 or 10:00", "at nine o'clock or ten o'clock"],
		[
			"from 14:00–15:30",
			"from two in the afternoon to three thirty in the afternoon",
		],
		["12:00 noon", "twelve noon"],
		["10:30 AM", "ten thirty in the morning"],
	])("a time: %s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});
});

describe("SPR-4: a bare $ resolved by configuration is noted", () => {
	test("the rendering is as configured, with a note", () => {
		expect(say("$1,249.50")).toBe(
			"one thousand two hundred forty-nine dollars and fifty cents",
		);
		expect(noteKinds("$1,249.50")).toEqual(["currency_assumed"]);
	});

	test("a code written in the text needs no note", () => {
		expect(noteKinds("$5.00 TTD")).toEqual([]);
		expect(noteKinds("USD $5.00")).toEqual([]);
		expect(noteKinds("TT$100.00")).toEqual([]);
		expect(noteKinds("1,249.50 EUR")).toEqual([]);
	});
});

describe("SPR-22: a code with no configured name is left as written", () => {
	test.each([["USD 5.00"], ["1,249.50 EUR"], ["EUR 20"]])(
		"with the defaults: %s",
		(written) => {
			const result = render(written, { currencies: {}, currencySymbols: {} });
			expect(result.spoken).toBe(written);
			expect(result.notes.map((n) => n.kind)).toEqual([
				"currency_name_missing",
			]);
		},
	);

	test("configured, but not this code", () => {
		expect(say("500.00 CHF")).toBe("500.00 CHF");
		expect(noteKinds("500.00 CHF")).toEqual(["currency_name_missing"]);
	});
});
