import { describe, expect, test } from "vitest";
import { keypadPrompt } from "../../../src/domain/confirmation/read_back.js";
import { formatEmailForSpeech } from "../../../src/domain/contact/email.js";
import { formatAddressForSpeech } from "../../../src/domain/contact/name_address.js";
import { formatPhoneForSpeech } from "../../../src/domain/contact/phone.js";
import {
	formatBpsForSpeech,
	formatMoneyForSpeech,
} from "../../../src/domain/pricing/speech.js";
import {
	describeAvailability,
	formatSlotForSpeech,
} from "../../../src/domain/scheduling/speech.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { say } from "./support.js";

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
		formatMoneyForSpeech(50, "CAD"),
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

/** Sentences built by code around those forms (templates copied from the files named above). */
const SENTENCES: Array<[written: string, spoken: string]> = [
	[
		"For 3 Cedar post, the price is $12.50 each, which comes to $37.50.",
		"For three Cedar post, the price is twelve dollars and fifty cents each, which comes to thirty-seven dollars and fifty cents.",
	],
	[
		"There is also a delivery fee of $25.00.",
		"There is also a delivery fee of twenty-five dollars.",
	],
	[
		"Tax is $3.09, for a total of $65.59.",
		"Tax is three dollars and nine cents, for a total of sixty-five dollars and fifty-nine cents.",
	],
	[
		"Proposed agreement: 10 Cedar post at $11.00 each, for a total of $110.00.",
		"Proposed agreement: ten Cedar post at eleven dollars each, for a total of one hundred ten dollars.",
	],
	[
		"Deposit: $27.50 (25% of the total).",
		"Deposit: twenty-seven dollars and fifty cents (twenty-five percent of the total).",
	],
	[
		"This proposal is valid for 7 days.",
		"This proposal is valid for seven days.",
	],
	[
		"Your phone number is 8 7 6, 5 5 5, 0 1 4 2.",
		"Your phone number is eight seven six, five five five, zero one four two.",
	],
];

describe("every written form the server emits today", () => {
	test.each(FORMS)("%s", (_source, emitted, written, spoken) => {
		expect(emitted).toBe(written);
		expect(say(written)).toBe(spoken);
	});

	test.each(SENTENCES)("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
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
