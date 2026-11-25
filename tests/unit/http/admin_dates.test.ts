import { describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { createFormatter } from "../../../src/http/admin/format.js";
import type { SafeHtml } from "../../../src/http/admin/html.js";

/*
 * Dates as a person says them (review M-6): in the business's own days, never the machine's.
 * The page shows "Today, 11:47"; the exact instant is in the element's `datetime`.
 */

const TORONTO = { locale: { timezone: "America/Toronto" } } as never;
const UNSET = { locale: {} } as never;

const at = (iso: string) => new Date(iso);
const formatter = (now: string, config: never = TORONTO) =>
	createFormatter(config, new ManualClock(at(now)));
/** What a person reads of a piece of a page. */
const read = (shown: SafeHtml | string): string =>
	(typeof shown === "string" ? shown : shown.value).replace(/<[^>]+>/g, "");

describe("an instant", () => {
	// Wed 25 Nov 2026, 12:00 in Toronto (UTC-5).
	const fmt = formatter("2026-11-25T17:00:00Z");

	test.each([
		["2026-11-25T16:47:00Z", "Today, 11:47"],
		["2026-11-25T23:30:00Z", "Today, 18:30"],
		["2026-11-24T14:02:00Z", "Yesterday, 09:02"],
		["2026-11-26T15:00:00Z", "Tomorrow, 10:00"],
		["2026-11-23T16:47:00Z", "Mon 23 Nov, 11:47"],
		["2026-11-27T15:00:00Z", "Fri 27 Nov, 10:00"],
		["2026-09-01T15:05:00Z", "Tue 1 Sep, 11:05"],
		["2025-11-24T16:47:00Z", "24 Nov 2025, 11:47"],
		["2030-01-08T15:00:00Z", "8 Jan 2030, 10:00"],
	])("%s reads %s", (iso, shown) => {
		expect(read(fmt.time(at(iso)))).toBe(shown);
	});

	test("carries the exact instant, and does not break inside", () => {
		expect(fmt.time(at("2026-11-25T16:47:12.345Z"))).toMatchObject({
			value: '<time datetime="2026-11-25T16:47:12.345Z">Today, 11:47</time>',
		});
		expect(read(fmt.time(null))).toBe("-");
	});

	test("inside a sentence, the day is not a capital, and a weekday still is", () => {
		expect(read(fmt.timeInText(at("2026-11-25T16:47:00Z")))).toBe(
			"today, 11:47",
		);
		expect(read(fmt.timeInText(at("2026-11-24T16:47:00Z")))).toBe(
			"yesterday, 11:47",
		);
		expect(read(fmt.timeInText(at("2026-11-26T16:47:00Z")))).toBe(
			"tomorrow, 11:47",
		);
		expect(read(fmt.timeInText(at("2026-11-23T16:47:00Z")))).toBe(
			"Mon 23 Nov, 11:47",
		);
	});

	test("now is asked of the clock each time, never once", () => {
		const clock = new ManualClock(at("2026-11-25T17:00:00Z"));
		const moving = createFormatter(TORONTO, clock);
		const when = at("2026-11-25T16:47:00Z");
		expect(read(moving.time(when))).toBe("Today, 11:47");
		clock.advance(12 * 3_600_000);
		expect(read(moving.time(when))).toBe("Yesterday, 11:47");
		clock.advance(24 * 3_600_000);
		expect(read(moving.time(when))).toBe("Wed 25 Nov, 11:47");
	});
});

describe("midnight is the business's, not UTC's", () => {
	test("23:59 and 00:00 either side of it", () => {
		// 00:10 on Wed 25 Nov in Toronto.
		const fmt = formatter("2026-11-25T05:10:00Z");
		expect(read(fmt.time(at("2026-11-25T04:59:59Z")))).toBe("Yesterday, 23:59");
		expect(read(fmt.time(at("2026-11-25T05:00:00Z")))).toBe("Today, 00:00");
		expect(read(fmt.time(at("2026-11-26T04:59:59Z")))).toBe("Today, 23:59");
		expect(read(fmt.time(at("2026-11-26T05:00:00Z")))).toBe("Tomorrow, 00:00");
	});

	test("late in the evening UTC is already tomorrow, and the page is not", () => {
		// 20:00 on Tue 24 Nov in Toronto, 01:00 on the 25th in UTC.
		const fmt = formatter("2026-11-25T01:00:00Z");
		expect(read(fmt.time(at("2026-11-25T00:30:00Z")))).toBe("Today, 19:30");
		expect(read(fmt.time(at("2026-11-25T15:00:00Z")))).toBe("Tomorrow, 10:00");
		expect(read(fmt.day("2026-11-24"))).toBe("Today");
	});
});

describe("the days the clocks change", () => {
	test("the short day in March is still one day", () => {
		// Sun 8 Mar 2026 has 23 hours in Toronto. Mon 9 Mar, 00:30 there.
		const fmt = formatter("2026-03-09T04:30:00Z");
		expect(read(fmt.time(at("2026-03-08T05:15:00Z")))).toBe("Yesterday, 00:15");
		expect(read(fmt.time(at("2026-03-08T04:59:00Z")))).toBe("Sat 7 Mar, 23:59");
		expect(read(fmt.time(at("2026-03-08T07:00:00Z")))).toBe("Yesterday, 03:00");
		expect(read(fmt.time(at("2026-03-10T03:59:00Z")))).toBe("Today, 23:59");
	});

	test("the long day in November too, and its hour that comes twice", () => {
		// Sun 1 Nov 2026 has 25 hours in Toronto. Mon 2 Nov, 00:30 there.
		const fmt = formatter("2026-11-02T05:30:00Z");
		expect(read(fmt.time(at("2026-11-01T04:00:00Z")))).toBe("Yesterday, 00:00");
		expect(read(fmt.time(at("2026-11-01T03:59:00Z")))).toBe(
			"Sat 31 Oct, 23:59",
		);
		const first = fmt.time(at("2026-11-01T05:30:00Z"));
		const second = fmt.time(at("2026-11-01T06:30:00Z"));
		expect(read(first)).toBe("Yesterday, 01:30");
		expect(read(second)).toBe("Yesterday, 01:30");
		expect(first).not.toEqual(second);
		expect(read(fmt.exact(at("2026-11-01T05:30:00Z")))).toBe(
			"2026-11-01\u00a001:30\u00a0EDT",
		);
		expect(read(fmt.exact(at("2026-11-01T06:30:00Z")))).toBe(
			"2026-11-01\u00a001:30\u00a0EST",
		);
	});
});

describe("the end of the year", () => {
	test("yesterday and tomorrow cross it without a year; the rest say theirs", () => {
		const first = formatter("2027-01-01T15:00:00Z");
		expect(read(first.time(at("2027-01-01T04:30:00Z")))).toBe(
			"Yesterday, 23:30",
		);
		expect(read(first.time(at("2026-12-30T15:00:00Z")))).toBe(
			"30 Dec 2026, 10:00",
		);
		expect(read(first.time(at("2027-01-03T15:00:00Z")))).toBe(
			"Sun 3 Jan, 10:00",
		);
		const last = formatter("2026-12-31T15:00:00Z");
		expect(read(last.time(at("2027-01-01T15:00:00Z")))).toBe("Tomorrow, 10:00");
		expect(read(last.time(at("2027-01-02T15:00:00Z")))).toBe(
			"2 Jan 2027, 10:00",
		);
		// 1 January in UTC, still 31 December 2026 in Toronto.
		const eve = formatter("2027-01-01T03:00:00Z");
		expect(read(eve.time(at("2026-02-03T15:00:00Z")))).toBe("Tue 3 Feb, 10:00");
		expect(read(eve.time(at("2027-01-05T15:00:00Z")))).toBe(
			"5 Jan 2027, 10:00",
		);
	});
});

describe("a day, and a month, on their own", () => {
	const fmt = formatter("2026-11-25T17:00:00Z");

	test.each([
		["2026-11-25", "Today"],
		["2026-11-24", "Yesterday"],
		["2026-11-26", "Tomorrow"],
		["2026-12-31", "Thu 31 Dec"],
		["2028-02-29", "29 Feb 2028"],
		["2025-11-24", "24 Nov 2025"],
	])("%s reads %s", (day, shown) => {
		expect(fmt.day(day)).toMatchObject({
			value: `<time datetime="${day}">${shown}</time>`,
		});
	});

	test("what is not a day is shown as it is, escaped", () => {
		expect(read(fmt.day(null))).toBe("-");
		expect(read(fmt.day("2026-02-31"))).toBe("2026-02-31");
		expect(fmt.day("<b>soon</b>")).toMatchObject({
			value: "&lt;b&gt;soon&lt;/b&gt;",
		});
	});

	test("a month is named", () => {
		expect(read(fmt.month("2026-11"))).toBe("Nov 2026");
		expect(read(fmt.month("2025-01"))).toBe("Jan 2025");
		expect(read(fmt.month("2026-13"))).toBe("2026-13");
	});
});

describe("the exact stamp, for Details", () => {
	test("as it always was, with its zone", () => {
		const fmt = formatter("2026-11-25T17:00:00Z");
		expect(fmt.exact(at("2030-01-08T15:00:00.000Z"))).toMatchObject({
			value:
				'<time datetime="2030-01-08T15:00:00.000Z">2030-01-08\u00a010:00\u00a0EST</time>',
		});
		expect(read(fmt.exact(null))).toBe("-");
	});
});

describe("with no zone set", () => {
	const fmt = formatter("2026-11-25T03:00:00Z", UNSET);

	test("days are UTC's, and every time says the zone is not set, outside what may not break", () => {
		expect(fmt.time(at("2026-11-25T01:30:00.000Z"))).toMatchObject({
			value:
				'<time datetime="2026-11-25T01:30:00.000Z">Today, 01:30</time> (time zone not set)',
		});
		expect(read(fmt.time(at("2026-11-24T23:59:00Z")))).toBe(
			"Yesterday, 23:59 (time zone not set)",
		);
		expect(read(fmt.timeInText(at("2026-11-24T23:59:00Z")))).toBe(
			"yesterday, 23:59 (time zone not set)",
		);
		expect(read(fmt.exact(at("2030-01-08T15:00:00Z")))).toBe(
			"2030-01-08\u00a015:00\u00a0UTC (time zone not set)",
		);
		expect(read(fmt.time(null))).toBe("-");
	});
});
