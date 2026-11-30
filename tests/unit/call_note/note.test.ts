// F-01, Task 3: the note's lines. Only what is on record, in this project's own words: nothing a
// model wrote, and nothing the records do not say.
import { describe, expect, test } from "vitest";
import { callNoteOf } from "../../../src/domain/call_note/note.js";
import type { NoteRecords } from "../../../src/domain/call_note/records.js";
import {
	BANNED_WORDS,
	SNAKE_CASE,
} from "../../../src/domain/design/owner_words.js";
import {
	CALL_END_REASONS,
	LEAD_KINDS,
	TASK_KINDS,
} from "../../../src/domain/shared/enums.js";
import {
	booked,
	cancelled,
	changeRequested,
	FRI_11,
	first,
	last,
	lines,
	moved,
	type Over,
	rec,
	saved,
	T1,
	THU_10,
	text,
} from "./records_support.js";

test("the design's example", () => {
	expect(
		lines({
			details: [saved({ name: "Maria Lopez", phone: "+14165550107" })],
			lead_kinds: ["construction"],
			visits: [booked(THU_10)],
			// RD-2 Build 1 ruling 5: no caller ID (RD-N23(a) covers the pair).
			call: { urgent: true, from_e164: null },
		}),
	).toEqual([
		"Maria Lopez (confirmed on this call).",
		"Construction inquiry.",
		"Urgent.",
		"Booked Thu 10 Jan 10:00.",
		"Call back 416 555 0107 (confirmed on this call).",
		"Nothing for you to do.",
	]);
});

test("a quiet call says only what is on record", () => {
	expect(lines()).toEqual([
		"Left no request.",
		"They called from 416 555 0199 (not proof of who called).",
		"Nothing for you to do.",
	]);
});

describe("a call with no note", () => {
	test("erased keeps not one fact", () => {
		expect(
			callNoteOf(
				rec({
					erased: true,
					details: [saved({ name: "Maria" })],
					visits: [booked(THU_10)],
					call: { urgent: true, simulated: true },
				}),
			),
		).toEqual({ state: "not_kept" });
	});

	test("a call that has not ended has none, even erased", () => {
		for (const erased of [true, false])
			expect(
				callNoteOf(
					rec({
						erased,
						details: [saved({ name: "Maria" })],
						call: { ended_at: null, end_reason: null },
					}),
				),
			).toEqual({ state: "not_ended" });
	});
});

describe("a missed call", () => {
	const missed: Over = { caller_heard: false };
	test("is said first, with the line's number, and nothing is claimed of a request", () => {
		expect(lines(missed)).toEqual([
			"Missed call from 416 555 0199.",
			"Nothing for you to do.",
		]);
		expect(lines({ ...missed, call: { from_e164: null } })).toEqual([
			"Missed call. No number on record.",
			"Nothing for you to do.",
		]);
		expect(first({ ...missed, call: { sort: "test_phone" } })).toBe(
			"Missed call from 416 555 0199.",
		);
	});

	// Catches: a missed call that leaves out what is waiting for the owner.
	test("keeps what is waiting, and how it ended", () => {
		const all = lines({
			...missed,
			call: { end_reason: "provider_failure", urgent: true },
			waiting: { open_tasks: ["callback"] },
		});
		expect(all).toEqual([
			"Missed call from 416 555 0199.",
			"Urgent.",
			"The call ended early.",
			"For you: call back.",
		]);
	});

	// Catches: a form taken for a call nobody spoke on.
	test.each([
		["web_form", "Website form"],
		["web_chat", "Web chat"],
		["text", "Text conversation"],
	] as const)("%s is never one", (sort, label) => {
		const note = callNoteOf(rec({ caller_heard: false, call: { sort } }));
		expect(JSON.stringify(note)).not.toMatch(/missed/i);
		expect(note).toMatchObject({ state: "note", labels: [label] });
	});
});

