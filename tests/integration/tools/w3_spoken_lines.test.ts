// Wave 3 (plan table "Spoken lines"; review W3P-8; D-075): every line that code speaks and that
// wave 3 adds or changes, held to the table's rules. In task 3a the table holds SL-2, SL-3 and
// SL-4. Tasks 5c, 7, 8 and 6 each ADD their rows in their own RED step. The file is theirs to
// extend, never to weaken: a removed row or a widened exception is a stop.
import { describe, expect, test } from "vitest";
import { OUTCOME, TIER3_LINES } from "../../../src/tools/outcome_lines.js";
import { SL2, SL3, SL4 } from "../../support/tier3.js";

interface Row {
	id: string;
	/** The exported constant: the main line, then its variants. */
	lines: readonly string[];
	/** The words of the plan's table, written out. */
	words: readonly string[];
}

const TABLE: readonly Row[] = [
	{ id: "SL-2", lines: OUTCOME.change_requested, words: SL2 },
	{ id: "SL-3", lines: OUTCOME.appointments_by_team, words: SL3 },
	{ id: "SL-4", lines: OUTCOME.change_no_contact, words: SL4 },
];

/**
 * The one exception the table allows: SL-8 ("You're booked for <label>."), spoken only after the
 * server booked. It is not a constant of this wave and is not in TABLE; it is named here so that
 * a later row cannot claim an exception without changing this list in review.
 */
const OUTCOME_WORD_EXCEPTIONS: readonly string[] = ["SL-8"];

const OUTCOME_WORDS =
	/\b(saved|booked|cancell?ed|canceled|confirmed|rescheduled|moved)\b/i;
const PROMISES_CONTACT =
	/\b(will|they'll|we'll) (call|contact|confirm|be in touch)/i;
const DIGIT_OR_CURRENCY = /[0-9$£€]/;
/** Words that say or imply something is, or is not, on record. */
const ABOUT_THE_RECORD =
	/\b(on file|on record|i see|i don't see|i can't find|no appointments?|your appointment)\b/i;

const sentences = (line: string) =>
	line.split(/(?<=[.?!])\s+/).filter((part) => part.length > 0);

describe("W3: the spoken-lines table", () => {
	// Kills: a reworded line (the words are Bobby's to approve: D-075); a missing or extra variant.
	test.each(TABLE)(
		"$id holds exactly the words of the table, main line first",
		(row) => {
			expect([...row.lines]).toEqual([...row.words]);
			expect(row.lines.length).toBeGreaterThanOrEqual(1);
		},
	);

	// Kills: a variant list that a caller could change at run time.
	test.each(TABLE)("$id is a frozen list of strings", (row) => {
		expect(Array.isArray(row.lines)).toBe(true);
		expect(Object.isFrozen(row.lines)).toBe(true);
		for (const line of row.lines) expect(typeof line).toBe("string");
	});

	const strings = TABLE.flatMap((row) =>
		row.lines.map((line, index) => ({ id: `${row.id}[${index}]`, line })),
	);

	// Kills: a line that can be heard as "it is done" (W3P-8): the earlier wording said
	// "they'll confirm the change with you".
	test.each(strings)(
		"$id says nothing was saved, booked, cancelled, confirmed, rescheduled or moved",
		({ line }) => {
			expect(line).not.toMatch(OUTCOME_WORDS);
		},
	);

	// Kills: a promise of contact the business has not configured (invariant 2).
	test.each(strings)(
		"$id promises no call, no contact and no confirmation",
		({ line }) => {
			expect(line).not.toMatch(PROMISES_CONTACT);
			expect(line).not.toMatch(/\bsomeone\b/i);
			expect(line).not.toMatch(/call(ed)? (you )?back/i);
		},
	);

	// Kills: a fixed line that holds a digit or a currency sign (times and money are never fixed text).
	test.each(strings)("$id holds no digit and no currency sign", ({ line }) => {
		expect(line).not.toMatch(DIGIT_OR_CURRENCY);
	});

	// Kills: a line that tells the caller whether anything is on record (T4-1; D-074).
	test.each(strings)("$id says nothing about what is on record", ({ line }) => {
		expect(line).not.toMatch(ABOUT_THE_RECORD);
	});

	// Kills: a line too long to be one short thing a receptionist says.
	test.each(strings)(
		"$id is at most three sentences and 140 characters",
		({ line }) => {
			expect(sentences(line).length).toBeLessThanOrEqual(3);
			expect(line.length).toBeLessThanOrEqual(140);
			expect(line).toBe(line.trim());
			expect(line).toMatch(/[.?!]$/);
		},
	);

	// Kills: an exception added for a line of this table.
	test("the only exception to the outcome-word rule is SL-8, and it is not a row of this table", () => {
		expect(OUTCOME_WORD_EXCEPTIONS).toEqual(["SL-8"]);
		for (const row of TABLE)
			expect(OUTCOME_WORD_EXCEPTIONS).not.toContain(row.id);
	});
});

describe("W3 3a: TIER3_LINES, the only words a tier-3 tool may speak", () => {
	// Kills: a list that leaves out a variant (task 3b would replace a true line by a fallback) or
	// holds another line (task 3b would let a tool speak it).
	test("it is every string of SL-2, SL-3 and SL-4 and nothing else", () => {
		expect([...TIER3_LINES].sort()).toEqual([...SL2, ...SL3, ...SL4].sort());
		expect(new Set(TIER3_LINES).size).toBe(TIER3_LINES.length);
	});

	// Kills: a list a tool could add its own words to.
	test("it is frozen", () => {
		expect(Object.isFrozen(TIER3_LINES)).toBe(true);
	});
});
