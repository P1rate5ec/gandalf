import { describe, expect, test } from "vitest";
import { noteKinds, say } from "./support.js";

describe("plain numbers", () => {
	test.each([
		["0", "zero"],
		["7", "seven"],
		["13", "thirteen"],
		["21", "twenty-one"],
		["40", "forty"],
		["100", "one hundred"],
		["105", "one hundred five"],
		["998", "nine hundred ninety-eight"],
		// SPR-9: an emergency number is always said digit by digit.
		["999", "nine nine nine"],
		["1,000", "one thousand"],
		["1200", "one thousand two hundred"],
		["12,345", "twelve thousand three hundred forty-five"],
		["25000", "twenty-five thousand"],
		["1,000,000", "one million"],
		["2,500,000,000", "two billion five hundred million"],
		[
			"999,999,999,999",
			"nine hundred ninety-nine billion nine hundred ninety-nine million nine hundred ninety-nine thousand nine hundred ninety-nine",
		],
		["3.5", "three point five"],
		["0.25", "zero point two five"],
		["1.05", "one point zero five"],
		["1,000.5", "one thousand point five"],
		["8.25%", "eight point two five percent"],
		["25%", "twenty-five percent"],
		["100%", "one hundred percent"],
		["-5", "minus five"],
		["-2.5%", "minus two point five percent"],
		["2–3", "two to three"],
		["10-15 minutes", "ten to fifteen minutes"],
		["a 2-3 week job", "a two to three week job"],
		['He said "6" twice', 'He said "six" twice'],
		["# 5", "# five"],
		["#12", "number twelve"],
		["007", "zero zero seven"],
		["8765550142", "eight seven six, five five five, zero one four two"],
		["1234567", "one two three, four five six seven"],
		["For 3 posts.", "For three posts."],
		["press 1, or press 2.", "press one, or press two."],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test.each([
		["1st", "first"],
		["2nd", "second"],
		["3rd", "third"],
		["4th", "fourth"],
		["5th", "fifth"],
		["8th", "eighth"],
		["9th", "ninth"],
		["11th", "eleventh"],
		["12th", "twelfth"],
		["13th", "thirteenth"],
		["20th", "twentieth"],
		["21st", "twenty-first"],
		["22nd", "twenty-second"],
		["30th", "thirtieth"],
		["100th", "one hundredth"],
		["101st", "one hundred first"],
		["112th", "one hundred twelfth"],
	])("ordinal %s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test("the British 'and' is an option", () => {
		const and = { hundredsAnd: true };
		expect(say("105", and)).toBe("one hundred and five");
		expect(say("1,005", and)).toBe("one thousand and five");
		expect(say("1,250", and)).toBe("one thousand two hundred and fifty");
		expect(say("2,000,000", and)).toBe("two million");
	});

	test.each([
		["2th"],
		["score 21-14 today"],
		["8-5"],
		["$.50"],
		["1e5"],
		["1.2.3"],
		["12-34-56"],
		["2-3"],
		["10k"],
		["1,24"],
		["01.5"],
		["1,2345"],
		["Room12"],
		[".5"],
	])("left exactly as written: %s", (written) => {
		expect(say(written)).toBe(written);
	});

	test("a run of 13 or more digits is untouched and flagged", () => {
		expect(say("4111111111111111")).toBe("4111111111111111");
		expect(noteKinds("4111111111111111")).toEqual(["long_digit_run"]);
		expect(say("card 4111 1111 1111 1111 ok")).toBe(
			"card 4111 1111 1111 1111 ok",
		);
		expect(say("1,000,000,000,000")).toBe("1,000,000,000,000");
	});
});

describe("measurements", () => {
	test.each([
		["12 ft", "twelve feet"],
		["1 ft", "one foot"],
		["12ft", "twelve feet"],
		["12 ft. long", "twelve feet long"],
		["It is 12 ft.", "It is twelve feet."],
		["50 sq ft", "fifty square feet"],
		["1,200 sq. ft. of tile", "one thousand two hundred square feet of tile"],
		["3 cu yd", "three cubic yards"],
		["5 lbs", "five pounds"],
		["1 lb", "one pound"],
		["2.5 gal", "two point five gallons"],
		["20 mm", "twenty millimeters"],
		["8 hrs", "eight hours"],
		["12-ft ladder", "twelve foot ladder"],
		["10-15 ft", "ten to fifteen feet"],
		["200-3000 sq ft", "two hundred to three thousand square feet"],
		["2–3 ft", "two to three feet"],
		["2x4", "two by four"],
		["2x4s", "two by fours"],
		["4x8", "four by eight"],
		["2 x 4", "two by four"],
		["2×4×8", "two by four by eight"],
		["10x12 ft", "ten by twelve feet"],
		["3/4 inch", "three quarters of an inch"],
		["1/2 inch", "one half of an inch"],
		["5/8 inch plywood", "five eighths of an inch plywood"],
		["1 1/2 inches", "one and one half inches"],
		["10'6\"", "ten feet six inches"],
		["5'10\"", "five feet ten inches"],
		["1'1\"", "one foot one inch"],
		["10' 6 1/2\"", "ten feet six and one half inches"],
		["10′", "ten feet"],
		["6″", "six inches"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test.each([['6"'], ["10'"], ["3/4"], ["5/7 inch"], ["4'x8'"]])(
		"left exactly as written: %s",
		(written) => {
			expect(say(written)).toBe(written);
		},
	);

	test("a number before a straight quote is left, and a note says why", () => {
		expect(noteKinds('6"')).toEqual(["left_alone"]);
		expect(noteKinds("10'")).toEqual(["left_alone"]);
	});

	test("an unknown unit keeps its letters; the number is still said", () => {
		expect(say("5 m")).toBe("five m");
	});
});
