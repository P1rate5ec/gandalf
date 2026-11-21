import { describe, expect, test } from "vitest";
import { noteKinds, say } from "./support.js";

describe("clock times (12-hour speech, parts of the day)", () => {
	test.each([
		["10:30 AM", "ten thirty in the morning"],
		["10:30AM", "ten thirty in the morning"],
		["10:30 am", "ten thirty in the morning"],
		["10:30 a.m. tomorrow", "ten thirty in the morning tomorrow"],
		["at 10 a.m.", "at ten in the morning."],
		["10:00 AM", "ten in the morning"],
		["10 AM", "ten in the morning"],
		["10am", "ten in the morning"],
		["12:00 PM", "twelve noon"],
		["12 PM", "twelve noon"],
		["12:00 AM", "twelve midnight"],
		["12:00 noon", "twelve noon"],
		["12:30 PM", "twelve thirty in the afternoon"],
		["12:05 AM", "twelve oh five at night"],
		["1:15 PM", "one fifteen in the afternoon"],
		["4:59 PM", "four fifty-nine in the afternoon"],
		["5:00 PM", "five in the evening"],
		["8:59 PM", "eight fifty-nine in the evening"],
		["9:45 PM", "nine forty-five at night"],
		["2:00 PM", "two in the afternoon"],
		// SPR-15: a bare "d:dd" needs evidence that it is a time ("at", a meridiem, a weekday).
		["at 14:00", "at two in the afternoon"],
		["at 14:30", "at two thirty in the afternoon"],
		["09:05", "nine oh five in the morning"],
		["00:00", "twelve midnight"],
		["00:15", "twelve fifteen at night"],
		["by 23:59", "by eleven fifty-nine at night"],
		["at 9:30", "at nine thirty"],
		["at 10:00", "at ten o'clock"],
		["at 12:00", "at twelve o'clock"],
		["9:00 AM–5:00 PM", "nine in the morning to five in the evening"],
		[
			"10:30 AM - 11:30 AM",
			"ten thirty in the morning to eleven thirty in the morning",
		],
		[
			"from 14:00–15:30",
			"from two in the afternoon to three thirty in the afternoon",
		],
		["9 AM-5 PM", "nine in the morning to five in the evening"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test.each([
		["10:30 AM", "ten thirty A M"],
		["at 14:00", "at two P M"],
		["12:00 PM", "twelve noon"],
		["at 9:30", "at nine thirty"],
	])("letters style: %s", (written, spoken) => {
		expect(say(written, { meridiemStyle: "letters" })).toBe(spoken);
	});

	test.each([
		["at 14:00", "at fourteen hundred"],
		["2:30 PM", "fourteen thirty"],
		["09:05", "nine oh five"],
		["at 9:30", "at nine thirty"],
		["at 10:00", "at ten hundred"],
		["12:00 PM", "twelve hundred"],
		["00:00", "midnight"],
		["00:15", "zero fifteen"],
	])("24-hour style: %s", (written, spoken) => {
		expect(say(written, { clockStyle: "24h" })).toBe(spoken);
	});

	test.each([
		["25:00"],
		["10:60"],
		["13:00 PM"],
		["0:30 AM"],
		["14:00:00"],
		["3:1"],
		["2026-11-21T14:00:00Z"],
	])("left exactly as written: %s", (written) => {
		expect(say(written)).toBe(written);
	});
});

describe("dates", () => {
	test.each([
		[
			"Tuesday, November 17th at 10:30 AM",
			"Tuesday, November seventeenth at ten thirty in the morning",
		],
		[
			"Tuesday, November 17th, 2027 at 10:30 AM",
			"Tuesday, November seventeenth, twenty twenty-seven at ten thirty in the morning",
		],
		["November 17", "November seventeenth"],
		["Nov 17", "November seventeenth"],
		["Nov. 17th, 2026", "November seventeenth, twenty twenty-six"],
		["Mon, Nov 17", "Monday, November seventeenth"],
		["Sept 3", "September third"],
		["November 2026", "November twenty twenty-six"],
		["17 November 2026", "the seventeenth of November, twenty twenty-six"],
		["17th of November", "the seventeenth of November"],
		["2026-11-21", "November twenty-first, twenty twenty-six"],
		["2000-01-01", "January first, two thousand"],
		["2005-03-02", "March second, two thousand five"],
		["1999-12-31", "December thirty-first, nineteen ninety-nine"],
		["1905-06-07", "June seventh, nineteen oh five"],
		["1900-01-01", "January first, nineteen hundred"],
		["2010-10-10", "October tenth, twenty ten"],
		["2024-02-29", "February twenty-ninth, twenty twenty-four"],
		["Mon–Fri", "Monday to Friday"],
		["Mon-Fri", "Monday to Friday"],
		["Monday–Friday", "Monday to Friday"],
		["Closed Sun.", "Closed Sunday."],
		["Mon at 10:30 AM", "Monday at ten thirty in the morning"],
		["Mon and Wed", "Monday and Wednesday"],
		["Tues. or Thurs. works", "Tuesday or Thursday works"],
		["Est. 1985", "established nineteen eighty-five"],
		["on May 5", "on May fifth"],
		["May 5th works", "May fifth works"],
		["May 5, 2027", "May fifth, twenty twenty-seven"],
		["See you May 5.", "See you May fifth."],
		["May 5 people come?", "May five people come?"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test("a numeric date is spoken only when options state the order", () => {
		expect(say("11/21/2026")).toBe("11/21/2026");
		expect(noteKinds("11/21/2026")).toEqual(["ambiguous_date"]);
		expect(say("on 11/21")).toBe("on 11/21");
		expect(noteKinds("on 11/21")).toEqual(["ambiguous_date"]);
		expect(say("11/21/2026", { dateOrder: "month_day" })).toBe(
			"November twenty-first, twenty twenty-six",
		);
		expect(say("21/11/2026", { dateOrder: "day_month" })).toBe(
			"the twenty-first of November, twenty twenty-six",
		);
		expect(say("on 11/21 at 9 AM", { dateOrder: "month_day" })).toBe(
			"on November twenty-first at nine in the morning",
		);
		expect(say("2026-11-21", { dateOrder: "day_month" })).toBe(
			"the twenty-first of November, twenty twenty-six",
		);
	});

	test.each([
		["11/21"],
		["13/21/2026"],
		["11/21/26"],
		["2026-02-30"],
		["2026-13-01"],
		["2023-02-29"],
		["1/2 off"],
		["cut by 1/2"],
		["24/7"],
	])("left as written even with month-day order: %s", (written) => {
		expect(say(written, { dateOrder: "month_day" })).toBe(written);
	});

	test.each([["Sat down"], ["the Sun is out"], ["Jan"], ["Mar is here"]])(
		"an abbreviation without date context is left alone: %s",
		(written) => {
			expect(say(written)).toBe(written);
		},
	);
});
