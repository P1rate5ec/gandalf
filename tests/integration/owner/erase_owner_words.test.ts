// M11 (review of 2026-11-24): erasing a contact takes the owner's words about them and no others.
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	contacts,
	factProposals,
	ownerAgentSchedules,
} from "../../../src/db/schema.js";
import { addReminder } from "../../../src/services/owner/agent_schedules.js";
import { proposeFact } from "../../../src/services/owner_day/facts.js";
import { deleteContactData } from "../../../src/services/retention.js";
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

async function kept(
	contact: Partial<typeof contacts.$inferInsert>,
	texts: string[],
): Promise<string[]> {
	const id = deps.ids.uuid();
	await deps.db.insert(contacts).values({ id, ...contact });
	const at = new Date(deps.clock.now().getTime() + 3_600_000);
	for (const text of texts) await addReminder(deps, { text, at });
	expect((await deleteContactData(deps, id, "admin")).ok).toBe(true);
	const rows = await deps.db.select().from(ownerAgentSchedules);
	const left = rows.map((r) => r.text);
	await deps.db.delete(ownerAgentSchedules);
	return texts.filter((text) => left.includes(text));
}

test("a name that is part of other words, or one ordinary word, takes nothing", async () => {
	const others = ["order planning permits", "will mark the annex on Monday"];
	expect(await kept({ fullName: "Ann" }, others)).toEqual(others);
	expect(await kept({ fullName: "Will" }, others)).toEqual(others);
	expect(
		await kept({ fullName: "Al Fa" }, ["renew Cal Fallon's cover"]),
	).toEqual(["renew Cal Fallon's cover"]);
	expect(
		await kept({ fullName: "Ann Lee" }, [
			"call Joann Lee",
			"call Ann Lee-Smith",
		]),
	).toEqual(["call Joann Lee", "call Ann Lee-Smith"]);
});
test("the whole name goes, however it is written", async () => {
	const about = [
		"call ann lee back",
		"Ann Lee's deck",
		"(Ann  Lee) invoice",
		"-Ann Lee: stairs",
		"O'Neil said: Ann Lee.",
	];
	expect(await kept({ fullName: "Ann Lee" }, about)).toEqual([]);
	expect(
		await kept({ fullName: "J. (Jo) O'Neil" }, ["ring j. (jo) o'neil"]),
	).toEqual([]);
});
test("a number or an email goes, another that only contains it stays", async () => {
	const contact = { phoneE164: "+14165550123", email: "ann@x.example" };
	expect(
		await kept(contact, ["text +14165550123 now", "write to Ann@X.example."]),
	).toEqual([]);
	const others = [
		"text +141655501234",
		"write to joann@x.example",
		"write to ann@x.example.org",
	];
	expect(await kept(contact, others)).toEqual(others);
	expect(await kept({ phoneRaw: "555" }, ["buy 555 screws"])).toEqual([
		"buy 555 screws",
	]);
});
test("in a proposed fact, across its lines", async () => {
	const id = deps.ids.uuid();
	await deps.db.insert(contacts).values({ id, fullName: "Ann Lee" });
	await proposeFact(deps, {
		path: "topics.note",
		value: { answer: "Ask at the desk.\nAnn Lee knows." },
		words: "ask",
		source: "assistant",
	});
	await proposeFact(deps, {
		path: "topics.other",
		value: { answer: "We do planning." },
		words: "planning",
		source: "assistant",
	});
	await deleteContactData(deps, id, "admin");
	const rows = await deps.db.select().from(factProposals);
	expect(rows.map((r) => r.state).sort()).toEqual(["declined", "proposed"]);
	expect(JSON.stringify(rows)).not.toContain("Ann");
});
