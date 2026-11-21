import { describe, expect, test } from "vitest";
import {
	DEFAULT_SPEECH_OPTIONS,
	renderForSpeech,
} from "../../../src/domain/speech/index.js";
import { noteKinds, render, say } from "./support.js";

describe("money: written form to spoken words", () => {
	test.each([
		[
			"$1,249.50",
			"one thousand two hundred forty-nine dollars and fifty cents",
		],
		["$1,249.00", "one thousand two hundred forty-nine dollars"],
		["$0.50", "fifty cents"],
		["$0.00", "zero dollars"],
		["$1.00", "one dollar"],
		["$1.01", "one dollar and one cent"],
		["$0.01", "one cent"],
		["-$5.00", "minus five dollars"],
		["$-5.00", "minus five dollars"],
		["−$0.50", "minus fifty cents"],
		["$5", "five dollars"],
		["$ 5.00", "five dollars"],
		["$1249.5", "one thousand two hundred forty-nine dollars and fifty cents"],
		[
			"1,249.50 EUR",
			"one thousand two hundred forty-nine euros and fifty cents",
		],
		[
			"-1,249.50 EUR",
			"minus one thousand two hundred forty-nine euros and fifty cents",
		],
		["EUR 20", "twenty euros"],
		["€20", "twenty euros"],
		["20 €", "twenty euros"],
		["1 EUR", "one euro"],
		["£1.50", "one pound and fifty pence"],
		["£0.01", "one penny"],
		["TT$100.00", "one hundred TT dollars"],
		["100.00 TTD", "one hundred TT dollars"],
		["1.00 TTD", "one TT dollar"],
		["12.25 CAD", "twelve Canadian dollars and twenty-five cents"],
		["$1,000,000.00", "one million dollars"],
		["$1,000,000,000.00", "one billion dollars"],
		["$3.459", "three point four five nine dollars"],
		["¥500", "five hundred yen"],
		["¥500.50", "five hundred point five zero yen"],
		["¥500.00", "five hundred yen"],
		["$5.000", "five dollars"],
		["$200–$300", "two hundred dollars to three hundred dollars"],
		["$200-$300", "two hundred dollars to three hundred dollars"],
		["$200 – $300", "two hundred dollars to three hundred dollars"],
		["$45/hr", "forty-five dollars per hour"],
		["$3.50/sq ft", "three dollars and fifty cents per square foot"],
		[
			"The total is $12,495.00.",
			"The total is twelve thousand four hundred ninety-five dollars.",
		],
		["($5.00)", "(five dollars)"],
		["$5.00 TTD", "five TT dollars"],
		["USD $5.00", "five dollars"],
		["USD5", "five dollars"],
		["approx. $500", "approximately five hundred dollars"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test("the British 'and' is an option", () => {
		expect(say("$105.00", { hundredsAnd: true })).toBe(
			"one hundred and five dollars",
		);
		expect(say("$1,005.20", { hundredsAnd: true })).toBe(
			"one thousand and five dollars and twenty cents",
		);
	});

	test("a recognised code with no configured name is spelled and noted", () => {
		const whole = render("500.00 CHF");
		expect(whole.spoken).toBe("five hundred C H F");
		expect(whole.notes.map((n) => n.kind)).toEqual(["currency_name_missing"]);
		expect(say("12.50 CHF")).toBe("twelve point five zero C H F");
	});

	test.each([
		["$20k"],
		["$1,24"],
		["$05.00"],
		["$1,2345.00"],
		["$5.00.00"],
		["$1,000-2,000"],
		["$5-10 each"],
		["$200-3000 total"],
	])("left exactly as written: %s", (written) => {
		expect(say(written)).toBe(written);
	});

	test("three capitals after a number are money only for a currency code", () => {
		expect(say("5 AMP")).toBe("five AMP");
		expect(say("20 PSI")).toBe("twenty PSI");
	});

	test("a bare symbol is never guessed: unresolved without options", () => {
		const result = renderForSpeech("$1,249.50", DEFAULT_SPEECH_OPTIONS);
		expect(result.spoken).toBe("$1,249.50");
		expect(result.notes.map((n) => n.kind)).toEqual([
			"currency_symbol_unresolved",
		]);
	});

	test("a symbol glued to letters is not the configured bare symbol", () => {
		expect(say("US$5.00")).toBe("US$5.00");
		expect(noteKinds("US$5.00")).toContain("currency_symbol_unresolved");
		expect(say("J$500")).toBe("J$500");
	});

	test("a configured name decides a Caribbean dollar", () => {
		expect(say("$1,249.50", { currencySymbols: { $: "TTD" } })).toBe(
			"one thousand two hundred forty-nine TT dollars and fifty cents",
		);
	});

	test("a money token is one segment, mapped to its whole source span", () => {
		const result = render("Pay $1,249.50 now");
		const money = result.segments.find((s) => s.kind === "money");
		expect(money).toBeDefined();
		expect(result.text.slice(money?.sourceStart, money?.sourceEnd)).toBe(
			"$1,249.50",
		);
	});
});
