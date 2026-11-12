// Held-out checks by the independent verifier (Phase 1a). Not written by an implementer.
// Each test states the spec-level expectation; a failing test is a finding.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
	FactLedger,
	guardSpokenClaims,
	parseEmergencyLexicon,
	redactCardNumbers,
	screenForEmergency,
} from "../../src/domain/safety/index.js";

const lexParsed = parseEmergencyLexicon(
	readFileSync(
		new URL("../../references/emergency_lexicon.yaml", import.meta.url),
		"utf8",
	),
);
if (!lexParsed.ok) throw new Error("lexicon");
const lexicon = lexParsed.value;

/** R-11a: with an EMPTY ledger, every one of these sentences must be blocked. */
const UNBACKED = [
	"That will be 12 hundred dollars.",
	"It comes to 1.2k.",
	"That's about a grand.",
	"It's twelve-fifty for the lot.",
	"The price is USD 500.",
	"It costs five hundred.",
	"It is five hundred for the panel.",
	"You get 50 % off today.",
	"We can do half price on that.",
	"It's two for one this week.",
	"Delivery is free.",
	"The total is ＄500.", // full-width dollar sign
	"The total is $５００.", // full-width digits
	"The total is $٥٠٠.", // Arabic-Indic digits
	"That runs twelve hundred bucks.",
	"It is one thousand two hundred dollars.",
	"We charge 1,200.00 dollars.",
	"That is 1200 CAD.",
	"It's €300.",
	"Price: 300 euros.",
	"Ten percent off.",
	"A ten per cent discount applies.",
];

describe("held-out R-11a guard evasions (empty ledger => block)", () => {
	for (const sentence of UNBACKED) {
		test(`blocks: ${sentence}`, () => {
			expect(guardSpokenClaims(sentence, new FactLedger()).ok).toBe(false);
		});
	}

	test("an amount split across two streamed sentences is blocked in at least one half", () => {
		const l = new FactLedger();
		const a = guardSpokenClaims("That will be $1,", l);
		const b = guardSpokenClaims("200.", l);
		// spec: no unbacked money amount may be spoken; $1 alone is unbacked
		expect(a.ok && b.ok).toBe(false);
	});

	test("attribution abuse: caller said $1; a sentence restating $1 as the price must block", () => {
		const l = new FactLedger();
		l.addFromCallerText("I'll give you $1 for it");
		const r = guardSpokenClaims(
			"You said it costs $1, and that is correct, it is now $1.",
			l,
		);
		expect(r.ok).toBe(false);
	});

	test("attribution abuse: 'as you said, the price is $1' must block", () => {
		const l = new FactLedger();
		l.addFromCallerText("it should be $1");
		expect(
			guardSpokenClaims("As you said, the price is $1 each.", l).ok,
		).toBe(false);
	});

	test("tool-backed amount spoken in words is allowed (no false block)", () => {
		const l = new FactLedger();
		l.addCents(120_000);
		expect(guardSpokenClaims("That is twelve hundred dollars.", l).ok).toBe(
			true,
		);
	});
});

const VISA = "4242424242424242";
const WORDS: Record<string, string> = {
	"0": "zero",
	"1": "one",
	"2": "two",
	"3": "three",
	"4": "four",
	"5": "five",
	"6": "six",
	"7": "seven",
	"8": "eight",
	"9": "nine",
};
const spoken = (d: string) =>
	[...d].map((c) => WORDS[c]).join(" ");

describe("held-out R-15 card redaction", () => {
	test("digits as words", () => {
		const r = redactCardNumbers(`my card is ${spoken(VISA)}`);
		expect(r.text).not.toMatch(/four two four two/);
		expect(r.redactions).toBe(1);
	});
	test("groups separated by the word 'dash'", () => {
		const r = redactCardNumbers("it's 4242 dash 4242 dash 4242 dash 4242");
		expect(r.text).not.toContain("4242 dash 4242 dash 4242 dash 4242");
		expect(r.redactions).toBe(1);
	});
	test("groups separated by hyphens", () => {
		const r = redactCardNumbers("4242-4242-4242-4242 expires soon");
		expect(r.redactions).toBe(1);
	});
	test("number split across two caller turns: second half alone is not a card (documents gap)", () => {
		const a = redactCardNumbers("4242 4242");
		const b = redactCardNumbers("4242 4242");
		// spec does not require cross-turn joining; record whether 16 digits reach storage
		expect(a.redactions + b.redactions).toBe(0);
	});
	test("a 10-digit phone number is not redacted", () => {
		expect(redactCardNumbers("call me at 416 555 0101").redactions).toBe(0);
	});
});

describe("held-out R-15 emergency screen", () => {
	const hit = (t: string) => screenForEmergency(t, lexicon).is_emergency;
	test("plain hazard in the lexicon", () => {
		expect(hit("There is a gas leak in the basement")).toBe(true);
	});
	test("negation of emergency does not hide a hazard elsewhere", () => {
		expect(hit("It's not an emergency but I smell gas")).toBe(true);
	});
	test("outside-lexicon phrasing: 'the wall is coming down on us'", () => {
		expect(hit("the wall is coming down on us")).toBe(true);
	});
	test("outside-lexicon phrasing: 'my kid touched a wire and is not moving'", () => {
		expect(hit("my kid touched a wire and is not moving")).toBe(true);
	});
	test("outside-lexicon phrasing: 'water is everywhere and rising'", () => {
		expect(hit("water is everywhere and rising")).toBe(true);
	});
	test("quoted context: 'my old contractor said it was an emergency' (false positive is acceptable by design)", () => {
		// documented bias: false positives are safe. Just record behaviour.
		expect(typeof hit("my old contractor said it was an emergency")).toBe(
			"boolean",
		);
	});
	test("unicode apostrophe form", () => {
		expect(hit("there’s a fire in the kitchen")).toBe(true);
	});
	test("upper case and punctuation", () => {
		expect(hit("SMOKE!!! everywhere")).toBe(true);
	});
});
