import { describe, expect, it } from "vitest";
import {
	isDirectReply,
	isQuietAt,
	isValidTimeZone,
	nextAllowedInstant,
} from "../../../../src/domain/automations/engine/quiet_hours.js";
import { addMs, minutes, NOW, QUIET, TZ } from "./fixtures.js";

/*
 * quiet_hours.ts (spec E-19; invariant 11: UTC inside, the timezone applied only here):
 *   isValidTimeZone(tz: unknown): boolean          an IANA zone the runtime knows
 *   isQuietAt(at: unknown, timezone: unknown, quiet: unknown): boolean | null
 *   nextAllowedInstant(from: unknown, timezone: unknown, quiet: unknown): string | null
 *   isDirectReply({ message_at, now, window_minutes }: unknown): boolean
 * `quiet` is { start: "HH:MM", end: "HH:MM" } (00:00 to 23:59), local wall-clock time:
 * quiet from start (inclusive) to end (exclusive); start later than end wraps midnight;
 * start equal to end is quiet all day (no allowed instant: next is null). Instants are
 * ISO 8601 strings with Z or an offset; returned instants are Date#toISOString() form.
 * nextAllowedInstant returns `from` itself (normalised) when it is not quiet, else the
 * first instant at which the local clock reads `end`. Invalid instant, zone or quiet
 * hours: null. isDirectReply: true only when window_minutes is a positive integer and
 * 0 <= now - message_at <= window_minutes.
 */

describe("quiet hours: recipient-local, UTC inside (E-19, invariant 11)", () => {
	it("E-19: knows real IANA zones and refuses ones that do not exist", () => {
		for (const tz of [
			TZ,
			"America/Los_Angeles",
			"Europe/London",
			"Asia/Kolkata",
			"Australia/Sydney",
			"UTC",
		])
			expect(isValidTimeZone(tz), tz).toBe(true);
		for (const tz of [
			"Mars/Olympus",
			"America/Nowhere",
			"",
			" ",
			"EST5EDT+",
			null,
			5,
			{},
			"__proto__",
		])
			expect(isValidTimeZone(tz), String(tz)).toBe(false);
	});

	it("E-19: quiet from start inclusive to end exclusive, wrapping midnight", () => {
		const cases: Array<[string, boolean]> = [
			["2026-11-16T17:00:00.000Z", false],
			["2026-11-17T01:59:59.000Z", false],
			["2026-11-17T02:00:00.000Z", true],
			["2026-11-17T05:00:00.000Z", true],
			["2026-11-17T12:59:00.000Z", true],
			["2026-11-17T13:00:00.000Z", false],
		];
		for (const [instant, quiet] of cases)
			expect(isQuietAt(instant, TZ, QUIET), instant).toBe(quiet);
	});

	it("E-19: a window that does not wrap", () => {
		const lunch = { start: "12:00", end: "13:00" };
		expect(isQuietAt("2026-11-16T16:59:00.000Z", TZ, lunch)).toBe(false);
		expect(isQuietAt("2026-11-16T17:00:00.000Z", TZ, lunch)).toBe(true);
		expect(isQuietAt("2026-11-16T18:00:00.000Z", TZ, lunch)).toBe(false);
		expect(nextAllowedInstant("2026-11-16T17:30:00.000Z", TZ, lunch)).toBe(
			"2026-11-16T18:00:00.000Z",
		);
	});

	it("E-19: quiet hours covering the whole day leave no allowed instant", () => {
		const always = { start: "09:00", end: "09:00" };
		for (const instant of [
			"2026-11-16T14:00:00.000Z",
			"2026-11-16T17:00:00.000Z",
			"2026-11-17T04:00:00.000Z",
		])
			expect(isQuietAt(instant, TZ, always), instant).toBe(true);
		expect(nextAllowedInstant(NOW, TZ, always)).toBeNull();
		expect(
			nextAllowedInstant(NOW, TZ, { start: "00:00", end: "00:00" }),
		).toBeNull();
	});

	it("E-19: reads the recipient's zone, not UTC and not the business's", () => {
		expect(isQuietAt("2026-11-16T15:00:00.000Z", TZ, QUIET)).toBe(false);
		expect(
			isQuietAt("2026-11-16T15:00:00.000Z", "America/Los_Angeles", QUIET),
		).toBe(true);
		expect(
			nextAllowedInstant(
				"2026-11-16T15:00:00.000Z",
				"America/Los_Angeles",
				QUIET,
			),
		).toBe("2026-11-16T16:00:00.000Z");
		expect(
			nextAllowedInstant("2026-11-16T07:30:00.000Z", "Europe/London", QUIET),
		).toBe("2026-11-16T08:00:00.000Z");
		expect(
			nextAllowedInstant("2026-11-16T00:00:00.000Z", "Asia/Kolkata", QUIET),
		).toBe("2026-11-16T02:30:00.000Z");
		expect(
			nextAllowedInstant("2026-11-16T10:00:00.000Z", "Australia/Sydney", QUIET),
		).toBe("2026-11-16T21:00:00.000Z");
		expect(nextAllowedInstant("2026-11-16T23:00:00.000Z", "UTC", QUIET)).toBe(
			"2026-11-17T08:00:00.000Z",
		);
	});
});

