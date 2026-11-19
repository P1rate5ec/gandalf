// HR-3 (Low): a fallback name does not carry spoken digits. In the code-driven fallback (the
// outage path's capture), the captured name ends before the first run of TWO OR MORE consecutive
// number words, or before any digit character; a single number word inside a name is kept ("Ana
// Nine Lopez" stays). If nothing is left the name is unreadable and handled as today (no name is
// captured; the coordinator dropped describing it in the task, 2026-11-17): no contact name. The cut-off
// words are in no contact, task, audit payload or lead (nor in the spool record's captured name);
// the transcript turn keeps what was said. Proved through a real fallback session, in spool mode
// (then replayed) and with the database up and the model down.
//
// The number words are the fallback's own spoken-number parser's (`extractDigits`): a word counts
// when that parser reads it as a digit ("zero", "oh", "one" ... "nine"). "double", "triple",
// teens and tens are not counted (the coordinator's ruling, registered).
import { afterEach, describe, expect, test } from "vitest";
import { auditEvents, contacts, leads, tasks } from "../../../src/db/schema.js";
import { extractDigits } from "../../../src/receptionist/fallback_mode.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { callByProviderId } from "./w2_13r_support.js";
import {
	CANADA,
	MODEL_DOWN,
	replayUp,
	rowsOf,
	speakIn,
} from "./w2_13r4_support.js";

const DIGIT_WORDS = [
	"zero",
	"oh",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
];

interface NameCase {
	label: string;
	answer: string;
	/** The name stored; null when nothing readable is left. */
	name: string | null;
	/** Lower-case text of the cut-off part that must be stored nowhere but the transcript. */
	cut: string[];
	/** The answer also holds seven or more digits: it is read back as the number. */
	is_number: boolean;
	pin?: true;
}

const CASES: NameCase[] = [
	{
		label: "the reviewer's: a name, then five digit words",
		answer: "Ana four one one one one",
		name: "Ana",
		cut: ["four one"],
		is_number: false,
	},
	{
		label: "a lead-in, a name, then two digit words with 'oh'",
		answer: "my name is Ana Lopez oh two",
		name: "Ana Lopez",
		cut: ["oh two"],
		is_number: false,
	},
	{
		label: "a single number word inside the name",
		answer: "Ana Nine Lopez",
		name: "Ana Nine Lopez",
		cut: [],
		is_number: false,
		pin: true,
	},
	{
		label: "a single number word kept, a run of two after it cut",
		answer: "Ana Nine Lopez zero seven",
		name: "Ana Nine Lopez",
		cut: ["zero seven"],
		is_number: false,
	},
	{
		label: "a run of two inside the name ends it there",
		answer: "Ana Nine Nine Lopez",
		name: "Ana",
		cut: ["nine nine", "lopez"],
		is_number: false,
	},
	{
		label: "a digit character ends it",
		answer: "Ana 41 Lopez",
		name: "Ana",
		cut: ["lopez"],
		is_number: false,
	},
	{
		label: "a name, then the number in digit words (read back as the number)",
		answer: "Ana Lopez four one six five five five zero one eight eight",
		name: "Ana Lopez",
		cut: ["four one six"],
		is_number: true,
	},
	{
		label: "only digit words: unreadable, no name",
		answer: "four one",
		name: null,
		cut: ["four one"],
		is_number: false,
	},
];

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

/** After the name answer: the number (unless the answer was read back as one), confirmed. */
async function finishCapture(x: Harness, c: NameCase): Promise<void> {
	if (!c.is_number) {
		await speakIn(x.session, "no");
		await speakIn(x.session, "416 555 0188");
	}
	await speakIn(x.session, "yes");
	await x.session.end("caller_hangup");
}

async function contactNames(x: Harness): Promise<string[]> {
	return (await x.db.select().from(contacts)).flatMap((c) =>
		c.fullName === null ? [] : [c.fullName],
	);
}

/** Where a cut-off text was stored outside the transcript (contacts, tasks, audit, leads). */
async function storedOutsideTranscript(
	x: Harness,
	text: string,
): Promise<string[]> {
	const found: string[] = [];
	const scan = (where: string, rows: unknown[]) => {
		for (const row of rows)
			if (JSON.stringify(row).toLowerCase().includes(text))
				found.push(`${where}: ${JSON.stringify(row).slice(0, 200)}`);
	};
	scan("contact", await x.db.select().from(contacts));
	scan("task", await x.db.select().from(tasks));
	scan(
		"audit",
		(await x.db.select().from(auditEvents)).map((a) => ({
			action: a.action,
			data: a.data,
		})),
	);
	scan("lead", await x.db.select().from(leads));
	return found;
}

async function expectStored(x: Harness, c: NameCase): Promise<void> {
	const call_id = (await callByProviderId(x.db, "call-1")).id;
	expect
		.soft(await contactNames(x), "the contact's name")
		.toEqual(c.name === null ? [] : [c.name]);
	for (const text of c.cut)
		expect
			.soft(await storedOutsideTranscript(x, text), `"${text}" stored`)
			.toEqual([]);
	const said = (await rowsOf(x.db, call_id))
		.filter((r) => r.role === "caller")
		.map((r) => r.text);
	expect.soft(said, "the transcript keeps what was said").toContain(c.answer);
}

describe("HR-3: the fallback's name ends before spoken digits", () => {
	test("HR-3 precondition: the fallback's parser reads exactly these words as digits", () => {
		for (const word of DIGIT_WORDS)
			expect(extractDigits(word), word).toHaveLength(1);
		for (const word of ["Ana", "Lopez", "won", "to", "for"])
			expect(extractDigits(word), word).toBe("");
	});

	for (const c of CASES) {
		const pin = c.pin ? " (pin)" : "";
		test(`HR-3a spool mode${pin}, ${c.label}: "${c.answer}" -> ${c.name ?? "no name"}, in the record and after replay; the cut-off words are stored nowhere but the transcript`, async () => {
			const x = await openSession({ is_simulated: false, config: CANADA });
			h = x;
			x.outage.goDown();
			await collect(x.session.greet());
			await speakIn(x.session, c.answer);
			await finishCapture(x, c);
			expect(x.spool.records.length, "spooled (precondition)").toBeGreaterThan(
				0,
			);
			for (const record of x.spool.records)
				expect
					.soft(record.captured.name ?? null, "the record's captured name")
					.toBe(c.name);
			await replayUp(x);
			await expectStored(x, c);
		});

		test(`HR-3b database up, model down${pin}, ${c.label}: "${c.answer}" -> ${c.name ?? "no name"}; the cut-off words are stored nowhere but the transcript`, async () => {
			const x = await openSession({
				is_simulated: false,
				config: CANADA,
				steps: MODEL_DOWN,
			});
			h = x;
			await collect(x.session.greet());
			await speakIn(x.session, "I need a roofer");
			await speakIn(x.session, c.answer);
			await finishCapture(x, c);
			await expectStored(x, c);
		});
	}
});