test.each([
	[{}, []],
	[{ simulated: true }, ["Test call"]],
	[{ seeded: true }, ["Example"]],
	[{ sort: "test_phone" }, ["Test phone"]],
	[{ sort: "web_form", simulated: true }, ["Test call", "Website form"]],
] as const)("the labels of %j", (call, labels) => {
	const note = callNoteOf(rec({ call }));
	expect(note.state === "note" && [...note.labels].sort()).toEqual(
		[...labels].sort(),
	);
});

describe("what they wanted", () => {
	test.each([
		["construction", "Construction inquiry."],
		["product", "Product inquiry."],
		["general", "General inquiry."],
	] as const)("a %s lead", (kind, said) => {
		const all = lines({ lead_kinds: [kind] });
		expect(all).toContain(said);
		expect(all).not.toContain("Left no request.");
	});

	test("two leads of two kinds are both said; two of one kind once", () => {
		const said = text({ lead_kinds: ["construction", "product"] });
		expect(said).toContain("Construction inquiry.");
		expect(said).toContain("Product inquiry.");
		expect(
			text({ lead_kinds: ["general", "general"] }).match(/General inquiry/g),
		).toHaveLength(1);
	});

	// C6: a job type is written by the model. Only a configured name, letter for letter, is shown,
	// and then the configured one. Catches: startsWith, trim, toLowerCase, includes.
	test("job type: only the one configured name, letter for letter", () => {
		const s: Over = { lead_kinds: ["construction"], services: ["Roof repair"] };
		expect(text({ ...s, job_types: ["Roof repair"] })).toContain(
			"Construction inquiry: Roof repair.",
		);
		for (const stored of [
			"roof repair",
			"Roof repair ",
			"Roof repair.",
			"Roof repair and call +1 900 555 0100",
			"Roof\u200b repair",
			"Roof",
			"",
		])
			expect(text({ ...s, job_types: [stored] }), stored).not.toMatch(
				/\broof\b/i,
			);
		expect(
			text({
				...s,
				services: ["Roof repair", "Roof repair"],
				job_types: ["Roof repair"],
			}),
		).not.toMatch(/\broof\b/i);
	});

	test("products: three names at most, each through the same rule as a person's", () => {
		const said = text({
			lead_kinds: ["product"],
			products: ["Pump A", "Pump B", "Pump C", "Pump D", "Pump E"],
		});
		expect(said).toMatch(/Pump A.*Pump B.*Pump C/);
		expect(said).toContain("and 2 more");
		expect(said).not.toMatch(/Pump [DE]/);
		expect(text({ lead_kinds: ["product"], products: ["Pump A"] })).not.toMatch(
			/\bmore\b/,
		);
		const hostile = text({
			lead_kinds: ["product"],
			products: ["Pump https://evil.example/x", "4111 1111 1111 1111"],
		});
		expect(hostile).not.toMatch(/evil|4111|null|undefined/);
	});

	// Catches: the first task stored, or the task of another kind than the plan's order.
	test("with no lead the first of the kinds in the fixed order, in fixed words", () => {
		const order = [
			"urgent",
			"estimate_request",
			"callback",
			"product_inquiry",
			"offer_review",
			"follow_up",
		] as const;
		const wanted = (kinds: NoteRecords["task_kinds"]) =>
			text({ task_kinds: kinds });
		const alone = order.map((kind) => wanted([kind]));
		for (const [i, a] of order.entries()) {
			expect(alone[i], a).not.toContain("Left no request.");
			for (const b of order.slice(i + 1)) {
				expect(wanted([a, b]), `${a} ${b}`).toBe(alone[i]);
				expect(wanted([b, a]), `${b} ${a}`).toBe(alone[i]);
			}
		}
	});

	test("tasks the office made for itself are not the caller's request", () => {
		for (const kind of [
			"review_unverified",
			"message_approval",
			"appointment_change_notice",
		] as const)
			expect(lines({ task_kinds: [kind] })).toContain("Left no request.");
	});
});

