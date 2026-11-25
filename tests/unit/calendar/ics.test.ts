import { describe, expect, test } from "vitest";
import { calendarText, foldLine } from "../../../src/domain/calendar/ics.js";

const at = new Date("2030-01-08T15:00:00Z");
const event = {
	uid: "a1@visits",
	starts_at: at,
	ends_at: new Date("2030-01-08T16:00:00Z"),
	changed_at: new Date("2030-01-07T15:00:00Z"),
	summary: "Visit: Dana, Guelph",
};

describe("the calendar's text (RFC 5545)", () => {
	test("times are UTC, lines end in CRLF, and the needed properties are there", () => {
		const text = calendarText({ name: "Northline", events: [event] });
		expect(text.endsWith("END:VCALENDAR\r\n")).toBe(true);
		expect(text.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
		const lines = text.split("\r\n");
		for (const line of [
			"BEGIN:VCALENDAR",
			"VERSION:2.0",
			"BEGIN:VEVENT",
			"UID:a1@visits",
			"DTSTAMP:20300107T150000Z",
			"DTSTART:20300108T150000Z",
			"DTEND:20300108T160000Z",
			"SUMMARY:Visit: Dana\\, Guelph",
			"END:VEVENT",
		])
			expect(lines).toContain(line);
		expect(lines.some((l) => l.startsWith("PRODID:"))).toBe(true);
		expect(text).not.toContain("DESCRIPTION");
	});
	test("text cannot end its line or start a property", () => {
		const text = calendarText({
			name: "A;B",
			events: [
				{
					...event,
					summary: "a\\b;c,d\r\nATTACH:evil\nX\u0000\u0007\u2028y",
					description: "one\rtwo",
					location: "12 Elm St, Guelph",
				},
			],
		});
		expect(text).toContain("SUMMARY:a\\\\b\\;c\\,d\\nATTACH:evil\\nX y\r\n");
		expect(text).toContain("DESCRIPTION:one\\ntwo\r\n");
		expect(text).toContain("LOCATION:12 Elm St\\, Guelph\r\n");
		expect(text).toContain("X-WR-CALNAME:A\\;B\r\n");
		expect(text).not.toMatch(/^ATTACH/m);
	});
	test("no line is over 75 octets, no character is cut, and unfolding gives the line back", () => {
		for (const unit of ["a", "é", "日", "👷"]) {
			const line = `SUMMARY:${unit.repeat(120)}`;
			const folded = foldLine(line);
			for (const part of folded.split("\r\n"))
				expect(Buffer.byteLength(part)).toBeLessThanOrEqual(75);
			expect(folded).not.toContain("�");
			expect(folded.replaceAll("\r\n ", "")).toBe(line);
		}
		expect(foldLine("x".repeat(75))).toBe("x".repeat(75));
	});
	test("an empty calendar still has the one component it must have", () => {
		const text = calendarText({ name: undefined, events: [] });
		expect(text).toContain("BEGIN:VTIMEZONE");
		expect(text).not.toContain("X-WR-CALNAME");
	});
});
