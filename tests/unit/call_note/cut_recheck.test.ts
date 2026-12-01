// F-01, the cut and the card check (D-116, D-123, D-124 C-1). The note's lines are checked as a
// whole for a card (`mayBeCard`: every digit of the text joined, any 13-19 run of a card's shape),
// and only then does `noteText` cut a note over 480 characters by dropping whole middle lines,
// the longest first. A dropped line takes its digits out of the middle of the joined digits, so
// the digits either side of it meet: a name's "4242" before it and a call-back number after it
// can make a Luhn-valid 16-digit Visa run that the whole note never held. Ruling: the text that
// is sent must itself pass the check; after the cut the same steps apply again (the caller's own
// words go first, then the numbers).
//
// Reachable with the fields a note shows: each line's digits are bounded (a name at most 4,
// the caller's words at most 12 together, a number checked on its own), but the bound is per
// line, and 4 (name) + 10 (number) + 2 (extension) = 16 is a card's length. Fictional data: 555
// numbers; the card-shaped run is built here with its own Luhn check digit.
import { describe, expect, test } from "vitest";
import {
	callNoteOf,
	MAX_NOTE_TEXT,
	noteText,
} from "../../../src/domain/call_note/note.js";
import { mayBeCard } from "../../../src/domain/call_note/strip.js";
import { type Over, rec, saved, sentText } from "./records_support.js";

/** Luhn, written out here so the test does not lean on the code under test. */
function luhnValid(digits: string): boolean {
	let sum = 0;
	for (let i = 0; i < digits.length; i++) {
		let d = Number(digits[digits.length - 1 - i]);
		if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
		sum += d;
	}
	return sum % 10 === 0;
}

/** The digit that makes `head` + it Luhn-valid. */
function checkDigit(head: string): string {
	for (let d = 0; d <= 9; d++) if (luhnValid(`${head}${d}`)) return String(d);
	throw new Error("no check digit");
}

const NAME = "Lee 4242";
const NUMBER = "+14165550123";
/** Shown as "416 555 0123 ext 0X": 4242 + 4165550123 + 0X is a 16-digit Visa run. */
const CARD_EXT = `0${checkDigit("424241655501230")}`;
const CARD_RUN = `42424165550123${CARD_EXT}`;
/** One off the check digit: the same join is no card. */
const PLAIN_EXT = `0${(Number(CARD_EXT[1]) + 1) % 10}`;

const pad = (words: string, to: number): string =>
	`${words} ${"a".repeat(to - words.length - 1)}`;
/** A configured service: long, so the note is over 480, but shorter than the products' line. */
const SERVICE = pad("Roof and gutter repair", 170);
/** A configured service with one digit in it: the longest line, so the first to go. */
const SERVICE_9 = pad("Roof and gutter repair 9", 230);

interface Case {
	readonly label: string;
	/** The note, with the extension that makes (or does not make) the cut a card. */
	readonly over: (ext: string) => Over;
	/** The line the cut drops: its digits sat between the name's and the number's. */
	readonly dropped: string;
	/**
	 * The control (PLAIN_EXT): whether rule G on the page hides the name. Finding 8 / R2-2 (one
	 * screen, one screening; frozen RD2-R8): the text that is sent never shows a field the page hides.
	 */
	readonly control_page_hides_name: boolean;
}

const CASES: readonly Case[] = [
	{
		label: "the products' line, a 9 in it, goes",
		over: (ext) => ({
			call: { from_e164: null },
			details: [saved({ name: NAME, phone: `${NUMBER} ext ${ext}` })],
			lead_kinds: ["construction", "product"],
			services: [SERVICE],
			job_types: [SERVICE],
			products: [pad("Bolt 9", 60), pad("Nut", 60), pad("Pipe", 60)],
		}),
		dropped: "Product inquiry: Bolt 9",
		// 4242 (name) + 9 (product) + 4165550123 + 0X: the page hides the name and the product's name.
		control_page_hides_name: true,
	},
	{
		label: "the service's line, a 9 in it, goes",
		over: (ext) => ({
			call: { from_e164: null },
			details: [saved({ name: NAME, phone: `${NUMBER} ext ${ext}` })],
			lead_kinds: ["construction", "product"],
			services: [SERVICE_9],
			job_types: [SERVICE_9],
			products: [pad("Nut", 60), pad("Pipe", 60), pad("Hinge", 60)],
		}),
		dropped: "Construction inquiry: Roof and gutter repair 9",
		control_page_hides_name: false,
	},
];