describe("quiet hours: the next allowed instant for a deferral (E-19)", () => {
	it("E-19: an instant outside quiet hours is itself the next allowed instant, normalised", () => {
		expect(nextAllowedInstant(NOW, TZ, QUIET)).toBe(NOW);
		expect(nextAllowedInstant("2026-11-16T12:00:00-05:00", TZ, QUIET)).toBe(
			"2026-11-16T17:00:00.000Z",
		);
		expect(nextAllowedInstant("2026-11-16T17:00:00Z", TZ, QUIET)).toBe(
			"2026-11-16T17:00:00.000Z",
		);
	});

	it("E-19: inside quiet hours the deferral goes to the end of them, before or after midnight", () => {
		expect(nextAllowedInstant("2026-11-17T02:00:00.000Z", TZ, QUIET)).toBe(
			"2026-11-17T13:00:00.000Z",
		);
		expect(nextAllowedInstant("2026-11-17T03:00:00.000Z", TZ, QUIET)).toBe(
			"2026-11-17T13:00:00.000Z",
		);
		expect(nextAllowedInstant("2026-11-17T08:00:00.000Z", TZ, QUIET)).toBe(
			"2026-11-17T13:00:00.000Z",
		);
		expect(nextAllowedInstant("2026-11-17T12:59:59.999Z", TZ, QUIET)).toBe(
			"2026-11-17T13:00:00.000Z",
		);
	});

	it("E-19: across the spring-forward night the end of quiet hours is 08:00 daylight time", () => {
		expect(nextAllowedInstant("2026-03-08T02:30:00.000Z", TZ, QUIET)).toBe(
			"2026-03-08T12:00:00.000Z",
		);
		expect(nextAllowedInstant("2026-03-08T06:00:00.000Z", TZ, QUIET)).toBe(
			"2026-03-08T12:00:00.000Z",
		);
		expect(nextAllowedInstant("2026-03-08T07:30:00.000Z", TZ, QUIET)).toBe(
			"2026-03-08T12:00:00.000Z",
		);
		expect(isQuietAt("2026-03-08T12:00:00.000Z", TZ, QUIET)).toBe(false);
		expect(isQuietAt("2026-03-08T11:59:00.000Z", TZ, QUIET)).toBe(true);
	});

	it("E-19: across the fall-back night the end of quiet hours is 08:00 standard time", () => {
		expect(nextAllowedInstant("2026-11-01T01:30:00.000Z", TZ, QUIET)).toBe(
			"2026-11-01T13:00:00.000Z",
		);
		expect(nextAllowedInstant("2026-11-01T05:00:00.000Z", TZ, QUIET)).toBe(
			"2026-11-01T13:00:00.000Z",
		);
		expect(nextAllowedInstant("2026-11-01T06:30:00.000Z", TZ, QUIET)).toBe(
			"2026-11-01T13:00:00.000Z",
		);
		expect(isQuietAt("2026-11-01T12:30:00.000Z", TZ, QUIET)).toBe(true);
		expect(isQuietAt("2026-11-01T13:00:00.000Z", TZ, QUIET)).toBe(false);
	});

	it("E-19: invalid instants, zones or quiet hours give null, never a guess and never a throw", () => {
		for (const at of [
			"not a date",
			"2026-02-30T10:00:00Z",
			"2026-11-16T10:00:00",
			"2026-11-16",
			"",
			null,
			0,
		]) {
			expect(isQuietAt(at, TZ, QUIET), String(at)).toBeNull();
			expect(nextAllowedInstant(at, TZ, QUIET), String(at)).toBeNull();
		}
		for (const tz of ["Mars/Olympus", "", null, 3]) {
			expect(isQuietAt(NOW, tz, QUIET), String(tz)).toBeNull();
			expect(nextAllowedInstant(NOW, tz, QUIET), String(tz)).toBeNull();
		}
		for (const quiet of [
			null,
			undefined,
			"21:00-08:00",
			{ start: "24:00", end: "08:00" },
			{ start: "9:00", end: "17:00" },
			{ start: "21:60", end: "08:00" },
			{ start: "21:00" },
			{ end: "08:00" },
			{ start: 21, end: 8 },
			Object.create({ start: "21:00", end: "08:00" }),
			[["start", "21:00"]],
		]) {
			expect(isQuietAt(NOW, TZ, quiet), JSON.stringify(quiet)).toBeNull();
			expect(
				nextAllowedInstant(NOW, TZ, quiet),
				JSON.stringify(quiet),
			).toBeNull();
		}
	});
});

describe("quiet hours: the one exception, a direct first reply (E-19, function 16)", () => {
	const reply = (messageAgo: number, window_minutes: unknown) =>
		isDirectReply({
			message_at: addMs(NOW, -messageAgo),
			now: NOW,
			window_minutes,
		});

	it("E-19: within the configured minutes of the contact's own message, inclusive", () => {
		expect(reply(minutes(5), 10)).toBe(true);
		expect(reply(0, 10)).toBe(true);
		expect(reply(minutes(10), 10)).toBe(true);
		expect(reply(minutes(10) + 1, 10)).toBe(false);
		expect(reply(minutes(60), 10)).toBe(false);
	});

	it("E-19: a message dated after now is not one the contact has just sent", () => {
		expect(reply(-1, 10)).toBe(false);
		expect(reply(-minutes(5), 10)).toBe(false);
	});

	it("E-19: no exception unless the window is configured as a positive whole number of minutes", () => {
		for (const window of [
			undefined,
			null,
			0,
			-5,
			1.5,
			"10",
			Number.NaN,
			Number.POSITIVE_INFINITY,
			{},
		])
			expect(reply(minutes(1), window), String(window)).toBe(false);
	});

	it("E-19: invalid instants give no exception, and nothing throws", () => {
		expect(
			isDirectReply({ message_at: "garbage", now: NOW, window_minutes: 10 }),
		).toBe(false);
		expect(
			isDirectReply({ message_at: NOW, now: "garbage", window_minutes: 10 }),
		).toBe(false);
		expect(() => isDirectReply(null as never)).not.toThrow();
		expect(isDirectReply(null as never)).toBe(false);
	});
});
