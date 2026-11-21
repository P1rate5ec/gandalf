import { describe, expect, test } from "vitest";
import { keypadPrompt } from "../../../src/domain/confirmation/read_back.js";
import { formatEmailForSpeech } from "../../../src/domain/contact/email.js";
import { formatAddressForSpeech } from "../../../src/domain/contact/name_address.js";
import { formatPhoneForSpeech } from "../../../src/domain/contact/phone.js";
import { buildCallerDetailsReadBack } from "../../../src/domain/contact/read_back.js";
import { summarizeProposedAgreement } from "../../../src/domain/pricing/agreement.js";
import type { Decision } from "../../../src/domain/pricing/decision.js";
import type { Quote } from "../../../src/domain/pricing/quote.js";
import {
	describeQuoteForSpeech,
	formatBpsForSpeech,
	formatMoneyForSpeech,
} from "../../../src/domain/pricing/speech.js";
import {
	describeAvailability,
	formatSlotForSpeech,
} from "../../../src/domain/scheduling/speech.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { render, say } from "./support.js";

/**
 * Every written form the server puts into a spoken sentence today (collected 2026-11-21 from
 * src/domain/pricing/speech.ts, pricing/agreement.ts, scheduling/speech.ts, contact/phone.ts,
 * contact/email.ts, contact/name_address.ts, contact/read_back.ts, confirmation/read_back.ts
 * and receptionist/lines.ts). Column 1 is produced by the real helper, so a change of the
 * written form upstream fails here; column 2 pins that written form; column 3 is how it is said.
 */
const ZONE = "America/Jamaica"; // UTC-5, no daylight saving
const NOW = new Date("2026-11-16T12:00:00Z");
const slot = (iso: string) => ({
	starts_at: new Date(iso),
	ends_at: new Date(new Date(iso).getTime() + 3_600_000),
});
const slotLabel = (iso: string) => formatSlotForSpeech(slot(iso), ZONE, NOW);

const FORMS: Array<
	[source: string, emitted: string, written: string, spoken: string]
