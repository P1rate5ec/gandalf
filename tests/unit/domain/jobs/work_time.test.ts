// Lane jobsched (D-186): the arithmetic of time worked on a job, and how the owner's typed wall
// time in the business's zone becomes an instant. Pure: no clock, no database.
import { describe, expect, test } from "vitest";
import {
	cleanChecklistLabel,
	durationWords,
	parseLocalMinute,
	secondsWorked,
	wallMinute,
} from "../../../../src/domain/jobs/work.js";

const at = (iso: string) => new Date(iso);

describe("secondsWorked", () => {
	test("adds the closed stretches and leaves a running one out", () => {
		expect(
			secondsWorked([
				{
					started_at: at("2030-01-07T15:00:00Z"),
					ended_at: at("2030-01-07T16:30:00Z"),
				},
				{
					started_at: at("2030-01-08T15:00:00Z"),
					ended_at: at("2030-01-08T15:00:59Z"),
				},
				{ started_at: at("2030-01-09T15:00:00Z"), ended_at: null },
			]),
		).toBe(5400 + 59);
	});
	test("nothing worked is zero", () => {
		expect(secondsWorked([])).toBe(0);
	});
});

describe("durationWords", () => {
	test.each([
		[0, "0 min"],
		[59, "0 min"],
		[60, "1 min"],
		[5400, "1 h 30 min"],
		[7200, "2 h 0 min"],
		[90_000, "25 h 0 min"],
	])("%i seconds reads %s", (seconds, words) => {
		expect(durationWords(seconds)).toBe(words);
	});
});

describe("the owner's wall time, in the business's zone", () => {
	test("Toronto in winter is five hours behind UTC", () => {
		expect(
			parseLocalMinute("2030-01-07 10:05", "America/Toronto")?.toISOString(),
		).toBe("2030-01-07T15:05:00.000Z");
		expect(wallMinute(at("2030-01-07T15:05:00Z"), "America/Toronto")).toBe(
			"2030-01-07 10:05",
		);
	});
	test("a T between the day and the time is taken too", () => {
		expect(
			parseLocalMinute("2030-07-01T08:00", "America/Toronto")?.toISOString(),
		).toBe("2030-07-01T12:00:00.000Z");
	});
	test.each([
		"",
		"10:05",
		"2030-01-07",
		"2030-02-30 10:00",
		"2030-01-07 24:00",
		"2030-01-07 10:5",
		"tomorrow at nine",
	])("%j is not a time", (words) => {
		expect(parseLocalMinute(words, "America/Toronto")).toBeNull();
	});
	test("a time the clocks skip does not exist", () => {
		// 2030-03-10 02:30 is inside Toronto's spring-forward hour.
		expect(parseLocalMinute("2030-03-10 02:30", "America/Toronto")).toBeNull();
	});
});

describe("cleanChecklistLabel", () => {
	test("trims and keeps the owner's words", () => {
		expect(cleanChecklistLabel("  Lock the gate  ")).toEqual({
			ok: true,
			label: "Lock the gate",
		});
	});
	test.each([
		["", "empty"],
		["   ", "empty"],
		["x".repeat(201), "too_long"],
		["two\nlines", "bad_words"],
		["card 4111 1111 1111 1111", "bad_words"],
	])("%j is refused: %s", (words, code) => {
		expect(cleanChecklistLabel(words)).toEqual({ ok: false, code });
	});
});