describe("the outcome", () => {
	test.each([
		[[booked(THU_10)], "Booked Thu 10 Jan 10:00."],
		[[moved(FRI_11, "b", "old")], "Moved to Fri 11 Jan 10:00."],
		[[cancelled(THU_10)], "Cancelled the visit of Thu 10 Jan 10:00."],
		[[changeRequested(THU_10)], "Asked to change a visit."],
	])("%j", (visits, said) => {
		expect(lines({ visits })).toContain(said);
	});

	// Catches: the old time left standing beside the new one.
	test("booked then moved on one call is one line with the last time", () => {
		for (const visits of [
			[booked(THU_10, "a"), moved(FRI_11, "b", "a")],
			[
				booked(THU_10, "a"),
				moved(new Date("2030-01-14T15:00:00Z"), "b", "a"),
				moved(FRI_11, "c", "b"),
			],
		]) {
			const said = lines({ visits }).filter((l) => /10:00/.test(l));
			expect(said).toEqual(["Booked Fri 11 Jan 10:00."]);
		}
	});

	test("an older visit moved twice is one line with the last time", () => {
		const visits = [moved(THU_10, "b", "old"), moved(FRI_11, "c", "b")];
		expect(lines({ visits }).filter((l) => /10:00/.test(l))).toEqual([
			"Moved to Fri 11 Jan 10:00.",
		]);
	});

	// Catches: a cancelled visit that the owner would drive to.
	test("booked then cancelled says both", () => {
		const said = text({
			visits: [booked(THU_10, "a"), cancelled(THU_10, "a")],
		});
		expect(said).toContain("Booked Thu 10 Jan 10:00.");
		expect(said).toContain("Cancelled the visit of Thu 10 Jan 10:00.");
	});

	test("two visits are two lines", () => {
		const said = lines({ visits: [booked(THU_10, "a"), booked(FRI_11, "b")] });
		expect(said).toContain("Booked Thu 10 Jan 10:00.");
		expect(said).toContain("Booked Fri 11 Jan 10:00.");
	});

	// Catches: UTC shown as the business's time; a fixed offset.
	test.each([
		["2030-07-04T14:00:00.000Z", "Booked Thu 4 Jul 10:00."],
		["2030-01-11T03:30:00.000Z", "Booked Thu 10 Jan 22:30."],
	])("the business's own time, %s", (at, said) => {
		expect(lines({ visits: [booked(new Date(at))] })).toContain(said);
	});

	test("with no time zone no time is said", () => {
		const said = text({ visits: [booked(THU_10)], timezone: null });
		expect(said).toContain("Booked a visit (time zone not set).");
		expect(said).not.toMatch(/\d\d:\d\d|Jan/);
		for (const step of [moved(FRI_11, "b", "x"), cancelled(THU_10)])
			expect(text({ visits: [step], timezone: null })).not.toMatch(
				/\d\d:\d\d|Jan|null|undefined/,
			);
	});

	test("put through, voicemail, and a call that ended early", () => {
		expect(lines({ transferred: true })).toContain("Put through to a person.");
		expect(text()).not.toContain("Put through");
		const ended = (end_reason: string | null) => text({ call: { end_reason } });
		expect(ended("voicemail")).toContain("Went to voicemail.");
		for (const r of ["limit_reached", "provider_failure", "internal_failure"])
			expect(ended(r), r).toContain("The call ended early.");
		for (const r of ["caller_hangup", "assistant_hangup", null])
			expect(ended(r), String(r)).not.toMatch(/ended early|voicemail/i);
	});
});

