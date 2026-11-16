import { describe, expect, it } from "vitest";
import {
	EMAIL_MASK,
	MIN_MASKED_DIGITS,
	maskContactData,
	maskEmailField,
	maskPhoneField,
	NUMBER_MASK,
} from "../../../src/domain/safety/mask_contact_data.js";
import { normalizeSpokenText } from "../../../src/domain/safety/normalize_text.js";

/**
 * Masking of phone numbers and emails in what an owner agent reads (owner tool server
 * specification, section 7, OW-27 unit part). The text is put through
 * normalizeSpokenText first and the returned text is that normalised text with masks
 * applied (as redactCardNumbers does). Masked: email-shaped strings, and any run of
 * seven or more digits counted with separators and digit words removed: digits or digit
 * words ("oh", "double five") joined by spaces, punctuation (- . , / ( ) and a leading
 * +), separator words ("dash", "dot", ...) or filler words ("um", "uh", "er").
 * NOT reliably masked, and pinned here so the limitation is visible: spoken emails
 * ("pat at example dot com") and digits split by ordinary words.
 *
 * Every number and address here is fictional (the 555 range, example domains, the
 * Ofcom drama range).
 */

function masks(input: string): string {
	return maskContactData(input).text;
}

describe("constants", () => {
	it("masks from seven digits, with fixed marks", () => {
		expect(MIN_MASKED_DIGITS).toBe(7);
		expect(NUMBER_MASK).toBe("[number masked]");
		expect(EMAIL_MASK).toBe("[email masked]");
	});
});

describe("phone numbers written with digits", () => {
	const CASES: readonly (readonly [string, string])[] = [
		["call me on 555-0100 please", "call me on [number masked] please"],
		["(555) 555-0123", "[number masked]"],
		["call (555) 555-0123 now", "call [number masked] now"],
		["+1 555 555 0123", "[number masked]"],
		["it's +1-555-555-0123.", "it's [number masked]."],
		["555.555.0123", "[number masked]"],
		["5555550123", "[number masked]"],
		["+44 20 7946 0958", "[number masked]"],
		["555 555 0123.", "[number masked]."],
		["555 / 555 / 0123", "[number masked]"],
		["555, 555, 0123", "[number masked]"],
		["555 - 0100", "[number masked]"],
		["number: 555-0100, thanks", "number: [number masked], thanks"],
		["4111 1111 1111 1111", "[number masked]"],
	];
	for (const [input, expected] of CASES) {
		it(`masks ${JSON.stringify(input)}`, () => {
			expect(maskContactData(input)).toEqual({ text: expected, masked: 1 });
		});
	}

	it("masks two numbers separately and counts both", () => {
		expect(maskContactData("Call 555-0100 or 555-0199")).toEqual({
			text: "Call [number masked] or [number masked]",
			masked: 2,
		});
	});
});

describe("phone numbers with digit words, separator words and filler words", () => {
	const CASES: readonly (readonly [string, string])[] = [
		[
			"my number is five five five, oh one two three",
			"my number is [number masked]",
		],
		["double five five, zero one two three", "[number masked]"],
		["triple five oh one two three", "[number masked]"],
		["five five five 0123", "[number masked]"],
		["555 oh one double two", "[number masked]"],
		["Five Five Five Oh One Two Three", "[number masked]"],
		["five five five, one two - three four", "[number masked]"],
		["five five five dash zero one two three", "[number masked]"],
		["555 dash 0100", "[number masked]"],
		["five five five dot oh one oh oh", "[number masked]"],
		["five five five, um, zero one two three", "[number masked]"],
		["555, uh, 0123", "[number masked]"],
		["five five five er oh one two three, right?", "[number masked], right?"],
	];
	for (const [input, expected] of CASES) {
		it(`masks ${JSON.stringify(input)}`, () => {
			expect(maskContactData(input)).toEqual({ text: expected, masked: 1 });
		});
	}
});

describe("look-alike digits and hidden characters (normalizeSpokenText first)", () => {
	it("masks full-width digits and dashes", () => {
		expect(masks("call \uff15\uff15\uff15\uff0d\uff10\uff11\uff10\uff10")).toBe(
			"call [number masked]",
		);
	});

	it("masks Arabic-Indic digits", () => {
		expect(masks("\u0665\u0665\u0665\u0660\u0661\u0660\u0660")).toBe(
			"[number masked]",
		);
	});

	it("masks a number with zero-width characters inside it", () => {
		expect(masks("555\u200b01\u200d00")).toBe("[number masked]");
	});

	it("returns normalised text, the text that was checked", () => {
		const input = "roof\u00a0leak, \uff15\uff15\uff15\u200b0100";
		expect(masks(input)).toBe(masks(normalizeSpokenText(input)));
		expect(masks("roof\u00a0leak over the kitchen")).toBe(
			normalizeSpokenText("roof\u00a0leak over the kitchen"),
		);
	});
});

