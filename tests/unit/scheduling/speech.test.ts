import { describe, expect, it } from "vitest";
import {
	describeAvailability,
	formatSlotForSpeech,
	type Slot,
} from "../../../src/domain/scheduling/index.js";
import { NEW_YORK, utc } from "./fixtures.js";

const NOW = utc("2026-11-01T12:00:00Z");
const slotAt = (iso: string): Slot => ({
	starts_at: utc(iso),
	ends_at: new Date(utc(iso).getTime() + 3_600_000),
	local_label: "",
});

describe("formatSlotForSpeech", () => {
	const cases: [string, string, string, string][] = [
		[
			"2026-11-17T15:30:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Tuesday, November 17th at 10:30 AM",
		],
		[
			"2026-11-17T17:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Tuesday, November 17th at 12:00 PM",
		],
		[
			"2026-11-18T05:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Wednesday, November 18th at 12:00 AM",
		],
		[
			"2026-11-17T21:05:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Tuesday, November 17th at 4:05 PM",
		],
		[
			"2026-11-17T15:30:00Z",
			NEW_YORK,
			"2025-12-01T12:00:00Z",
			"Tuesday, November 17th, 2026 at 10:30 AM",
		],
		[
			"2026-12-01T15:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Tuesday, December 1st at 10:00 AM",
		],
		[
			"2026-12-02T15:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Wednesday, December 2nd at 10:00 AM",
		],
		[
			"2026-12-03T15:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Thursday, December 3rd at 10:00 AM",
		],
		[
			"2026-12-11T15:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Friday, December 11th at 10:00 AM",
		],
		[
			"2026-12-12T15:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Saturday, December 12th at 10:00 AM",
		],
		[
			"2026-12-13T15:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Sunday, December 13th at 10:00 AM",
		],
		[
			"2026-12-21T15:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Monday, December 21st at 10:00 AM",
		],
		[
			"2026-12-23T15:00:00Z",
			NEW_YORK,
			"2026-11-01T12:00:00Z",
			"Wednesday, December 23rd at 10:00 AM",
		],
		[
			"2026-11-17T04:30:00Z",
			"Asia/Kolkata",
			"2026-11-01T12:00:00Z",
			"Tuesday, November 17th at 10:00 AM",
		],
	];
	it.each(cases)("formats %s in %s (now %s)", (iso, tz, now, expected) => {
		expect(formatSlotForSpeech(slotAt(iso), tz, utc(now))).toBe(expected);
	});

	it("compares the year in the business timezone", () => {
		// 2026-01-01T03:00Z is still 2025-12-31 in New York.
		expect(
			formatSlotForSpeech(
				slotAt("2026-01-05T15:00:00Z"),
				NEW_YORK,
				utc("2026-01-01T03:00:00Z"),
			),
		).toBe("Monday, January 5th, 2026 at 10:00 AM");
	});
});

describe("describeAvailability", () => {
	const slots = [
		"2026-11-17T15:00:00Z",
		"2026-11-17T16:00:00Z",
		"2026-11-18T15:00:00Z",
		"2026-11-19T15:00:00Z",
	].map(slotAt);

	it("says there is nothing when empty", () => {
		expect(describeAvailability([], NEW_YORK, NOW)).toBe(
			"I don't have any openings right now.",
		);
	});
	it("handles one option", () => {
		expect(describeAvailability(slots.slice(0, 1), NEW_YORK, NOW)).toBe(
			"The next opening is Tuesday, November 17th at 10:00 AM.",
		);
	});
	it("handles two options", () => {
		expect(describeAvailability(slots.slice(0, 2), NEW_YORK, NOW)).toBe(
			"The next openings are Tuesday, November 17th at 10:00 AM and Tuesday, November 17th at 11:00 AM.",
		);
	});
	it("caps at max (default 3)", () => {
		expect(describeAvailability(slots, NEW_YORK, NOW)).toBe(
			"The next openings are Tuesday, November 17th at 10:00 AM, Tuesday, November 17th at 11:00 AM, and Wednesday, November 18th at 10:00 AM.",
		);
		expect(describeAvailability(slots, NEW_YORK, NOW, 1)).toBe(
			"The next opening is Tuesday, November 17th at 10:00 AM.",
		);
	});
});
