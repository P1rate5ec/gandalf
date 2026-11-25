// M-3 and M-4 (security review of lane rest, 2026-11-25): an erase takes the contact's number and
// not one of another country that ends in the same digits; and it takes it whatever word follows.
// Ruling of 2026-11-25: a text that holds exactly the person's own digits may go as well.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { contacts, ownerAgentSchedules } from "../../../src/db/schema.js";
import { addReminder } from "../../../src/services/owner/agent_schedules.js";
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
	const gone = new Set(
		(await deps.db.select().from(ownerAgentSchedules))
			.filter((r) => r.text === DELETED)
			.map((r) => r.id),
	);
	await deps.db.delete(ownerAgentSchedules);
	return [...stored].flatMap(([key, text]) => (gone.has(key) ? [] : [text]));
}

describe("M-3: a number of another country stays", () => {
	const ABROAD = [
		"call 0052 416 555 0123",
		"call 0052 4165550123",
		"call 011 52 416 555 0123",
		"call 011-52-416-555-0123",
		"call +52 416 555 0123",
		"call +52 1 416 555 0123",
		"call +52 (1) 416 555 0123",
		"call +52 1 (416) 555-0123",
		"call +52-1-416-555-0123",
		"call 0052 1 416 555 0123",
		"call 00 52 416 555 0123",
		"call +5214165550123",
	];
	test("however its country's code is written", async () => {
		expect(await kept(ANN, ABROAD)).toEqual(ABROAD);
	});
	test("for a contact whose number is known only as it was given", async () => {
		expect(await kept({ phoneRaw: "416 555 0123" }, ABROAD)).toEqual(ABROAD);
	});
	test("for a contact outside North America", async () => {
		const others = ["call +33 20 7946 0123", "call 0033 20 7946 0123"];
		expect(await kept({ phoneE164: "+442079460123" }, others)).toEqual(others);
	});

	test("control: the contact's own, with their own country's code, goes", async () => {
		expect(
			await kept(ANN, [
				"call +1 416 555 0123",
				"call +1 (416) 555-0123",
				"call +1-416-555-0123",
				"call 001 416 555 0123",
				"call 011 1 416 555 0123",
				"call 1 416 555 0123",
				"call 416 555 0123",
			]),
		).toEqual([]);
		expect(
			await kept({ phoneE164: "+442079460123" }, [
				"call +44 20 7946 0123",
				"call 0044 20 7946 0123",
				"call 011 44 20 7946 0123",
				"call +44 (0)20 7946 0123",
				"call 020 7946 0123",
			]),
		).toEqual([]);
		expect(
			await kept({ phoneE164: "+525512345678" }, [
				"call +52 55 1234 5678",
				"call 0052 55 1234 5678",
				"call 011 52 55 1234 5678",
			]),
		).toEqual([]);
	});
	test("a person abroad and the contact in one text: the contact's number still takes it", async () => {
		expect(
			await kept(ANN, ["call 0052 416 555 0123, then Ann at 416 555 0123"]),
		).toEqual([]);
	});
});

describe("M-4: the contact's number goes whatever word follows it", () => {
	test("a word that begins like a unit of money", async () => {
		expect(
			await kept(ANN, [
				"416 555 0123 Bucks County",
				"416 555 0123 Cadillac job",
				"Ann 416 555 0123 cad drawings",
				"call 416-555-0123 Dollarama job",
				"call 416 555 0123 Dollar Road",
				"call (416) 555-0123 USDA office",
				"call 4165550123 Buckshot Lane",
				"call +1 416 555 0123 Centsless Ave",
				"call 416 555 0123, percentage to agree",
				"416 555 0123\nBucks County",
				"call four one six five five five zero one two three Bucks County",
			]),
		).toEqual([]);
	});
	test("for a contact whose number is known only as it was given", async () => {
		expect(
			await kept({ phoneRaw: "416 555 0123" }, [
				"416 555 0123 Bucks County",
				"Ann 416 555 0123 cad drawings",
			]),
		).toEqual([]);
	});
	test("control: another number with the same word after it stays", async () => {
		const others = ["416 555 0124 Bucks County", "647 555 0123 cad drawings"];
		expect(await kept(ANN, others)).toEqual(others);
	});
});