describe("emails", () => {
	const CASES: readonly (readonly [string, string])[] = [
		["pat@example.com", "[email masked]"],
		[
			"write to Pat.Example+builder@sub.example.co.uk today",
			"write to [email masked] today",
		],
		["PAT_EXAMPLE@EXAMPLE.COM", "[email masked]"],
		["<pat@example.com>", "<[email masked]>"],
		["mailto:pat@example.com", "mailto:[email masked]"],
		["pat @ example.com", "[email masked]"],
		["jos\u00e9@example.com", "[email masked]"],
		["pat@my-roofing.example", "[email masked]"],
		["email pat@example.com.", "email [email masked]."],
		["(pat@example.org)", "([email masked])"],
		[
			"\uff50\uff41\uff54\uff20\uff45\uff58\uff41\uff4d\uff50\uff4c\uff45\uff0e\uff43\uff4f\uff4d",
			"[email masked]",
		],
	];
	for (const [input, expected] of CASES) {
		it(`masks ${JSON.stringify(input)}`, () => {
			expect(maskContactData(input)).toEqual({ text: expected, masked: 1 });
		});
	}

	it("masks an email with digits in it once, as an email", () => {
		expect(maskContactData("pat5550100@example.com")).toEqual({
			text: "[email masked]",
			masked: 1,
		});
	});

	it("masks a list of emails", () => {
		expect(maskContactData("pat@example.com, kim@example.org")).toEqual({
			text: "[email masked], [email masked]",
			masked: 2,
		});
	});

	it("masks a number and an email in one text", () => {
		expect(maskContactData("Call 555-0100 or email pat@example.com")).toEqual({
			text: "Call [number masked] or email [email masked]",
			masked: 2,
		});
	});
});

describe("text with no personal data is left unchanged", () => {
	const UNCHANGED = [
		"We need a new roof before winter, about 30 squares.",
		"Can someone come out Tuesday at 3?",
		"The gutter is 12 metres long and 2 high.",
		"555 012",
		"five five five oh one two",
		"follow @roofer for photos",
		"the @ sign",
		"",
	];
	for (const input of UNCHANGED) {
		it(`leaves ${JSON.stringify(input)} alone`, () => {
			expect(maskContactData(input)).toEqual({ text: input, masked: 0 });
		});
	}

	it("does not join digits split by ordinary words (not a phone number)", () => {
		const input = "the code is 555 for the gate and 0123 for the door";
		expect(maskContactData(input)).toEqual({ text: input, masked: 0 });
	});
});

describe("documented limitation: NOT masked (OW-27, section 7)", () => {
	it("does not mask a spoken email such as 'pat at example dot com'", () => {
		const input = "my email is pat at example dot com";
		expect(maskContactData(input)).toEqual({ text: input, masked: 0 });
	});

	it("does not mask a spelled-out obfuscated email", () => {
		const input = "pat at example dot co dot uk";
		expect(maskContactData(input)).toEqual({ text: input, masked: 0 });
	});
});

describe("maskPhoneField", () => {
	it("keeps only the last two digits of a stored number", () => {
		expect(maskPhoneField("+15555550123")).toBe("[number ending 23]");
		expect(maskPhoneField("(555) 555-0123")).toBe("[number ending 23]");
		expect(maskPhoneField("+44 20 7946 0958")).toBe("[number ending 58]");
		expect(
			maskPhoneField("\uff15\uff15\uff15\uff0d\uff10\uff11\uff19\uff19"),
		).toBe("[number ending 99]");
	});

	it("masks fully a value with fewer than seven digits or none", () => {
		expect(maskPhoneField("123456")).toBe("[number masked]");
		expect(maskPhoneField("call me")).toBe("[number masked]");
	});

	it("never returns any other digit of the number", () => {
		const masked = maskPhoneField("+1 555 555 0123") ?? "";
		expect(masked.replace(/\D/g, "")).toBe("23");
	});

	it("gives null for an absent value", () => {
		expect(maskPhoneField(null)).toBeNull();
		expect(maskPhoneField(undefined)).toBeNull();
		expect(maskPhoneField("")).toBeNull();
	});
});

describe("maskEmailField", () => {
	it("masks the whole stored value, whatever its shape", () => {
		expect(maskEmailField("pat@example.com")).toBe("[email masked]");
		expect(maskEmailField("pat at example dot com")).toBe("[email masked]");
		expect(maskEmailField("not an email")).toBe("[email masked]");
	});

	it("gives null for an absent value", () => {
		expect(maskEmailField(null)).toBeNull();
		expect(maskEmailField(undefined)).toBeNull();
		expect(maskEmailField("")).toBeNull();
	});
});

// ---------------------------------------------------------------- properties

/** Deterministic pseudo-random source (mulberry32). */
function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}
function pick<T>(random: () => number, items: readonly T[]): T {
	const item = items[Math.floor(random() * items.length)];
	if (item === undefined) throw new Error("empty list");
	return item;
}
const between = (random: () => number, low: number, high: number): number =>
	low + Math.floor(random() * (high - low + 1));

