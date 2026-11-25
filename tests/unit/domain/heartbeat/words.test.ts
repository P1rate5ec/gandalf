// F-02, Task 3: what the pages may say of the clock and of the delivery worker. Every claim needs a
// row that was really written: no row, an unreadable table or a time that cannot be true claims
// nothing ("The clock is not running", "Sending: not known").
import { describe, expect, test } from "vitest";
import {
	type Beat,
	clockWords,
	GONE_AFTER_MS,
	type ReadBeat,
	runningOf,
	SKEW_MS,
	sendingOf,
	sendingWords,
	WARN_AFTER_MS,
} from "../../../../src/domain/heartbeat/words.js";

const NOW = new Date("2030-01-07T15:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const beat = (over: Partial<Beat>): Beat => ({
	last_ok_at: null,
	last_error_kind: null,
	state: null,
	updated_at: NOW,
	...over,
});
const ran = (ms: number) => beat({ last_ok_at: ago(ms), updated_at: ago(ms) });
/** Last good run that long ago, and alive now. */
const failing = (ms: number, kind: string | null) =>
	beat({ last_ok_at: ago(ms), last_error_kind: kind });
const ok = (text: string) => ({ tone: "ok", text });
const warning = (text: string) => ({ tone: "warning", text });

test("the limits are the design's", () => {
	expect([WARN_AFTER_MS, GONE_AFTER_MS, SKEW_MS]).toEqual([
		600_000, 900_000, 60_000,
	]);
});

describe("the clock", () => {
	test.each<[string, ReadBeat, { tone: string; text: string }]>([
		["now", ran(0), ok("Last ran less than a minute ago")],
		["59.999 s", ran(59_999), ok("Last ran less than a minute ago")],
		["60 s ahead", ran(-60_000), ok("Last ran less than a minute ago")],
		["1 min", ran(60_000), ok("Last ran 1 minute ago")],
		["just under 2 min", ran(119_999), ok("Last ran 1 minute ago")],
		["2 min", ran(120_000), ok("Last ran 2 minutes ago")],
		["10 min", ran(600_000), ok("Last ran 10 minutes ago")],
		// A failure inside the ten minutes is not yet a warning: the last good run is what it says.
		[
			"2 min, failing",
			failing(120_000, "database"),
			ok("Last ran 2 minutes ago"),
		],
		[
			"a moment past 10 min",
			ran(600_001),
			warning("Warning: last ran 10 minutes ago"),
		],
		["11 min", ran(660_000), warning("Warning: last ran 11 minutes ago")],
		[
			"11 min, no kind",
			failing(660_000, null),
			warning("Warning: last ran 11 minutes ago"),
		],
		[
			// Catches a kind put on the page as it came.
			"11 min, a kind nobody knows",
			failing(660_000, "<b>"),
			warning("Warning: last ran 11 minutes ago"),
		],
		[
			"11 min, switches",
			failing(660_000, "switches_unreadable"),
			warning(
				"Warning: last ran 11 minutes ago. The switches could not be read.",
			),
		],
		[
			"11 min, database",
			failing(660_000, "database"),
			warning("Warning: last ran 11 minutes ago. The database did not answer."),
		],
		[
			"11 min, unexpected",
			failing(660_000, "unexpected"),
			warning("Warning: last ran 11 minutes ago. The run failed."),
		],
		["15 min", ran(900_000), warning("Warning: last ran 15 minutes ago")],
		[
			// Catches "gone" judged by the last good run: this clock is alive and failing.
			"16 min, alive and failing",
			failing(960_000, "database"),
			warning("Warning: last ran 16 minutes ago. The database did not answer."),
		],
		["no row", null, warning("The clock is not running")],
		["a moment past 15 min", ran(900_001), warning("The clock is not running")],
		[
			"never ran, silent 15 min",
			beat({ updated_at: ago(900_001) }),
			warning("The clock is not running"),
		],
		[
			"never ran, alive",
			beat({}),
			warning("Warning: the clock has not finished a run yet"),
		],
		[
			// Review Focus 1: set back, or two computers. Hours of "less than a minute ago" otherwise.
			"61 s ahead",
			ran(-60_001),
			warning(
				"Warning: the clock's time and this computer's time do not agree",
			),
		],
		[
			"three hours ahead",
			ran(-10_800_000),
			warning(
				"Warning: the clock's time and this computer's time do not agree",
			),
		],
		[
			"unreadable",
			"unreadable",
			warning("Could not read when the clock last ran"),
		],
	])("%s", (_name, read, said) => {
		expect(clockWords(read, NOW)).toEqual(said);
	});
});

describe("the delivery worker", () => {
	const at = (state: string | null, ms: number) =>
		beat({ state, updated_at: ago(ms) });
	// Review Focus 4 and 5. Catches: no row read as off; a silent "on" still claimed; a future row
	// believed; and an unknown word read as off, which would claim that nothing is sent.
	test.each<[string, ReadBeat, string]>([
		["off now", at("off", 0), "off"],
		["off a day ago", at("off", 86_400_000), "off"],
		["off 60 s ahead", at("off", -60_000), "off"],
		["on now", at("on", 0), "on"],
		["on 10 min ago", at("on", 600_000), "on"],
		["on 60 s ahead", at("on", -60_000), "on"],
		["on, silent", at("on", 600_001), "not_known"],
		["off in the future", at("off", -60_001), "not_known"],
		["on in the future", at("on", -60_001), "not_known"],
		["a word nobody knows", at("maybe", 0), "not_known"],
		["no word", at(null, 0), "not_known"],
		["no row", null, "not_known"],
		["unreadable", "unreadable", "not_known"],
	])("%s", (_name, read, sending) => {
		expect(sendingOf(read, NOW)).toBe(sending);
	});

	test("its words", () => {
		expect(sendingWords("off")).toBe("Test mode: nothing is sent");
		expect(sendingWords("on")).toBe("Sending: on");
		expect(sendingWords("not_known")).toBe("Sending: not known");
	});

	test("both, for the pages: one unreadable row does not colour the other", () => {
		expect(
			runningOf({ clock: "unreadable", worker: at("off", 0) }, NOW),
		).toEqual({
			clock: warning("Could not read when the clock last ran"),
			sending: "off",
		});
		expect(runningOf({ clock: ran(120_000), worker: null }, NOW)).toEqual({
			clock: ok("Last ran 2 minutes ago"),
			sending: "not_known",
		});
	});
});