> = [
	[
		"money, dollars",
		formatMoneyForSpeech(124950, "USD"),
		"$1,249.50",
		"one thousand two hundred forty-nine dollars and fifty cents",
	],
	[
		"money, whole dollars always carry .00",
		formatMoneyForSpeech(1249500, "USD"),
		"$12,495.00",
		"twelve thousand four hundred ninety-five dollars",
	],
	[
		"money, cents only",
		formatMoneyForSpeech(50, "USD"),
		"$0.50",
		"fifty cents",
	],
	[
		"money, negative",
		formatMoneyForSpeech(-500, "USD"),
		"-$5.00",
		"minus five dollars",
	],
	["money, zero", formatMoneyForSpeech(0, "USD"), "$0.00", "zero dollars"],
	[
		"money, another currency",
		formatMoneyForSpeech(124950, "eur"),
		"1,249.50 EUR",
		"one thousand two hundred forty-nine euros and fifty cents",
	],
	[
		"money, another currency, negative",
		formatMoneyForSpeech(-124950, "TTD"),
		"-1,249.50 TTD",
		"minus one thousand two hundred forty-nine TT dollars and fifty cents",
	],
	["percentage, whole", formatBpsForSpeech(2500), "25%", "twenty-five percent"],
	[
		"percentage, fractional",
		formatBpsForSpeech(825),
		"8.25%",
		"eight point two five percent",
	],
	[
		"slot, this year",
		slotLabel("2026-11-17T15:30:00Z"),
		"Tuesday, November 17th at 10:30 AM",
		"Tuesday, November seventeenth at ten thirty in the morning",
	],
	[
		"slot, another year",
		slotLabel("2027-11-17T15:30:00Z"),
		"Wednesday, November 17th, 2027 at 10:30 AM",
		"Wednesday, November seventeenth, twenty twenty-seven at ten thirty in the morning",
	],
	[
		"slot, noon",
		slotLabel("2026-11-21T17:00:00Z"),
		"Saturday, November 21st at 12:00 PM",
		"Saturday, November twenty-first at twelve noon",
	],
	[
		"slot, after midnight",
		slotLabel("2026-11-22T05:05:00Z"),
		"Sunday, November 22nd at 12:05 AM",
		"Sunday, November twenty-second at twelve oh five at night",
	],
	[
		"slot, afternoon on the hour",
		slotLabel("2026-12-03T19:00:00Z"),
		"Thursday, December 3rd at 2:00 PM",
		"Thursday, December third at two in the afternoon",
	],
	[
		"phone, national",
		formatPhoneForSpeech("+18765550142"),
		"8 7 6, 5 5 5, 0 1 4 2",
		"eight seven six, five five five, zero one four two",
	],
	[
		"phone, international",
		formatPhoneForSpeech("+442079460958"),
		"plus 4 4 2, 0 7 9, 4 6 0, 9 5 8",
		"plus four four two, zero seven nine, four six zero, nine five eight",
	],
	[
		"email, spelled by the read-back helper",
		formatEmailForSpeech("jo.doe7@example.com"),
		"j o dot d o e 7 at example dot com",
		"j o dot d o e seven at example dot com",
	],
	[
		"address, long digit runs already spaced",
		formatAddressForSpeech("12345 Main St, Apt 4B"),
		"1 2 3 4 5 Main St, Apt 4B",
		"one two three four five Main Street, Apartment four B",
	],
	[
		"address, short house number",
		formatAddressForSpeech("12 Hope Rd"),
		"12 Hope Rd",
		"twelve Hope Road",
	],
	[
		"availability list",
		describeAvailability(
			[
				{ ...slot("2026-11-17T15:30:00Z"), local_label: "" },
				{ ...slot("2026-11-17T19:00:00Z"), local_label: "" },
			],
			ZONE,
			NOW,
		),
		"The next openings are Tuesday, November 17th at 10:30 AM and Tuesday, November 17th at 2:00 PM.",
		"The next openings are Tuesday, November seventeenth at ten thirty in the morning and Tuesday, November seventeenth at two in the afternoon.",
	],
	[
		"keypad prompt after a read-back",
		keypadPrompt("Okay."),
		"Okay. To go ahead, press 1. To change it, press 2.",
		"Okay. To go ahead, press one. To change it, press two.",
	],
	[
		"fallback read-back frame",
		LINES.fallback_read_back("8 7 6, 5 5 5, 0 1 4 2"),
		"I have 8 7 6, 5 5 5, 0 1 4 2. Is that right? Say yes or press 1, or say no or press 2.",
		"I have eight seven six, five five five, zero one four two. Is that right? Say yes or press one, or say no or press two.",
	],
	[
		"fallback caller-id question",
		LINES.fallback_ask_use_caller_id,
		"Is the number you're calling from the best one to reach you? Say yes or press 1. Otherwise, say or key in a better number, then press pound.",
		"Is the number you're calling from the best one to reach you? Say yes or press one. Otherwise, say or key in a better number, then press pound.",
	],
	[
		"fallback unclear confirm",
		LINES.fallback_unclear_confirm,
		"Sorry, please say yes or press 1, or say no or press 2.",
		"Sorry, please say yes or press one, or say no or press two.",
	],
];

/** Sentences built by the live helpers around those forms (ruling 6): a change upstream fails here. */
const QUOTE: Quote = {
	sku: "CP-1",
	quantity: 3,
	unit_price_cents: 1250,
	subtotal_cents: 3750,
	fees: [{ id: "delivery", label: "Delivery fee", amount_cents: 2500 }],
	tax: { status: "added", rate_bps: 500, amount_cents: 309 },
	total_cents: 6559,
	currency: "USD",
	availability: "in_stock",
	facts: [1250, 3750, 2500, 309, 6559],
};
const QUOTE_TTD: Quote = {
	...QUOTE,
	fees: [],
	tax: { status: "unknown" },
	total_cents: null,
	currency: "TTD",
	availability: "unknown",
};
const ACCEPT: Decision = {
	kind: "accept",
	policy_version: 2,
	currency: "USD",
	unit_price_cents: 1100,
	total_cents: 11000,
	concessions: [],
	required_terms: { deposit_bps: 2500, deposit_cents: 2750, validity_days: 7 },
	requires_owner_approval: true,
	reasons: [],
	speakable: { allowed_amounts_cents: [], allowed_percent_bps: [] },
};