describe("what is waiting", () => {
	const waiting: Over["waiting"] = {
		open_tasks: ["urgent", "callback"],
		alert: true,
		messages: 2,
		product_requests: 1,
	};
	test("in one order and in fixed words, whatever order the rows came in", () => {
		const said =
			"For you: the urgent task, call back, 2 messages to approve, 1 product request.";
		expect(last({ waiting })).toBe(said);
		expect(
			last({ waiting: { ...waiting, open_tasks: ["callback", "urgent"] } }),
		).toBe(said);
		expect(last({ waiting: { ...waiting, alert: false } })).toBe(said);
	});

	test("one is one, two are two", () => {
		expect(last({ waiting: { messages: 1, product_requests: 2 } })).toBe(
			"For you: 1 message to approve, 2 product requests.",
		);
	});

	// Catches: "nothing to do" said while an emergency nobody has acknowledged is open.
	test("an alert alone is not nothing", () => {
		expect(last({ waiting: { alert: true } })).toMatch(/^For you: /);
	});

	test("a kind the order does not know is never left out", () => {
		for (const kind of TASK_KINDS)
			expect(last({ waiting: { open_tasks: [kind] } }), kind).toMatch(
				/^For you: .{4,}\.$/,
			);
	});

	test("nothing waiting is said, and it is last in every note", () => {
		for (const over of [
			{},
			{ caller_heard: false },
			{ call: { end_reason: "voicemail" } },
			{ visits: [booked(THU_10)], transferred: true },
		] satisfies Over[])
			expect(last(over)).toBe("Nothing for you to do.");
	});
});

describe("words", () => {
	test("every task kind, end reason and lead kind has words of the owner's", () => {
		const notes: Over[] = [
			...TASK_KINDS.flatMap((kind): Over[] => [
				{ task_kinds: [kind] },
				{ waiting: { open_tasks: [kind] } },
			]),
			...CALL_END_REASONS.map((end_reason): Over => ({ call: { end_reason } })),
			...LEAD_KINDS.map((kind): Over => ({ lead_kinds: [kind] })),
			{
				visits: [
					booked(THU_10),
					moved(FRI_11, "b", "x"),
					cancelled(THU_10, "c"),
					changeRequested(THU_10, "d"),
				],
				transferred: true,
				unverified_fields: ["full_name"],
				waiting: { alert: true, messages: 3, product_requests: 1 },
			},
		];
		for (const over of notes)
			for (const line of lines(over)) {
				expect(line).not.toMatch(/undefined|null|NaN|\[object|_/);
				expect(line).not.toMatch(SNAKE_CASE);
				expect(line).toMatch(/^[A-Z].*\.$/);
				for (const b of BANNED_WORDS)
					expect(b.pattern.test(line), `${b.word}: ${line}`).toBe(false);
			}
	});

	// Catches: a stored word printed because no rule knew it (`?? value`).
	test("nothing else is readable", () => {
		const secret = "SECRET-WORDS";
		const everywhere = rec({
			details: [
				saved({ status: secret, name: "Maria", phone: "+14165550107" }),
				saved({ status: secret, committed: false, resolved_at: T1 }),
			],
			unverified_fields: [secret],
			lead_kinds: ["construction", secret as never],
			job_types: [secret],
			task_kinds: [secret as never],
			services: [secret, secret],
			visits: [
				{ ...booked(THU_10, secret, secret) },
				{ ...moved(FRI_11, `${secret}2`, secret) },
				{ ...changeRequested(THU_10, secret) },
			],
			waiting: { open_tasks: [secret as never] },
			call: { end_reason: secret },
		});
		const note = callNoteOf(everywhere);
		expect(note.state).toBe("note");
		expect(JSON.stringify(note)).not.toContain("SECRET");
	});

	// Catches: a note that changes with the moment it is built, or that changes what it was given.
	test("the same records always give the same note, and are left as they were", () => {
		const records = rec({
			details: [saved({ name: "Maria" })],
			visits: [booked(THU_10), moved(FRI_11, "b", "a")],
			waiting: { open_tasks: ["callback", "urgent"] },
		});
		const before = JSON.stringify(records);
		expect(callNoteOf(records)).toEqual(callNoteOf(records));
		expect(JSON.stringify(records)).toBe(before);
	});
});