/** Ordinary words: no digit words, no separator or filler words. */
const WORDS = [
	"roof",
	"leak",
	"kitchen",
	"Pat",
	"Example",
	"gutter",
	"please",
	"call",
	"tomorrow",
	"estimate",
	"quote",
	"Tuesday",
	"driveway",
	"window",
	"thanks",
	"is",
	"my",
];
const DIGIT_WORDS = [
	"zero",
	"oh",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
];
const DIGIT_SEPARATORS = [
	" ",
	"-",
	".",
	" - ",
	", ",
	" / ",
	"",
	" dash ",
	" dot ",
	", um, ",
	" uh ",
];
const WORD_SEPARATORS = [" ", ", ", " dash ", " ", ", uh, "];

function digitString(random: () => number, length: number): string {
	let digits = "";
	for (let i = 0; i < length; i++) digits += String(between(random, 0, 9));
	return digits;
}

/** A phone-like run of 7 to 15 digits in a random format. */
function phoneWithDigits(random: () => number): string {
	let remaining = between(random, 7, 15);
	const groups: string[] = [];
	while (remaining > 0) {
		const size = Math.min(remaining, between(random, 1, 4));
		groups.push(digitString(random, size));
		remaining -= size;
	}
	let text = "";
	groups.forEach((group, index) => {
		text += index === 0 ? group : `${pick(random, DIGIT_SEPARATORS)}${group}`;
	});
	const first = groups[0] ?? "";
	const roll = random();
	if (roll < 0.25) return `+${text}`;
	if (roll < 0.45 && first.length === 3 && groups.length > 1) {
		return `(${first}) ${text.slice(first.length).replace(/^\D+/, "")}`;
	}
	return text;
}

/** A spoken run of 7 to 11 digits as words. */
function phoneWithWords(random: () => number): string {
	const count = between(random, 7, 11);
	const words: string[] = [];
	for (let i = 0; i < count; i++) words.push(pick(random, DIGIT_WORDS));
	let text = words[0] ?? "";
	for (let i = 1; i < words.length; i++) {
		text += `${pick(random, WORD_SEPARATORS)}${words[i]}`;
	}
	return text;
}

function email(random: () => number): string {
	const letters = "abcdefghijklmnopqrstuvwxyz";
	const word = (min: number, max: number) => {
		let out = "";
		const length = between(random, min, max);
		for (let i = 0; i < length; i++) out += pick(random, [...letters]);
		return out;
	};
	const local =
		random() < 0.5
			? word(1, 8)
			: `${word(1, 5)}${pick(random, [".", "+", "_", "-"])}${word(1, 5)}`;
	return `${local}@${word(2, 8)}.${pick(random, ["com", "org", "example", "co.uk", "test"])}`;
}

describe("properties over seeded generated texts (1,000 runs)", () => {
	it("masks every generated number and email exactly, and leaves every ordinary word", () => {
		const random = seeded(20261116);
		for (let run = 0; run < 1_000; run++) {
			const parts: string[] = [];
			const expected: string[] = [];
			let items = 0;
			const length = between(random, 1, 6);
			for (let i = 0; i < length; i++) {
				const word = pick(random, WORDS);
				parts.push(word);
				expected.push(word);
				const roll = random();
				if (roll < 0.25) {
					parts.push(phoneWithDigits(random));
					expected.push(NUMBER_MASK);
					items++;
				} else if (roll < 0.45) {
					parts.push(phoneWithWords(random));
					expected.push(NUMBER_MASK);
					items++;
				} else if (roll < 0.6) {
					parts.push(email(random));
					expected.push(EMAIL_MASK);
					items++;
				}
			}
			parts.push(pick(random, WORDS));
			expected.push(parts[parts.length - 1] ?? "");
			const input = parts.join(" ");
			expect(maskContactData(input), `run ${run}: ${input}`).toEqual({
				text: expected.join(" "),
				masked: items,
			});
		}
	});

	it("never leaves seven digits counted across separators, nor an email shape", () => {
		const random = seeded(77);
		const sevenDigits = /\d(?:[\s.,/()+-]*\d){6}/;
		const emailShape = /[^\s@]@[^\s@]+\.[^\s@]/;
		for (let run = 0; run < 1_000; run++) {
			let input = "";
			const pieces = between(random, 1, 8);
			for (let i = 0; i < pieces; i++) {
				const roll = random();
				if (roll >= 0.3 && roll < 0.45) {
					// An email is followed by a space: glued to more text, where it ends is ambiguous.
					input += `${email(random)} `;
					continue;
				}
				input +=
					roll < 0.3
						? phoneWithDigits(random)
						: roll < 0.6
							? pick(random, DIGIT_SEPARATORS)
							: pick(random, WORDS);
				input += pick(random, [" ", "", ", ", "-"]);
			}
			const output = masks(input);
			expect(output, `run ${run}: ${input}`).not.toMatch(sevenDigits);
			expect(output, `run ${run}: ${input}`).not.toMatch(emailShape);
		}
	});

	it("is idempotent: masking masked text changes nothing", () => {
		const random = seeded(3);
		for (let run = 0; run < 500; run++) {
			const input = `${pick(random, WORDS)} ${phoneWithDigits(random)} ${email(random)} ${phoneWithWords(random)} ${pick(random, WORDS)}`;
			const once = masks(input);
			expect(maskContactData(once), `run ${run}: ${input}`).toEqual({
				text: once,
				masked: 0,
			});
		}
	});
});
