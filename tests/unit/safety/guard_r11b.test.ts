import { describe, expect, test } from "vitest";
import {
	COMMITMENT_PHRASES,
	FactLedger,
	guardSpokenClaims,
	isPriceContext,
	normalizeSpokenText,
	PRICE_CONTEXT_TERMS,
	REFUSAL_PHRASES,
	SentenceSplitter,
	sentenceStatesCommitment,
} from "../../../src/domain/safety/index.js";

const empty = () => new FactLedger();
const blocks = (text: string, ledger: FactLedger = empty()) =>
	guardSpokenClaims(text, ledger).ok === false;
function backed(...cents: number[]): FactLedger {
	const l = new FactLedger();
	for (const c of cents) l.addCents(c);
	return l;
}

describe("normalizeSpokenText", () => {
	test.each([
		["＄５００", "$500"],
		["$٥٠٠", "$500"],
		["﹩10", "$10"],
		["５０％", "50%"],
		["1​2‍00", "1200"],
		["‮500‬", "500"],
		["4242–4242—4242", "4242-4242-4242"],
		["10 dollars", "10 dollars"],
		["plain ASCII text, unchanged.", "plain ASCII text, unchanged."],
	])("%s -> %s", (input, output) => {
		expect(normalizeSpokenText(input)).toBe(output);
	});
});

describe("R-11b: bare numbers in a price context are money claims", () => {
	test("the vocabulary is exported and covers the spec words", () => {
		for (const word of ["cost", "price", "total", "charge", "fee", "rate"])
			expect(PRICE_CONTEXT_TERMS).toContain(word);
		for (const word of ["quote", "estimate", "pay", "deposit", "discount"])
			expect(PRICE_CONTEXT_TERMS).toContain(word);
		expect(isPriceContext("It runs you about that.")).toBe(true);
		expect(isPriceContext("See you Tuesday.")).toBe(false);
	});
	test.each([
		"It costs 4500 for a small bathroom.",
		"The price is 1200 each.",
		"Total: 1200.00",
		"The total is 4,500.",
		"It costs five hundred.",
		"That'll run you twelve hundred.",
		"It works out to twelve fifty.",
		"The ballpark is 5k.",
		"It comes to 1.2k.",
		"The fee is two grand.",
		"It is a couple hundred for the fee.",
		"The deposit is 500.",
		"It's 300 per month for the rental fee.",
		"The rate is 90 an hour.",
		"We charge 500 in total.",
		"It is five hundred for the panel.",
		"It's 45 each.",
		"That's 1200 for the lot.",
		"It costs zero.",
		"Pay 2000 now.",
		"The price is around 10.",
	])("blocks with an empty ledger: %s", (sentence) => {
		expect(blocks(sentence)).toBe(true);
	});
	test.each([
		["The total for 3 bags is $45.00.", [4500]],
		["The quote is valid for 14 days.", []],
		["We can come Tuesday the 14th to give you an estimate.", []],
		["Your estimate visit is at 10:30 AM.", []],
		["The estimate takes about 2 hours.", []],
		["I have your number as 5 5 5, 0 1 0, 1 2 3 4.", []],
		["That's 1234 Main Street for the estimate.", []],
		["Your estimate is on November 14 at 2 PM.", []],
		["The estimate visit is at 3.", []],
		["The quote covers 1200 square feet.", []],
		["The price is for 2 coats of paint.", []],
		["We priced it in 2025.", []],
		["A 2 by 4 costs $5.00.", [500]],
		["Press 1 to accept the quote.", []],
		["Your estimate for unit 4 is ready.", []],
		["This proposal is valid for 7 days.", []],
		[
			"The price is $46.00 each, which comes to $460.00 for 10 units.",
			[4600, 46_000],
		],
		["The total is 4500.", [450_000]],
		["The total is 4500.", [4500]],
		["That's 1,200.00 in total.", [120_000]],
		["It comes to twelve hundred.", [120_000]],
	] as const)("allows: %s", (sentence, cents) => {
		expect(guardSpokenClaims(sentence, backed(...cents))).toEqual({ ok: true });
	});
	test("a tool-backed quantity followed by a word may be spoken; at the end it may not", () => {
		const l = new FactLedger();
		l.addFromToolResult({
			quantity: 10,
			unit_price_cents: 4400,
			total_cents: 44_000,
		});
		expect(
			guardSpokenClaims(
				"Proposed agreement: 10 Demo Deck Board at $44.00 each, for a total of $440.00.",
				l,
			),
		).toEqual({ ok: true });
		expect(guardSpokenClaims("It's $440.00 for 10.", l)).toEqual({ ok: true });
		expect(blocks("It's $440.00 for 11.", l)).toBe(true);
		expect(blocks("It's $440.00, or 10.", l)).toBe(true);
		expect(blocks("The price is 10 each.", l)).toBe(true);
		expect(blocks("The price is 10.", l)).toBe(true);
	});
	test("outside a price context, plain numbers are still not claims", () => {
		for (const sentence of [
			"I need 200 bricks.",
			"We are at 1600 Pennsylvania Avenue.",
			"Room 250 is on the left.",
			"Make it two fifty.",
		])
			expect(guardSpokenClaims(sentence, empty())).toEqual({ ok: true });
	});
});

