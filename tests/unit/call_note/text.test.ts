// F-01, Task 3: the text of a note. One message to a lock screen: whole lines, first and last kept.
import { describe, expect, test } from "vitest";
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
	proposed,
	rec,
	saved,
	sentText,
	T0,
	T1,
	T2,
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

// Security review S-8, Bobby's ruling (via the CTO, 2026-11-29): PAGE ONLY. A value the caller never
// agreed to (an expired or superseded proposal: the model's own tool arguments) stays on the page,
// marked "(not confirmed)", and is left out of the owner's text. The line they called from is the
// carrier's, not the model's, and stays.
describe("S-8: what the caller never agreed to is on the page only", () => {
	const NUMBER = "+14165550107";
	const LINE_SAID = "They called from 416 555 0199 (not proof of who called).";

	test.each(["proposed", "expired", "superseded", "failed", "confirmed"])(
		"a save that is %s and not committed: in the lines, not in the text",
		(status) => {
			// RD-2 Build 1 ruling 5 (and the checker's fixture ruling: "S-8 then
			// expects Number given 416 555 0107 (not confirmed). and no They called
			// from line"): no caller ID; RD-N23(b) covers the pair.
			const over: Over = {
				details: [proposed({ status, name: "Maria Lopez", phone: NUMBER })],
				call: { from_e164: null },
			};
			// The page, as it is.
			expect(lines(over)).toContain("Maria Lopez (not confirmed).");
			expect(lines(over)).toContain(
				"Number given 416 555 0107 (not confirmed).",
			);
			const said = sentText(over);
			expect(said).not.toContain("Maria");
			expect(said).not.toMatch(/0107|Number given|\(not confirmed\)/);
			expect(said).not.toContain("They called from");
			expect(said.endsWith("Nothing for you to do.")).toBe(true);
		},
	);

	test("a confirmed name with a number never agreed to: the name goes, the number does not", () => {
		const said = sentText({
			details: [
				saved({ name: "Maria Lopez", resolved_at: T1 }),
				proposed({ phone: NUMBER, created_at: T2 }),
			],
		});
		expect(said).toContain("Maria Lopez (confirmed on this call).");
		expect(said).not.toMatch(/0107|Number given|\(not confirmed\)/);
		expect(said).toContain(LINE_SAID);
	});

	test("a confirmed number with a name never agreed to: the number goes, the name does not", () => {
		const said = sentText({
			details: [
				saved({ phone: NUMBER, resolved_at: T1 }),
				proposed({ name: "Marla Lopez", created_at: T0 }),
			],
		});
		expect(said).toContain("Call back 416 555 0107 (confirmed on this call).");
		expect(said).not.toMatch(/Marla|\(not confirmed\)/);
	});
});
