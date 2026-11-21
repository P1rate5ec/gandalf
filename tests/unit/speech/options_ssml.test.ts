import { describe, expect, test } from "vitest";
import {
	DEFAULT_SPEECH_OPTIONS,
	renderForSpeech,
	resolveSpeechOptions,
	speechOptionsSchema,
	toSsml,
} from "../../../src/domain/speech/index.js";
import { render } from "./support.js";

describe("options", () => {
	test("safe defaults: nothing about a currency or a date order is assumed", () => {
		expect(DEFAULT_SPEECH_OPTIONS).toEqual({
			locale: "en",
			currencies: {},
			currencySymbols: {},
			hundredsAnd: false,
			clockStyle: "12h",
			meridiemStyle: "day_part",
			dateOrder: "unspecified",
			phoneGrouping: { "7": [3, 4], "10": [3, 3, 4], "11": [1, 3, 3, 4] },
			omitCountryCodes: [],
			zeroWord: "zero",
			repeatedDigits: "plain",
			spellEmailLocalPart: false,
			pauseTokens: { short: ", ", long: ", " },
			dayParts: { morningFrom: 1, eveningFrom: 17, nightFrom: 21 },
			bareYears: "cardinal",
		});
		expect(resolveSpeechOptions()).toEqual(DEFAULT_SPEECH_OPTIONS);
		expect(resolveSpeechOptions({})).toEqual(DEFAULT_SPEECH_OPTIONS);
	});

	test("the options argument is optional", () => {
		expect(renderForSpeech("3 posts").spoken).toBe("three posts");
	});

	test.each([
		["an unknown key", { voice: "x" }],
		["another locale", { locale: "fr" }],
		[
			"a lower-case currency code",
			{ currencies: { usd: { major: { one: "dollar", other: "dollars" } } } },
		],
		["a symbol holding a digit", { currencySymbols: { "1$": "USD" } }],
		[
			"a symbol for a code that is not a code",
			{ currencySymbols: { $: "dollars" } },
		],
		[
			"a currency name with a digit",
			{ currencies: { USD: { major: { one: "dollar1", other: "dollars" } } } },
		],
		["a grouping that does not add up", { phoneGrouping: { "10": [3, 3, 3] } }],
		["a pause token holding words", { pauseTokens: { short: " pause " } }],
		["a clock style", { clockStyle: "13h" }],
		["a date order", { dateOrder: "guess" }],
	])("refuses %s", (_name, input) => {
		expect(speechOptionsSchema.safeParse(input).success).toBe(false);
	});

	test("a partial grouping keeps the other defaults", () => {
		const options = resolveSpeechOptions({ phoneGrouping: { "10": [5, 5] } });
		expect(options.phoneGrouping).toEqual({
			"7": [3, 4],
			"10": [5, 5],
			"11": [1, 3, 3, 4],
		});
	});

	test("resolved options are frozen: a render cannot change them", () => {
		expect(Object.isFrozen(DEFAULT_SPEECH_OPTIONS)).toBe(true);
		expect(Object.isFrozen(DEFAULT_SPEECH_OPTIONS.phoneGrouping)).toBe(true);
	});
});

describe("the example serialiser to SSML", () => {
	test("pauses become break marks and text is escaped", () => {
		const result = render('Call 876-555-0142 & say "A<B".');
		expect(toSsml(result)).toBe(
			'<speak>Call eight seven six<break strength="medium"/>five five five<break strength="medium"/>zero one four two and say &quot;A&lt;B&quot;.</speak>',
		);
	});

	test("a long pause is a strong break", () => {
		const result = render("+1 876 555 0142");
		expect(toSsml(result)).toBe(
			'<speak>plus one<break strength="strong"/>eight seven six<break strength="medium"/>five five five<break strength="medium"/>zero one four two</speak>',
		);
	});

	test("the core result holds no vendor mark", () => {
		const result = render("Call +1 876 555 0142 ext. 9 at 10:30 AM for $5.00.");
		expect(result.spoken).not.toMatch(/[<>]/);
	});
});
