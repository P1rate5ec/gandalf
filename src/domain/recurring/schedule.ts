import { z } from "zod";
import { err, ok, type Result } from "../shared/result.js";

/**
 * A routine's schedule (D-156): a strict structure, never free text. Times are the business's
 * wall clock ("HH:MM", 24 hours) in the zone stored beside the schedule; the next run is computed
 * in UTC from both (src/domain/recurring/next_run.ts). Pure.
 *
 *   daily             every day
 *   weekly            on chosen days of the week (0 is Sunday); weekdays is [1, 2, 3, 4, 5]
 *   monthly_day       on day 1 to 28 of every month (29 to 31 are not in every month: refused)
 *   monthly_last_day  on the last day of every month
 *   monthly_weekday   on the first, second, third, fourth or last given weekday of every month
 */

export const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const time = z.string().regex(HM);
const weekday = z.int().min(0).max(6);

export const NTH_WORDS = [
	"first",
	"second",
	"third",
	"fourth",
	"last",
] as const;
export type Nth = (typeof NTH_WORDS)[number];

export const routineScheduleSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("daily"), time }),
	z.strictObject({
		kind: z.literal("weekly"),
		days: z.array(weekday).min(1).max(7),
		time,
	}),
	z.strictObject({
		kind: z.literal("monthly_day"),
		day: z.int().min(1).max(31),
		time,
	}),
	z.strictObject({ kind: z.literal("monthly_last_day"), time }),
	z.strictObject({
		kind: z.literal("monthly_weekday"),
		nth: z.enum(NTH_WORDS),
		weekday,
		time,
	}),
]);

export type RoutineSchedule = z.infer<typeof routineScheduleSchema>;

export type ScheduleProblem = {
	readonly code: "not_a_schedule" | "day_not_in_every_month";
	readonly question: string;
};

/**
 * The one gate every schedule passes, whoever proposed it (the parser, the model, the phone):
 * strict shape, days sorted and once each, all seven days stored as daily. undefined fields,
 * extra fields and anything else are refused, never repaired by guessing.
 */
export function checkSchedule(
	input: unknown,
): Result<RoutineSchedule, ScheduleProblem> {
	const parsed = routineScheduleSchema.safeParse(input);
	if (!parsed.success)
		return err({
			code: "not_a_schedule",
			question:
				"I couldn't read that schedule. Say it like: every Monday at 8 AM, every weekday at 4 PM, or on the 1st of every month at 9 AM.",
		});
	const s = parsed.data;
	if (s.kind === "monthly_day" && s.day > 28)
		return err({
			code: "day_not_in_every_month",
			question: `Not every month has a ${ordinal(s.day)}. Do you mean the last day of the month, or a day from the 1st to the 28th?`,
		});
	if (s.kind === "weekly") {
		const days = [...new Set(s.days)].sort((a, b) => a - b);
		if (days.length === 7) return ok({ kind: "daily", time: s.time });
		return ok({ kind: "weekly", days, time: s.time });
	}
	return ok(s);
}

/** 1st, 2nd, 3rd, 4th ... 21st, 22nd, 31st. */
export function ordinal(n: number): string {
	const tens = n % 100;
	if (tens >= 11 && tens <= 13) return `${n}th`;
	const last = n % 10;
	if (last === 1) return `${n}st`;
	if (last === 2) return `${n}nd`;
	if (last === 3) return `${n}rd`;
	return `${n}th`;
}

/** The same schedule, field for field, after the gate. */
export function sameSchedule(a: RoutineSchedule, b: RoutineSchedule): boolean {
	return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Fixed key order, so a stored schedule and its read-back hash do not depend on who wrote it. */
export function canonical(s: RoutineSchedule): RoutineSchedule {
	switch (s.kind) {
		case "daily":
		case "monthly_last_day":
			return { kind: s.kind, time: s.time };
		case "weekly":
			return { kind: s.kind, days: [...s.days], time: s.time };
		case "monthly_day":
			return { kind: s.kind, day: s.day, time: s.time };
		case "monthly_weekday":
			return { kind: s.kind, nth: s.nth, weekday: s.weekday, time: s.time };
	}
}
