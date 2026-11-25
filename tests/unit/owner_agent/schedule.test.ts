// When a standing task is due: the business's own calendar, through both clock changes.
import { expect, test } from "vitest";
import {
	dayAndPast,
	nextDue,
} from "../../../src/domain/owner_agent/schedule.js";

const TZ = "America/Toronto";
const iso = (d: Date | undefined) => d?.toISOString();

test("every Friday at nine stays nine o'clock across the clock change", () => {
	const friday = { days: [5], time: "09:00" };
	const first = nextDue(friday, TZ, new Date("2030-03-04T15:00:00Z"));
	expect(iso(first)).toBe("2030-03-08T14:00:00.000Z");
	expect(iso(nextDue(friday, TZ, first as Date))).toBe(
		"2030-03-15T13:00:00.000Z",
	);
	expect(iso(nextDue(friday, TZ, new Date("2030-03-08T13:59:59Z")))).toBe(
		"2030-03-08T14:00:00.000Z",
	);
});

test("a time the clocks skip is still due that day; a repeat that never comes is not", () => {
	const sunday = { days: [0], time: "02:30" };
	const due = nextDue(sunday, TZ, new Date("2030-03-09T12:00:00Z"));
	expect(iso(due)?.slice(0, 10)).toBe("2030-03-10");
	expect(nextDue({ days: [], time: "09:00" }, TZ, new Date())).toBeUndefined();
	expect(nextDue({ days: [9], time: "09:00" }, TZ, new Date())).toBeUndefined();
	expect(nextDue({ days: [1], time: "9am" }, TZ, new Date())).toBeUndefined();
	expect(
		nextDue({ days: [1], time: "09:00" }, "Mars/Olympus", new Date()),
	).toBeUndefined();
});

test("the business day, and whether its time has come", () => {
	const at = new Date("2030-01-08T04:00:00Z"); // 23:00 on the 7th in Toronto
	expect(dayAndPast("22:30", TZ, at)).toEqual({
		day: "2030-01-07",
		past: true,
		minutes_late: 30,
	});
	expect(dayAndPast("23:30", TZ, at)?.past).toBe(false);
	expect(dayAndPast("07:00", undefined, at)).toBeUndefined();
});
