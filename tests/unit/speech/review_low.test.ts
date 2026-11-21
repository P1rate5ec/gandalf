import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
	DEFAULT_PHONE_GROUPING,
	EXAMPLE_CURRENCIES,
	renderForSpeech,
	resolveSpeechOptions,
	type SpeechOptions,
	speechOptionsSchema,
} from "../../../src/domain/speech/index.js";
import { CONFIGURED, noteKinds, say } from "./support.js";

/** The review's Low findings SPR-16 to SPR-28, and the options of ruling 4. */

describe("SPR-16: plurals of a lumber size", () => {
	test.each([
		["2x4s", "two by fours"],
		["2x6s", "two by sixes"],
		["2x10s", "two by tens"],
		["2x12s", "two by twelves"],
		["4x20s", "four by twenties"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});
});

describe("SPR-17: codes stay digit by digit (never wrong)", () => {
	test("R-30 is spelled, not guessed as 'R thirty'", () => {
		expect(say("R-30 insulation")).toBe("R, three zero insulation");
	});
});

describe("SPR-18: an hour range with one meridiem", () => {
	test.each([["5–9 PM"], ["5-9 PM"], ["9:00–5:00 PM"], ["from 8-10 a.m."]])(
		"%s is left as written with a note",
		(written) => {
			expect(say(written)).toBe(written);
			expect(noteKinds(written)).toContain("left_alone");
		},
	);

	test("each end with its own meridiem is still a range of times", () => {
		expect(say("9 AM-5 PM")).toBe("nine in the morning to five in the evening");
	});
});

describe("SPR-19: a mixed-case meridiem", () => {
	test.each([
		["10:30 Am", "ten thirty in the morning"],
		["10 Pm", "ten at night"],
		["4:15 pM", "four fifteen in the afternoon"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});
});

describe("SPR-20: one style for a list of 24-hour slots", () => {
	test("a leading-zero time marks the whole text as 24-hour writing", () => {
		expect(say("Slots at 09:30, 10:30 or 14:00")).toBe(
			"Slots at nine thirty in the morning, ten thirty in the morning or two in the afternoon",
		);
	});
});

describe("SPR-23: a currency symbol must hold a currency sign", () => {
	test.each([
		[{ R: "ZAR" }],
		[{ a: "ZAR" }],
		[{ "%": "USD" }],
		[{ "#": "USD" }],
		[{ "@": "USD" }],
		[{ "+": "USD" }],
		[{ "/": "USD" }],
	])("refuses %o", (currencySymbols) => {
		expect(speechOptionsSchema.safeParse({ currencySymbols }).success).toBe(
			false,
		);
	});

	test("accepts lettered symbols with a sign", () => {
		expect(
			speechOptionsSchema.safeParse({
				currencySymbols: { TT$: "TTD", R$: "BRL", "₹": "INR" },
			}).success,
		).toBe(true);
	});
});

describe("SPR-24: options that did not come from resolveSpeechOptions", () => {
	test("a plain object is checked, not trusted", () => {
		const raw = {} as SpeechOptions;
		expect(renderForSpeech("3 posts", raw).spoken).toBe("three posts");
		expect(() =>
			renderForSpeech("3 posts", { locale: "fr" } as unknown as SpeechOptions),
		).toThrow();
	});

	test("the type refuses a complete object that was not resolved", () => {
		const parsed = speechOptionsSchema.parse({});
		// @ts-expect-error: a SpeechOptions comes only from resolveSpeechOptions.
		const options: SpeechOptions = parsed;
		expect(renderForSpeech("3 posts", options).spoken).toBe("three posts");
	});
});

describe("SPR-25: exported defaults are frozen", () => {
	test("the default grouping and the example currencies cannot be changed", () => {
		expect(Object.isFrozen(DEFAULT_PHONE_GROUPING)).toBe(true);
		expect(Object.isFrozen(DEFAULT_PHONE_GROUPING["10"])).toBe(true);
		expect(Object.isFrozen(EXAMPLE_CURRENCIES)).toBe(true);
		expect(Object.isFrozen(EXAMPLE_CURRENCIES?.USD?.major)).toBe(true);
		expect(() => {
			(DEFAULT_PHONE_GROUPING as Record<string, number[]>)["10"] = [5, 5];
		}).toThrow();
		expect(resolveSpeechOptions().phoneGrouping["10"]).toEqual([3, 3, 4]);
	});
});

describe("SPR-26: table lookups ignore inherited names", () => {
	test("a polluted Object.prototype is not a configured currency", () => {
		const options = resolveSpeechOptions(CONFIGURED);
		const spoken = (text: string) => renderForSpeech(text, options).spoken;
		const proto = Object.prototype as Record<string, unknown>;
		proto.XYZ = { major: { one: "zed", other: "zeds" }, minorDigits: 2 };
		proto.Zz = "Zzz";
		try {
			expect(spoken("5.00 XYZ")).toBe("five point zero zero XYZ");
			expect(spoken("XYZ 5.00")).toBe("XYZ five point zero zero");
			expect(spoken("Main Zz")).toBe("Main Zz");
		} finally {
			delete proto.XYZ;
			delete proto.Zz;
		}
	});
});

describe("SPR-27: the note's path is current", () => {
	test("index.ts and the document name the document where it is", () => {
		const index = readFileSync("src/domain/speech/index.ts", "utf8");
		const doc = readFileSync("docs/reference/speech_rendering.md", "utf8");
		expect(index).not.toContain("tests/unit/speech/README.md");
		expect(index).toContain("docs/reference/speech_rendering.md");
		expect(doc).not.toContain("next to the tests");
	});
});

describe("SPR-28: the small misreadings", () => {
	test.each([
		["-5 nails", "-five nails"],
		["Order:\n-5 nails\n-3 posts", "Order:\n-five nails\n-three posts"],
		["-5", "minus five"],
		["It is -5 outside", "It is minus five outside"],
		["100 %", "one hundred percent"],
		["12 ft. 6 in.", "twelve feet six inches."],
		["12 ft 6 in", "twelve feet six inches"],
		["#1234567", "number one two three four five six seven"],
		["0171 555 0199", "zero one seven one, five five five, zero one nine nine"],
		[
			"+44 20 7946 0958",
			"plus four four, two zero, seven nine four six, zero nine five eight",
		],
		[
			"At 10:30 a.m. Tuesday works",
			"At ten thirty in the morning Tuesday works",
		],
		[
			"Call at 10 a.m. Bring the plans.",
			"Call at ten in the morning. Bring the plans.",
		],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test("a lone 'in' is still a word", () => {
		expect(say("Come in 5 minutes")).toBe("Come in five minutes");
		expect(say("6 in a row")).toBe("six in a row");
	});
});

describe("ruling 4: day parts are configurable", () => {
	test.each([
		[{ eveningFrom: 13 }, "2:00 PM", "two in the evening"],
		[{ nightFrom: 19 }, "7:30 PM", "seven thirty at night"],
		[{ morningFrom: 0 }, "12:05 AM", "twelve oh five in the morning"],
		[{}, "5:00 PM", "five in the evening"],
	])("%o: %s", (dayParts, written, spoken) => {
		expect(say(written, { dayParts })).toBe(spoken);
	});

	test("boundaries out of order are refused", () => {
		expect(
			speechOptionsSchema.safeParse({
				dayParts: { eveningFrom: 20, nightFrom: 18 },
			}).success,
		).toBe(false);
		expect(
			speechOptionsSchema.safeParse({ dayParts: { eveningFrom: 11 } }).success,
		).toBe(false);
	});
});

describe("ruling 4: a year standing alone", () => {
	test.each([
		["since 1999", "since nineteen ninety-nine"],
		["in 2026", "in twenty twenty-six"],
		["Built in 1985.", "Built in nineteen eighty-five."],
		["from 1950", "from nineteen fifty"],
		["of 2000 posts", "of two thousand posts"],
		["of 1999 posts", "of one thousand nine hundred ninety-nine posts"],
		["in 2150", "in two thousand one hundred fifty"],
		["2026", "two thousand twenty-six"],
	])("by default, only on evidence: %s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test.each([
		["2026", "twenty twenty-six"],
		[
			"We laid 1999 blocks",
			"We laid one thousand nine hundred ninety-nine blocks",
		],
		["since 1999", "since nineteen ninety-nine"],
	])("bareYears 'year': %s", (written, spoken) => {
		expect(say(written, { bareYears: "year" })).toBe(spoken);
	});
});