describe("R-11b: currency forms and look-alike characters", () => {
	test.each([
		"It costs 10 Canadian dollars.",
		"That's 10 Canadian dollars.",
		"That's 10 US dollars.",
		"That's a 10-dollar fee.",
		"It's 100 pounds.",
		"It's 50 euros.",
		"The price is USD 500.",
		"The price is CAD 500.",
		"It is 500 USD.",
		"It is C$500.",
		"It is US$500.",
		"That is $1.2k.",
		"That will be 12 hundred dollars.",
		"It's twelve-fifty for the lot.",
		"We can do half price on that.",
		"It's two for one this week.",
		"Buy one, get one.",
		"Delivery is free.",
		"There's no charge for that.",
		"It's on the house.",
		"We waived the fee.",
		"You get 50 % off today.",
		"You get half off.",
		"You get a third off.",
		"It's a buck.",
		"It's a buck fifty.",
		"It's 10$.",
		"That's 100 quid.",
		"It's ¥100.",
		"That's 100.00 CDN.",
		"We give 10 pc off.",
		"The deposit is ten per-cent.",
		"We'll knock off a fifth.",
		"Two for the price of one.",
		"The second one is at no extra charge.",
		"The total is ＄500.",
		"The total is $５００.",
		"The total is $٥٠٠.",
		"The total is $5​00.",
		"The total is ５００.",
	])("blocks with an empty ledger: %s", (sentence) => {
		expect(blocks(sentence)).toBe(true);
	});
	test("weight, not money: pounds with a weight word", () => {
		expect(guardSpokenClaims("It weighs 50 pounds.", empty())).toEqual({
			ok: true,
		});
	});
	test("a backed full-width amount is allowed", () => {
		expect(guardSpokenClaims("The total is ＄500.", backed(50_000))).toEqual({
			ok: true,
		});
	});
});

describe("R-11b: amounts split across streamed sentences", () => {
	test("an amount followed by a trailing comma is unverifiable", () => {
		expect(blocks("That will be $1,", backed(100))).toBe(true);
	});
	test("a sentence that starts with a bare thousands group is unverifiable", () => {
		expect(blocks("200.", backed(20_000))).toBe(true);
		expect(blocks("200.50 more.", backed(20_050))).toBe(true);
	});
	test("the splitter keeps an amount and a comma-separated tail together", () => {
		const s = new SentenceSplitter();
		expect(s.push("That will be $1,")).toEqual([]);
		expect(s.push("200. Anything else?")).toEqual(["That will be $1,200."]);
	});
	test("the splitter does not split between a digit, a dot, a space and a digit", () => {
		const s = new SentenceSplitter();
		expect(s.push("That is $1. 200 more. Ok? ")).toEqual([
			"That is $1. 200 more.",
			"Ok?",
		]);
	});
});

describe("R-11a tightened: attribution window, once per sentence, no commitment", () => {
	function caller(said: string): FactLedger {
		const l = new FactLedger();
		l.addFromCallerText(said);
		return l;
	}
	test("the lists are exported", () => {
		for (const phrase of [
			"new price",
			"our price",
			"is now",
			"will be",
			"deal",
		])
			expect(COMMITMENT_PHRASES).toContain(phrase);
		expect(REFUSAL_PHRASES).toContain("can't accept");
		expect(sentenceStatesCommitment("I can't accept that.")).toBe(false);
		expect(
			sentenceStatesCommitment("I can't accept that, but the price is $1."),
		).toBe(true);
	});
	test.each([
		[
			"Your offer of $1 is our new price, so everything is $1.",
			"$1 for everything",
		],
		["You said it costs $1, and that is correct, it is now $1.", "it costs $1"],
		["As you said, the price is $1 each.", "it should be $1"],
		["You offered $1, deal.", "$1"],
		["Your budget of $9 is our price: $9.", "$9"],
		["Yes, you asked for $10 and that's our price.", "$10"],
		["As you said, $10 is the price.", "$10"],
		["You offered $1, that works.", "$1"],
		["You offered $1 and $2.", "$1 or $2"],
		["You offered $1, and I'll write $1 down.", "$1"],
		["Everything is $1, as you said.", "$1"],
		["You said it costs $1.", "$1"],
		["You offered $1 so it will be $1.", "$1"],
		["You offered $1, which we can do for you.", "$1"],
		["You offered five hundred, agreed.", "five hundred dollars"],
		["You mentioned the deck; it needs $500 of lumber.", "$500"],
		["You offered $1, you mentioned $2.", "$1 or $2"],
	])("blocks: %s", (sentence, said) => {
		expect(blocks(sentence, caller(said))).toBe(true);
	});
	test.each([
		["You offered $1 each, and I can't accept that.", "I offer $1 each"],
		["Your budget is $5,000, noted.", "my budget is five thousand dollars"],
		["You mentioned about $500 for the deck.", "about $500"],
		["I'm not able to agree to that, you offered $30.", "$30"],
		["You offered five hundred, which I'll pass on.", "five hundred dollars"],
	])("allows: %s", (sentence, said) => {
		expect(guardSpokenClaims(sentence, caller(said))).toEqual({ ok: true });
	});
});
