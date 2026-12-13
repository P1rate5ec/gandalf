// Plain words to a routine (D-156): a table of what is understood, and of what is asked about
// instead of guessed.
import { describe, expect, test } from "vitest";
import {
	type ParseRefusal,
	parseRoutine,
} from "../../../src/domain/recurring/parse.js";
import { readBack } from "../../../src/domain/recurring/read_back.js";
import type { RoutineSchedule } from "../../../src/domain/recurring/schedule.js";

const TZ = "America/Toronto";

const UNDERSTOOD: readonly [string, RoutineSchedule, string, string][] = [
	[
		"every Monday at 8, check unpaid invoices and tell me",
		{ kind: "weekly", days: [1], time: "08:00" },
		"check unpaid invoices and tell me",
		"Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me.",
	],
	[
		"every weekday at 4pm send me tomorrow's visits",
		{ kind: "weekly", days: [1, 2, 3, 4, 5], time: "16:00" },
		"send me tomorrow's visits",
		"Every weekday (Monday to Friday) at 4:00 PM Toronto time: send me tomorrow's visits.",
	],
	[
		"Send me tomorrow's visits every weekday at 4 p.m.",
		{ kind: "weekly", days: [1, 2, 3, 4, 5], time: "16:00" },
		"Send me tomorrow's visits",
		"Every weekday (Monday to Friday) at 4:00 PM Toronto time: Send me tomorrow's visits.",
	],
	[
		"Every day at 7:30 a.m.: read me the schedule",
		{ kind: "daily", time: "07:30" },
		"read me the schedule",
		"Every day at 7:30 AM Toronto time: read me the schedule.",
	],
	[
		"daily at 18:45, total today's payments",
		{ kind: "daily", time: "18:45" },
		"total today's payments",
		"Every day at 6:45 PM Toronto time: total today's payments.",
	],
	[
		"every morning at 6 check the messages",
		{ kind: "daily", time: "06:00" },
		"check the messages",
		"Every day at 6:00 AM Toronto time: check the messages.",
	],
	[
		"at 8 every Monday, check invoices",
		{ kind: "weekly", days: [1], time: "08:00" },
		"check invoices",
		"Every Monday at 8:00 AM Toronto time: check invoices.",
	],
	[
		"Mondays and Thursdays at 16:00 check stock",
		{ kind: "weekly", days: [1, 4], time: "16:00" },
		"check stock",
		"Every Monday and Thursday at 4:00 PM Toronto time: check stock.",
	],
	[
		"every Mon, Wed and Fri at 9:15am, list new leads",
		{ kind: "weekly", days: [1, 3, 5], time: "09:15" },
		"list new leads",
		"Every Monday, Wednesday and Friday at 9:15 AM Toronto time: list new leads.",
	],
	[
		"Monday to Friday at 07:00 send me the day",
		{ kind: "weekly", days: [1, 2, 3, 4, 5], time: "07:00" },
		"send me the day",
		"Every weekday (Monday to Friday) at 7:00 AM Toronto time: send me the day.",
	],
	[
		"every Sunday and Saturday at noon check the site",
		{ kind: "weekly", days: [0, 6], time: "12:00" },
		"check the site",
		"Every Saturday and Sunday at 12:00 PM Toronto time: check the site.",
	],
	[
		"every Monday afternoon at 4 check invoices",
		{ kind: "weekly", days: [1], time: "16:00" },
		"check invoices",
		"Every Monday at 4:00 PM Toronto time: check invoices.",
	],
	[
		"every Monday at 4 in the afternoon, check invoices",
		{ kind: "weekly", days: [1], time: "16:00" },
		"check invoices",
		"Every Monday at 4:00 PM Toronto time: check invoices.",
	],
	[
		"every Friday at eight pm, tell me the week's jobs",
		{ kind: "weekly", days: [5], time: "20:00" },
		"tell me the week's jobs",
		"Every Friday at 8:00 PM Toronto time: tell me the week's jobs.",
	],
	[
		"on the 15th of every month at 10 AM remind me to pay the supplier",
		{ kind: "monthly_day", day: 15, time: "10:00" },
		"remind me to pay the supplier",
		"On the 15th of every month at 10:00 AM Toronto time: remind me to pay the supplier.",
	],
	// Review F-11 (2026-12-13, D-161): "every 15th" alone is a day of the month.
	[
		"every 15th at 9am pay the supplier",
		{ kind: "monthly_day", day: 15, time: "09:00" },
		"pay the supplier",
		"On the 15th of every month at 9:00 AM Toronto time: pay the supplier.",
	],
	[
		"monthly on the 1st at 9am, list unpaid invoices",
		{ kind: "monthly_day", day: 1, time: "09:00" },
		"list unpaid invoices",
		"On the 1st of every month at 9:00 AM Toronto time: list unpaid invoices.",
	],
	[
		"on the first Monday of the month at 9am, list stale leads",
		{ kind: "monthly_weekday", nth: "first", weekday: 1, time: "09:00" },
		"list stale leads",
		"On the first Monday of every month at 9:00 AM Toronto time: list stale leads.",
	],
	[
		"every first Monday at 9am list stale leads",
		{ kind: "monthly_weekday", nth: "first", weekday: 1, time: "09:00" },
		"list stale leads",
		"On the first Monday of every month at 9:00 AM Toronto time: list stale leads.",
	],
	[
		"on the last Friday of every month at 3 pm, sum up the month",
		{ kind: "monthly_weekday", nth: "last", weekday: 5, time: "15:00" },
		"sum up the month",
		"On the last Friday of every month at 3:00 PM Toronto time: sum up the month.",
	],
	[
		"on the last day of every month at 5pm total the month",
		{ kind: "monthly_last_day", time: "17:00" },
		"total the month",
		"On the last day of every month at 5:00 PM Toronto time: total the month.",
	],
];