function textLines(over: Over): readonly string[] {
	const note = callNoteOf(rec(over));
	if (note.state !== "note") throw new Error(`no note: ${note.state}`);
	return note.text_lines;
}

/** The note page's lines (rule G applied). */
function pageLines(over: Over): readonly string[] {
	const note = callNoteOf(rec(over));
	if (note.state !== "note") throw new Error(`no note: ${note.state}`);
	return note.lines;
}

test("the run the cut makes is a Visa-shaped, Luhn-valid 16 (the test's own arithmetic)", () => {
	expect(CARD_RUN).toHaveLength(16);
	expect(CARD_RUN.startsWith("4")).toBe(true);
	expect(luhnValid(CARD_RUN)).toBe(true);
	expect(luhnValid(`42424165550123${PLAIN_EXT}`)).toBe(false);
});

describe.each(CASES)(
	"a cut that brings two lines' digits together: $label",
	({ over, dropped }) => {
		const o = over(CARD_EXT);

		test("before the cut: the whole text is over 480 and holds no card", () => {
			const whole = textLines(o).join(" ");
			expect(whole.length).toBeGreaterThan(MAX_NOTE_TEXT);
			expect(mayBeCard(whole), whole).toBe(false);
			expect(whole).toContain(dropped);
			expect(whole).toContain(NAME);
		});

		test("the text that is sent holds no card", () => {
			const sent = noteText(callNoteOf(rec(o))) ?? "";
			expect(sent.length).toBeGreaterThan(0);
			expect(sent.length).toBeLessThanOrEqual(MAX_NOTE_TEXT);
			expect(sent.replace(/\D/g, ""), sent).not.toContain(CARD_RUN);
			expect(mayBeCard(sent), sent).toBe(false);
		});

		test("the text still says what kind of note it is and keeps the number", () => {
			const sent = sentText(o);
			expect(sent).toMatch(/(?:Construction|Product|General) inquiry/);
			expect(sent.endsWith("Nothing for you to do.")).toBe(true);
			// The caller's words go first; with them gone, the number is no card and stays (invariant 7).
			expect(sent).toContain(
				`Call back 416 555 0123 ext ${CARD_EXT} (confirmed on this call).`,
			);
		});
	},
);

// Coordinator ruling (RD-2, 2026-11-30): finding 8 / R2-2 (one screen, one screening; frozen
// RD2-R8) wins over this control's old expectation. The text is cut from the page's lines (rule G
// applied), not from `text_lines` (before rule G), so a field the page hides is never sent. Where
// the page hides nothing, this is the old expectation unchanged.
describe.each(CASES)(
	"a control: a cut that makes no card is cut as today: $label",
	({ over, dropped, control_page_hides_name }) => {
		const o = over(PLAIN_EXT);

		test("the longest middle line goes and nothing else changes; no field the page hides is sent", () => {
			const all = textLines(o);
			expect(all.join(" ").length).toBeGreaterThan(MAX_NOTE_TEXT);
			expect(mayBeCard(all.join(" "))).toBe(false);
			const page = pageLines(o);
			expect(page.includes(`${NAME} (confirmed on this call).`)).toBe(
				!control_page_hides_name,
			);
			const sent = sentText(o);
			expect(mayBeCard(sent), sent).toBe(false);
			expect(sent).toBe(
				page.filter((line) => !line.startsWith(dropped)).join(" "),
			);
			if (control_page_hides_name) {
				expect(sent).toContain("A name was given (not shown).");
				expect(sent).not.toContain(NAME);
			} else expect(sent).toContain(`${NAME} (confirmed on this call).`);
			expect(sent.length).toBeLessThanOrEqual(MAX_NOTE_TEXT);
		});
	},
);
