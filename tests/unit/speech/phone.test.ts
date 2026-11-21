import { describe, expect, test } from "vitest";
import { noteKinds, render, say } from "./support.js";

const LOCAL = "eight seven six, five five five, zero one four two";

describe("phone numbers: digit by digit, in groups, with a pause between", () => {
	test.each([
		["876-555-0142", LOCAL],
		["(876) 555-0142", LOCAL],
		["(876)555-0142", LOCAL],
		["876.555.0142", LOCAL],
		["876 555 0142", LOCAL],
		// SPR-2: seven digits are a phone number only on evidence (a call or number word).
		["Phone 555-0142", "Phone five five five, zero one four two"],
		["1-876-555-0142", `one, ${LOCAL}`],
		["1 (876) 555-0142", `one, ${LOCAL}`],
		["+1 876 555 0142", `plus one, ${LOCAL}`],
		["+18765550142", `plus one, ${LOCAL}`],
		["+1 (876) 555-0142", `plus one, ${LOCAL}`],
		["+1-876-555-0142", `plus one, ${LOCAL}`],
		[
			// SPR-28: a number outside North America keeps the groups it was written in.
			"+44 20 7946 0958",
			"plus four four, two zero, seven nine four six, zero nine five eight",
		],
		[
			"+442079460958",
			"plus four four two, zero seven nine, four six zero, nine five eight",
		],
		[
			"+33 1 42 68 53 00",
			"plus three three, one, four two, six eight, five three, zero zero",
		],
		[
			"020 7946 0958",
			"zero two zero, seven nine four six, zero nine five eight",
		],
		["8 7 6, 5 5 5, 0 1 4 2", LOCAL],
		[
			"plus 4 4 2, 0 7 9, 4 6 0, 9 5 8",
			"plus four four two, zero seven nine, four six zero, nine five eight",
		],
		["876-555-0142 ext. 12", `${LOCAL}, extension one two`],
		["876-555-0142 x204", `${LOCAL}, extension two zero four`],
		["Call 876-555-0142, please.", `Call ${LOCAL}, please.`],
		["Call 555-0142.", "Call five five five, zero one four two."],
		[
			"I have 8 7 6, 5 5 5, 0 1 4 2. Is that right?",
			`I have ${LOCAL}. Is that right?`,
		],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test("'oh' instead of 'zero' is an option", () => {
		expect(say("Call 555-0102", { zeroWord: "oh" })).toBe(
			"Call five five five, oh one oh two",
		);
	});

	test("'double' and 'triple' are off unless asked for", () => {
		expect(say("Call 555-0042")).toBe(
			"Call five five five, zero zero four two",
		);
		expect(say("Call 555-0042", { repeatedDigits: "double_triple" })).toBe(
			"Call triple five, double zero four two",
		);
		expect(say("Call 555-5555", { repeatedDigits: "double_triple" })).toBe(
			"Call triple five, triple five five",
		);
	});

	test("grouping comes from options", () => {
		expect(say("876-555-0142", { phoneGrouping: { "10": [3, 3, 2, 2] } })).toBe(
			"eight seven six, five five five, zero one, four two",
		);
		expect(say("020 7946 0958", { phoneGrouping: { "11": [3, 4, 4] } })).toBe(
			"zero two zero, seven nine four six, zero nine five eight",
		);
	});

	test("a country code can be left unsaid by option", () => {
		expect(say("+1 876 555 0142", { omitCountryCodes: ["1"] })).toBe(LOCAL);
		expect(say("+44 20 7946 0958", { omitCountryCodes: ["1"] })).toBe(
			"plus four four, two zero, seven nine four six, zero nine five eight",
		);
	});

	test("the pause between groups is an abstract piece, not a vendor mark", () => {
		const phone = render("876-555-0142").segments[0];
		expect(phone?.kind).toBe("phone");
		expect(phone?.pieces).toEqual([
			{ kind: "words", text: "eight seven six" },
			{ kind: "pause", strength: "short" },
			{ kind: "words", text: "five five five" },
			{ kind: "pause", strength: "short" },
			{ kind: "words", text: "zero one four two" },
		]);
		expect(say("876-555-0142", { pauseTokens: { short: " ... " } })).toBe(
			"eight seven six ... five five five ... zero one four two",
		);
	});

	test.each([
		["4111 1111 1111 1111"],
		["4111-1111-1111-1111"],
		["4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1"],
		["4 1 1 1, 1 1 1 1, 1 1 1 1, 1 1 1 1"],
		["+8613800138000"],
		["876-555-0142 876-555-0143"],
	])("13 or more digits are never regrouped: %s", (written) => {
		expect(say(written)).toBe(written);
		expect(noteKinds(written)).toContain("long_digit_run");
	});

	test.each([["$200-3000"], ["2026-11-21T10"], ["555-01423"]])(
		"not a phone number, left as written: %s",
		(written) => {
			expect(say(written)).toBe(written);
		},
	);
});