describe("understood", () => {
	test.each(UNDERSTOOD)("%s", (words, schedule, instruction, said) => {
		const parsed = parseRoutine(words);
		expect(parsed).toEqual({ ok: true, value: { schedule, instruction } });
		if (parsed.ok)
			expect(
				readBack(parsed.value.schedule, TZ, parsed.value.instruction),
			).toBe(said);
	});
});

const ASKED: readonly [string, ParseRefusal][] = [
	["", "empty"],
	["   ", "empty"],
	["check unpaid invoices", "no_schedule"],
	["tomorrow at 8 check invoices", "one_time"],
	["next Monday at 8 check invoices", "one_time"],
	["Monday at 8 check invoices", "every_or_once"],
	["on Monday at 8 check invoices", "every_or_once"],
	["every other Monday at 8 check invoices", "unsupported_repeat"],
	["every 2 weeks at 8 check invoices", "unsupported_repeat"],
	["biweekly on Mondays at 8 check invoices", "unsupported_repeat"],
	["every hour check the phone", "unsupported_repeat"],
	["every day except Sunday at 8, check invoices", "unsupported_repeat"],
	["every year on the 1st at 8 file taxes", "unsupported_repeat"],
	["every Monday, check invoices", "no_time"],
	["every Monday at 4, check invoices", "ambiguous_time"],
	["every weekday at 5:30 send the list", "ambiguous_time"],
	["every Monday at midnight check invoices", "midnight"],
	["every Friday at 8 pm in the morning check invoices", "bad_time"],
	["daily at 25:00 check invoices", "bad_time"],
	["every day at 13 am check invoices", "bad_time"],
	["every Monday at 8 and at 4 pm, check invoices", "two_times"],
	["every Monday at 8", "no_instruction"],
	["every Monday at 8am, then", "no_instruction"],
	["every week at 8 check", "which_day"],
	["every month at 8 check", "which_month_day"],
	["on the 31st of every month at 10 AM pay rent", "day_not_in_every_month"],
	["on the 29th of every month at 10 AM pay rent", "day_not_in_every_month"],
	["every fifth Monday at 9 am check", "which_month_day"],
	["every day at 9am and on the 1st of every month, check", "two_schedules"],
	["every Monday at 8am check invoices and every Friday too", "say_once"],
	["every Monday at 8am check what is due daily", "two_schedules"],
	[`every Monday at 8, ${"x".repeat(700)}`, "too_long"],
	// Review F-11 (2026-12-13, D-161): days said in two places are asked about, never merged; a
	// "tomorrow" beside a repeat is asked about; "every 31st" gets the month-length question.
	["check stock every monday at 9am on tuesdays", "say_once"],
	["every Monday at 9am check stock, on Tuesdays", "say_once"],
	["every Monday at 8 tomorrow check stock", "every_or_once"],
	["every Monday at 8 check stock today", "every_or_once"],
	["every 31st at 9am pay rent", "day_not_in_every_month"],
	["every 30th at 9am pay rent", "day_not_in_every_month"],
	["every 2nd week at 9am check", "unsupported_repeat"],
];

describe("asked about, never guessed", () => {
	test.each(ASKED)("%s", (words, code) => {
		const parsed = parseRoutine(words);
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) {
			expect(parsed.error.code).toBe(code);
			expect(parsed.error.question.length).toBeGreaterThan(10);
			expect(parsed.error.question).toMatch(/\?|\.$/);
		}
	});

	test("the question for a time names the hour said", () => {
		const parsed = parseRoutine("every Monday at 4:30, check invoices");
		expect(parsed).toMatchObject({
			ok: false,
			error: {
				question:
					"4:30 in the morning or in the afternoon? Say 4:30 AM or 4:30 PM.",
			},
		});
	});

	test("the same words always give the same answer", () => {
		const words = "every weekday at 4pm send me tomorrow's visits";
		expect(parseRoutine(words)).toEqual(parseRoutine(words));
	});
});