const SENTENCES: Array<
	[source: string, emitted: string, written: string, spoken: string]
> = [
	[
		"quote, tax added, with a fee",
		describeQuoteForSpeech(QUOTE, "Cedar post"),
		"For 3 Cedar post, the price is $12.50 each, which comes to $37.50. There is also a delivery fee of $25.00. Tax is $3.09, for a total of $65.59. It is in stock.",
		"For three Cedar post, the price is twelve dollars and fifty cents each, which comes to thirty-seven dollars and fifty cents. There is also a delivery fee of twenty-five dollars. Tax is three dollars and nine cents, for a total of sixty-five dollars and fifty-nine cents. It is in stock.",
	],
	[
		"quote, another currency, tax unknown",
		describeQuoteForSpeech(QUOTE_TTD, "Cedar post"),
		"For 3 Cedar post, the price is 12.50 TTD each, which comes to 37.50 TTD. The total is the amounts above plus applicable taxes, which I can't calculate yet. I can't confirm current stock.",
		"For three Cedar post, the price is twelve TT dollars and fifty cents each, which comes to thirty-seven TT dollars and fifty cents. The total is the amounts above plus applicable taxes, which I can't calculate yet. I can't confirm current stock.",
	],
	[
		"proposed agreement",
		summarizeProposedAgreement(ACCEPT, { sku: "CP-1", name: "Cedar post" }, 10),
		"Proposed agreement: 10 Cedar post at $11.00 each, for a total of $110.00. Deposit: $27.50 (25% of the total). This proposal is valid for 7 days. This agreement is subject to owner approval.",
		"Proposed agreement: ten Cedar post at eleven dollars each, for a total of one hundred ten dollars. Deposit: twenty-seven dollars and fifty cents (twenty-five percent of the total). This proposal is valid for seven days. This agreement is subject to owner approval.",
	],
	[
		"no agreement",
		summarizeProposedAgreement(
			{ ...ACCEPT, kind: "reject" },
			{ sku: "CP-1", name: "Cedar post" },
			10,
		),
		"No agreement has been reached, so there is no price to confirm.",
		"No agreement has been reached, so there is no price to confirm.",
	],
	[
		"caller details read-back",
		buildCallerDetailsReadBack({
			name: "Jo Doe",
			phone: "+18765550142",
			address: "12 Hope Rd",
			preferred_method: "sms",
		}),
		"I have your name as Jo Doe. Your phone number is 8 7 6, 5 5 5, 0 1 4 2. Your address is 12 Hope Rd. You prefer to be contacted by text message.",
		"I have your name as Jo Doe. Your phone number is eight seven six, five five five, zero one four two. Your address is twelve Hope Road. You prefer to be contacted by text message.",
	],
];

describe("every written form the server emits today", () => {
	test.each(FORMS)("%s", (_source, emitted, written, spoken) => {
		expect(emitted).toBe(written);
		expect(say(written)).toBe(spoken);
	});

	test.each(SENTENCES)("%s", (_source, emitted, written, spoken) => {
		expect(emitted).toBe(written);
		expect(say(written)).toBe(spoken);
	});

	test("SPR-4: a CAD amount is written with a bare $; the layer cannot tell and says so", () => {
		// The pricing helper writes CAD as "$0.50", the same as USD. With "$" mapped to USD
		// the layer says the USD name and raises currency_assumed: the wiring precondition
		// (docs/reference/speech_rendering.md) is that every written amount names its currency.
		const written = formatMoneyForSpeech(50, "CAD");
		expect(written).toBe(formatMoneyForSpeech(50, "USD"));
		expect(render(written).notes.map((n) => n.kind)).toContain(
			"currency_assumed",
		);
	});

	test("every fixed line without a digit is spoken exactly as written", () => {
		const fixed = [
			...Object.values(LINES).filter((line) => typeof line === "string"),
			...LINES.silence_reprompts,
			LINES.thanks_named("Nick's Construction"),
		];
		expect(fixed.length).toBeGreaterThan(20);
		for (const line of fixed) {
			if (/\d/.test(line)) continue;
			expect(say(line)).toBe(line);
		}
	});
});
