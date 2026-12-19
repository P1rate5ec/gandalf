// Lane leadintake (D-188, FL-404/FL-405): a call screened as spam keeps its records, but its lead
// and tasks leave the owner's lists and reports, and it is never texted back. An urgent call is
// never treated as spam, whatever its column says.
import { afterEach, describe, expect, test } from "vitest";
import { calls, contacts, leads, tasks } from "../../../src/db/schema.js";
import { createDueControl } from "../../../src/services/follow_ups/due_control.js";
import {
	listLeadRows,
	listTaskRows,
} from "../../../src/services/inspection.js";
import { ownerReport } from "../../../src/services/reports/report.js";
import { addCall } from "../follow_ups/records.js";
import {
	CONFIG,
	contactWith,
	outbox,
	type World,
} from "../follow_ups/support.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../services/support.js";

let deps: TestDeps;
afterEach(async () => {
	await deps?.close();
});

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

async function callWith(
	values: Partial<typeof calls.$inferInsert>,
): Promise<string> {
	const id = uuid();
	await deps.db.insert(calls).values({
		id,
		direction: "inbound",
		provider: "sim",
		providerCallId: id,
		fromE164: "+14165550199",
		startedAt: START,
		endedAt: START,
		...values,
	});
	await deps.db.insert(leads).values({
		id: uuid(),
		callId: id,
		kind: "general",
		source: "phone",
		createdAt: START,
		updatedAt: START,
	});
	await deps.db.insert(tasks).values({
		id: uuid(),
		kind: "follow_up",
		title: "Review",
		callId: id,
		createdAt: START,
		updatedAt: START,
	});
	return id;
}

describe("lists and reports", () => {
	test("a spam call's lead and task are left out; an urgent one is always shown; nothing is deleted", async () => {
		deps = await createTestDeps({ ...SCHEDULING_CONFIG });
		deps.clock.set(START);
		const spam = await callWith({ spamReason: "spam_phrase" });
		const urgent = await callWith({
			spamReason: "blocked_number",
			urgent: true,
		});
		const plain = await callWith({});
		const shown = (await listLeadRows(deps)).map((l) => l.call_id).sort();
		expect(shown).toEqual([urgent, plain].sort());
		const shownTasks = (await listTaskRows(deps)).map((t) => t.call_id).sort();
		expect(shownTasks).toEqual([urgent, plain].sort());
		expect(await deps.db.select().from(leads)).toHaveLength(3);
		expect(shown).not.toContain(spam);
	});

	test("the report leaves spam calls' leads out and counts email leads by marketplace", async () => {
		deps = await createTestDeps({ ...SCHEDULING_CONFIG });
		deps.clock.set(START);
		await callWith({ spamReason: "repeat_caller" });
		await callWith({});
		const contact = uuid();
		await deps.db.insert(contacts).values({ id: contact, fullName: "Dana" });
		for (const source of ["homestars", "homestars", "angi"] as const)
			await deps.db.insert(leads).values({
				id: uuid(),
				contactId: contact,
				kind: "general",
				source,
				createdAt: START,
				updatedAt: START,
			});
		const got = await ownerReport(deps, "week", 1);
		if (!got.ok) throw new Error("no report");
		const now = got.report.rows.at(-1);
		expect(now?.leads.total).toBe(4);
		expect(now?.leads.phone).toBe(1);
		expect(now?.leads.sources).toEqual([
			{ source: "homestars", count: 2 },
			{ source: "angi", count: 1 },
		]);
	});
});

describe("missed-call text-back", () => {
	const world = () =>
		({
			deps,
			advance: (ms: number) => deps.clock.advance(ms),
			now: () => deps.clock.now(),
		}) as World;

	test.each([
		[null, 1],
		["spam_phrase", 0],
	] as const)(
		"a call with spam reason %s gets %i texts",
		async (reason, texts) => {
			deps = await createTestDeps(CONFIG);
			const control = createDueControl(deps);
			await control.turn(1, true);
			const contact = await contactWith(world(), "transactional");
			await addCall(world(), {
				fromE164: contact.phone,
				endReason: "caller_hangup",
				spamReason: reason,
			});
			control.advance(10);
			await control.run();
			expect(await outbox(world())).toHaveLength(texts);
		},
	);
});
