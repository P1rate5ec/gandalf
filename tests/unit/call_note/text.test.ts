// F-01, Task 3: the text of a note. One message to a lock screen: whole lines, first and last kept.
import { expect, test } from "vitest";
import {
	callNoteOf,
	MAX_NOTE_TEXT,
	noteText,
} from "../../../src/domain/call_note/note.js";
import { TASK_KINDS } from "../../../src/domain/shared/enums.js";
import {
	booked,
	cancelled,
	FRI_11,
	lines,
	type Over,
	rec,
	saved,
	sentText,
	THU_10,
} from "./records_support.js";

const FULL: Over = {
	details: [saved({ name: "N".repeat(60), phone: "+14165550107 ext 1234567" })],
	lead_kinds: ["construction", "product", "general"],
	services: ["S".repeat(80)],
	job_types: ["S".repeat(80)],
	products: ["A", "B", "C", "D"].map((p) => p.repeat(60)),
	task_kinds: [...TASK_KINDS],
	visits: [booked(THU_10, "a"), cancelled(THU_10, "a"), booked(FRI_11, "b")],
	transferred: true,
	waiting: {
		open_tasks: [...TASK_KINDS],
		alert: true,
		messages: 12,
		product_requests: 34,
	},
	call: { urgent: true, end_reason: "limit_reached" },
};

test("the lines, joined by a space, when they fit", () => {
	const over: Over = {
		details: [saved({ name: "Maria Lopez" })],
		call: { urgent: true },
	};
	expect(sentText(over)).toBe(lines(over).join(" "));
	expect(MAX_NOTE_TEXT).toBe(480);
});

// Catches: `slice(0, 480)`, which cuts a number or leaves out what is waiting.
test("a long note keeps its first and last line and whole lines only", () => {
	const all = lines(FULL);
	const said = sentText(FULL);
	expect(all.join(" ").length).toBeGreaterThan(MAX_NOTE_TEXT);
	expect(said.length).toBeLessThanOrEqual(MAX_NOTE_TEXT);
	expect(said.startsWith(`${all[0]} `)).toBe(true);
	expect(said.endsWith(` ${all.at(-1)}`)).toBe(true);
	// What is left is the lines in their order with some gone: it can be read off line by line.
	let rest = said;
	for (const line of all)
		if (rest === line || rest.startsWith(`${line} `))
			rest = rest.slice(line.length + 1);
	expect(rest).toBe("");
});

// Catches: the number cut while the name that goes with it stays confirmed, or half a digit group.
test("a number in a long note is whole or absent", () => {
	const said = sentText(FULL);
	if (/Call back/.test(said))
		expect(said).toContain(
			"Call back 416 555 0107 ext 1234567 (confirmed on this call).",
		);
});

test("a call with no note has no text", () => {
	expect(noteText(callNoteOf(rec({ call: { ended_at: null } })))).toBeNull();
	expect(noteText(callNoteOf(rec({ erased: true })))).toBeNull();
});

// Catches: "Test call" lost on the way to the lock screen. A simulated call is never texted (Task
// 7); should a label ever reach here it is the page's, and the text has no other line than the note's.
test("the text holds the note's lines and nothing else", () => {
	const over: Over = { call: { simulated: true, sort: "test_phone" } };
	expect(sentText(over)).toBe(lines(over).join(" "));
});

test("one line: no line break and nothing invisible", () => {
	const over: Over = {
		details: [saved({ name: "Ma\nria\u202e\u200b Lopez" })],
		products: ["Pump\r\nA"],
		lead_kinds: ["product"],
	};
	expect(sentText(over)).not.toMatch(/[\p{Cc}\p{Cf}]/u);
});
