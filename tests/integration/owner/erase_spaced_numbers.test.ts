// N-8 (re-check of 2026-11-25): the owner says and writes a number with spaces, dashes, dots and
// brackets, and without the country's code. Erasing the contact takes those spellings too, and
// takes no other number, price or count with them.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	contacts,
	factProposals,
	ownerAgentEvents,
	ownerAgentSchedules,
	unansweredQuestions,
} from "../../../src/db/schema.js";
import { recordEvent } from "../../../src/services/owner/agent_events.js";
import { addReminder } from "../../../src/services/owner/agent_schedules.js";
import { proposeFact } from "../../../src/services/owner_day/facts.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { DELETED } from "../../../src/services/retention_markers.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
});
afterEach(() => deps.close());

const ANN = { phoneE164: "+14165550123" };

/** The reminders of these that are left once the contact is erased. */
async function kept(
	contact: Partial<typeof contacts.$inferInsert>,
	texts: readonly string[],
): Promise<string[]> {
	const id = deps.ids.uuid();
	await deps.db.insert(contacts).values({ id, ...contact });
	const at = new Date(deps.clock.now().getTime() + 3_600_000);
	const stored = new Map<string, string>();
	for (const text of texts) {
		const made = await addReminder(deps, { text, at });
		if (!made.ok) throw new Error(made.error.code);
		stored.set(made.value.schedule_id, text);
	}
	expect((await deleteContactData(deps, id, "admin")).ok).toBe(true);
	// By record, not by text: what is stored may be cleaned (a hard space, a long dash).
	const gone = new Set(
		(await deps.db.select().from(ownerAgentSchedules))
			.filter((r) => r.text === DELETED)
			.map((r) => r.id),
	);
	await deps.db.delete(ownerAgentSchedules);
	return [...stored].flatMap(([key, text]) => (gone.has(key) ? [] : [text]));
}

describe("a number of the contact's, however it is written", () => {
	test("with spaces, dashes, dots, brackets or nothing between the digits", async () => {
		expect(
			await kept(ANN, [
				"call back at 416 555 0123",
				"call 416-555-0123 today",
				"call (416) 555-0123.",
				"call 416.555.0123",
				"call 416/555-0123",
				"call 416, 555, 0123",
				"call 416 - 555 - 0123",
				"call 416 555 0123",
				"call 416–555–0123",
				"call 4165550123",
				"call 416 555 01 23 about the stairs",
				"4 1 6 5 5 5 0 1 2 3 is the number",
			]),
		).toEqual([]);
	});

	test("with the country's code, in any of its spellings", async () => {
		expect(
			await kept(ANN, [
				"call +1 416 555 0123",
				"call +1 (416) 555-0123",
				"call 1-416-555-0123",
				"call 14165550123",
				"call +1.416.555.0123",
			]),
		).toEqual([]);
	});

	test("said in words", async () => {
		expect(
			await kept(ANN, [
				"call four one six five five five zero one two three",
				"call four one six, five five five, oh one two three",
				"call Four-One-Six 555 0123",
			]),
		).toEqual([]);
	});

	test("another country's number, and one known only as it was given", async () => {
		expect(
			await kept({ phoneE164: "+442079460123" }, [
				"call +44 20 7946 0123",
				"call +44 (20) 7946-0123",
			]),
		).toEqual([]);
		expect(
			await kept({ phoneRaw: "416 555 0177" }, [
				"call 416-555-0177",
				"call 4165550177",
				"call 416 555 0177",
			]),
		).toEqual([]);
	});
});

describe("what is not the contact's number stays", () => {
	const ELSE = [
		// Another number, a longer one, a shorter one, another country's.
		"call 416 555 0124",
		"call 647 555 0123",
		"call +1 416 555 01234",
		"permit 24165550123",
		"permit 416555012",
		"call +52 416 555 0123",
		"call five one six five five five zero one two three",
		// Prices, dates, sizes and counts.
		"the deck is $4,165.55 and the job is 0123",
		"quotes: $416, $555 and $123",
		"416 planks, 555 screws, 0123 is the gate code",
		"cut it 416 x 555 x 123",
		"from 416 to 555 by 01:23",
		"order 416-555 of 2030-01-23",
		"four one six is the unit, five five five the door",
	];
	test("with a stored number", async () => {
		expect(await kept(ANN, ELSE)).toEqual(ELSE);
	});
	test("with a number known only as it was given", async () => {
		expect(await kept({ phoneRaw: "(416) 555-0123" }, ELSE)).toEqual(ELSE);
	});
	test("a number of fewer than seven digits is looked for nowhere", async () => {
		const texts = ["buy 5 5 5 screws", "pay 555-12"];
		expect(await kept({ phoneRaw: "555 12" }, texts)).toEqual(texts);
	});
});

test("in a proposed fact, a spoken line and an unanswered question as well", async () => {
	const id = deps.ids.uuid();
	await deps.db.insert(contacts).values({ id, ...ANN });
	for (const [path, answer] of [
		["topics.note", "Ring Ann on\n416-555-0123."],
		["topics.other", "Ring the desk on 416-555-0199."],
	] as const)
		await proposeFact(deps, {
			path,
			value: { answer },
			words: "put that down",
			source: "assistant",
		});
	for (const speak of [
		"Reminder: call (416) 555 0123",
		"Reminder: call (416) 555 0199",
	])
		await recordEvent(deps.db, deps, { kind: "reminder", speak });
	const now = deps.clock.now();
	for (const label of ["reach 416 555 0123", "reach 416 555 0199"])
		await deps.db.insert(unansweredQuestions).values({
			id: deps.ids.uuid(),
			kind: "service",
			dedupeKey: label,
			label,
			firstAt: now,
			lastAt: now,
		});
	expect((await deleteContactData(deps, id, "admin")).ok).toBe(true);
	const proposals = await deps.db.select().from(factProposals);
	expect(proposals.map((p) => [p.path, p.state]).sort()).toEqual([
		["topics.note", "declined"],
		["topics.other", "proposed"],
	]);
	const rest = JSON.stringify([
		proposals,
		await deps.db.select().from(ownerAgentEvents),
		await deps.db.select().from(unansweredQuestions),
	]);
	expect(rest).not.toContain("0123");
	expect(rest.match(/0199/g)?.length).toBeGreaterThanOrEqual(4);
});
