import { z } from "zod";

/**
 * Options of the speech-rendering layer. Every business-specific fact (what a currency is
 * called, which currency a bare "$" means, how dates are ordered) comes from here; the
 * defaults assume none of them. `config/business` is expected to supply this object later.
 */

const CURRENCY_CODE = /^[A-Z]{3}$/;
const SPOKEN_NAME = /^\p{L}[\p{L} .'-]{0,39}$/u;
const spokenName = z.string().regex(SPOKEN_NAME);
const nounSchema = z.strictObject({
	/** Said for exactly one: "dollar", "TT dollar", "penny". */
	one: spokenName,
	/** Said for every other amount: "dollars", "TT dollars", "pence". */
	other: spokenName,
});

const currencySchema = z.strictObject({
	/** The spoken name of the main unit. */
	major: nounSchema,
	/** The spoken name of the minor unit. Without it, a fractional amount is said with "point". */
	minor: nounSchema.optional(),
	/** How many decimal places the minor unit has (2 for cents, 0 for a currency with none). */
	minorDigits: z.int().min(0).max(3).default(2),
});

export const DEFAULT_PHONE_GROUPING: Record<string, number[]> = {
	"7": [3, 4],
	"10": [3, 3, 4],
	"11": [1, 3, 3, 4],
};

const groupingSchema = z
	.record(
		z.string().regex(/^(?:[4-9]|1[0-2])$/),
		z.array(z.int().min(1).max(6)).min(1).max(8),
	)
	.refine(
		(grouping) =>
			Object.entries(grouping).every(
				([length, sizes]) =>
					sizes.reduce((sum, size) => sum + size, 0) === Number(length),
			),
		{ message: "each grouping must add up to its number of digits" },
	);

/** A pause written inline: spaces and punctuation only, so it can never be read as a word. */
const pauseToken = z.string().regex(/^[ ,.;:…-]{1,6}$/);

export const speechOptionsSchema = z.strictObject({
	/** The language of the spoken words. Only English tables exist. */
	locale: z.literal("en").default("en"),
	/**
	 * Spoken names per ISO 4217 code. A code without an entry is spelled letter by letter
	 * and a note is raised: a name is never invented.
	 */
	currencies: z
		.record(z.string().regex(CURRENCY_CODE), currencySchema)
		.default({}),
	/**
	 * Which currency a written symbol means, e.g. { "$": "TTD", "TT$": "TTD" }. A symbol that
	 * is not listed is never guessed: the amount is left as written and a note is raised.
	 */
	currencySymbols: z
		.record(
			z.string().regex(/^[^\s\d.,()\-−]{1,4}$/u),
			z.string().regex(CURRENCY_CODE),
		)
		.default({}),
	/** British "one hundred and five" when true; the plain "one hundred five" when false. */
	hundredsAnd: z.boolean().default(false),
	/** "12h": "two thirty in the afternoon". "24h": "fourteen thirty". */
	clockStyle: z.enum(["12h", "24h"]).default("12h"),
	/**
	 * How the half of the day is said in 12-hour speech: "day_part" ("in the morning") or
	 * "letters" ("A M").
	 */
	meridiemStyle: z.enum(["day_part", "letters"]).default("day_part"),
	/**
	 * How a numeric date such as "11/21" is ordered. While "unspecified" such a date is left
	 * as written and noted. Also decides the spoken order of an ISO date.
	 */
	dateOrder: z
		.enum(["unspecified", "month_day", "day_month"])
		.default("unspecified"),
	/**
	 * Group sizes for a national phone number, by its number of digits. Entries replace the
	 * default for that length only. Other lengths keep the groups as written.
	 */
	phoneGrouping: groupingSchema.default({}),
	/** Country calling codes that are not said aloud (e.g. ["1"] for a local audience). */
	omitCountryCodes: z
		.array(z.string().regex(/^\d{1,3}$/))
		.max(20)
		.default([]),
	/** The word for 0 in a digit string: "zero" (clearer on a phone line) or "oh". */
	zeroWord: z.enum(["zero", "oh"]).default("zero"),
	/** "double five" and "triple five" in digit strings. Off ("plain") by default. */
	repeatedDigits: z.enum(["plain", "double_triple"]).default("plain"),
	/** Spell the part of an email address before the "@" letter by letter. */
	spellEmailLocalPart: z.boolean().default(false),
	/** The neutral inline text written for each abstract pause in `spoken`. */
	pauseTokens: z
		.strictObject({
			short: pauseToken.default(", "),
			long: pauseToken.default(", "),
		})
		.default({ short: ", ", long: ", " }),
});

export type SpeechOptionsInput = z.input<typeof speechOptionsSchema>;
export type SpeechOptions = Readonly<z.output<typeof speechOptionsSchema>>;
export type CurrencySpeech = SpeechOptions["currencies"][string];

function deepFreeze<T>(value: T): T {
	if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
		for (const inner of Object.values(value)) deepFreeze(inner);
		Object.freeze(value);
	}
	return value;
}

/**
 * Checks an options object and fills the defaults. Throws a ZodError on a bad one: call it
 * once when configuration is loaded, not per sentence. `renderForSpeech` itself never throws.
 */
export function resolveSpeechOptions(
	input: SpeechOptionsInput = {},
): SpeechOptions {
	const parsed = speechOptionsSchema.parse(input);
	return deepFreeze({
		...parsed,
		phoneGrouping: { ...DEFAULT_PHONE_GROUPING, ...parsed.phoneGrouping },
	});
}

export const DEFAULT_SPEECH_OPTIONS: SpeechOptions = resolveSpeechOptions();

/**
 * Example names, NOT defaults: a starting point for configuration and the tests. Which name
 * a business uses ("dollars" or "TT dollars") is its own choice.
 */
export const EXAMPLE_CURRENCIES: SpeechOptionsInput["currencies"] = {
	USD: {
		major: { one: "dollar", other: "dollars" },
		minor: { one: "cent", other: "cents" },
	},
	CAD: {
		major: { one: "Canadian dollar", other: "Canadian dollars" },
		minor: { one: "cent", other: "cents" },
	},
	EUR: {
		major: { one: "euro", other: "euros" },
		minor: { one: "cent", other: "cents" },
	},
	GBP: {
		major: { one: "pound", other: "pounds" },
		minor: { one: "penny", other: "pence" },
	},
	TTD: {
		major: { one: "TT dollar", other: "TT dollars" },
		minor: { one: "cent", other: "cents" },
	},
	JMD: {
		major: { one: "Jamaican dollar", other: "Jamaican dollars" },
		minor: { one: "cent", other: "cents" },
	},
	JPY: { major: { one: "yen", other: "yen" }, minorDigits: 0 },
};
