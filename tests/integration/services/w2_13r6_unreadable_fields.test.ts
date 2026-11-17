// OP-37 (regression pins, from the reviewer's sweep): a captured field that cannot be read (name,
// phone, email) whose value is NOT a full card (so the card redactor leaves it whole) is never
// copied into the callback task's title or body nor into an audit payload. The task carries only
// "<what> was given that could not be read; see the call's transcript." and none of the value's
// digits or text. Each field is tried alone, then all three together.
// Card-like digits are built at run time.
import { afterEach, describe, expect, test } from "vitest";
import { auditEvents } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { CARD_TWELVE, ListingSpool } from "./w2_13r_support.js";
import { FIRST_GROUP, ONES } from "./w2_13r2_support.js";
import { CANADA, uuid } from "./w2_13r4_support.js";
import { digitsInTasksAndAudit, tasksOf } from "./w2_13r5_support.js";

/** Eight card-like digits: not a full card, so the card redactor keeps them. */
const EIGHT = `${FIRST_GROUP}${ONES}`;

interface Field {
	key: "name" | "phone" | "email";
	what: string;
	value: string;
	digits: string;
	/** Text of the value (other than digits) that must not reach a task or an audit payload. */
	words: string[];
}

const FIELDS: Field[] = [
	{
		key: "name",
		what: "A name",
		value: `Zorbo Quillfeather ${EIGHT}`,
		digits: EIGHT,
		words: ["Zorbo", "Quillfeather"],
	},
	{
		// With a default country, twelve digits are no phone number and no raw digits are kept.
		key: "phone",
		what: "A phone number",
		value: CARD_TWELVE,
		digits: CARD_TWELVE.replace(/\D/g, ""),
		words: [],
	},
	{
		key: "email",
		what: "An email address",
		value: `zorbo${EIGHT}@@quillmail.example`,
		digits: EIGHT,
		words: ["zorbo", "quillmail"],
	},
];

const lineFor = (what: string) =>
	`${what} was given that could not be read; see the call's transcript.`;

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

async function importCaptured(
	n: number,
	captured: Record<string, string>,
): Promise<TestDeps> {
	const d = await createTestDeps(CANADA);
	deps = d;
	const report = await replaySpool(
		new ListingSpool([
			{
				spool_id: uuid(0x6370 + n),
				recorded_at: START.toISOString(),
				call: {
					provider: "testvoice",
					provider_call_id: `pc-r6-unreadable-${n}`,
					from_e164: null,
					to_e164: null,
				},
				captured,
				turns: [
					{ role: "caller", text: "please call me", row_id: uuid(0x6380 + n) },
				],
				reason: "database_unavailable",
			},
		]),
		d,
	);
	expect(report.failed).toEqual([]);
	return d;
}

/** Every task title or body and audit payload holding `word` (case ignored). */
async function wordInTasksAndAudit(
	d: TestDeps,
	word: string,
): Promise<string[]> {
	const holds = (text: string) =>
		text.toLowerCase().includes(word.toLowerCase());
	const found: string[] = [];
	for (const t of await tasksOf(d.db))
		for (const text of [t.title, t.body])
			if (holds(text)) found.push(`task: ${text}`);
	for (const a of await d.db.select().from(auditEvents))
		if (holds(JSON.stringify(a.data ?? {})))
			found.push(`audit ${a.action}: ${JSON.stringify(a.data)}`);
	return found;
}

async function expectNothingOf(d: TestDeps, field: Field): Promise<void> {
	expect(
		await digitsInTasksAndAudit(d.db, field.digits),
		`the ${field.key}'s digits`,
	).toEqual([]);
	for (const word of field.words)
		expect(
			await wordInTasksAndAudit(d, word),
			`the ${field.key}'s text`,
		).toEqual([]);
}

async function callbackBodyLines(d: TestDeps): Promise<string[]> {
	const callbacks = (await tasksOf(d.db)).filter((t) => t.kind === "callback");
	expect(callbacks, "one callback task").toHaveLength(1);
	return (callbacks[0]?.body ?? "").split("\n");
}

describe("OP-37: an unreadable captured field is named by what it was, never by its value", () => {
	FIELDS.forEach((field, i) => {
		test(`OP-37 regression pin: an unreadable ${field.key} that is not a full card: the task says "${field.what} was given that could not be read" and holds none of its digits or text`, async () => {
			const d = await importCaptured(i, { [field.key]: field.value });
			const lines = await callbackBodyLines(d);
			expect(lines.slice(1), "the lines after what happened").toEqual([
				lineFor(field.what),
			]);
			await expectNothingOf(d, field);
		});
	});

	test("OP-37 regression pin: all three unreadable at once: three lines in order, none of the values", async () => {
		const d = await importCaptured(
			3,
			Object.fromEntries(FIELDS.map((f) => [f.key, f.value])),
		);
		const lines = await callbackBodyLines(d);
		expect(lines.slice(1)).toEqual(FIELDS.map((f) => lineFor(f.what)));
		for (const field of FIELDS) await expectNothingOf(d, field);
	});
});
