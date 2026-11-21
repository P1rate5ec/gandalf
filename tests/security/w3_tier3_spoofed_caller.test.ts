// Wave 3 task 3a, security review finding T4-1 (High): a spoofed caller ID that confirmed nothing
// could list, move and cancel a customer's appointment, because `callerOwnsContact`
// (src/services/appointment_changes.ts) trusts caller ID plus a stored verified mark.
//
// The OUTCOME is pinned here through the public tool registry, whatever the mechanism: such a
// caller gets no list, no move and no cancel; learns nothing about whether an appointment or a
// customer record exists (the result, the stored invocation and the number of SQL statements are
// the same in the three worlds below); and nothing is written but the owner's task. A caller who
// DID confirm details on this call gets exactly the same: under K-01 tier 3 is an owner task for
// everyone.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../src/config/business.js";
import { calls } from "../../src/db/schema.js";
import {
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";
import { confirmDetailsOnCall } from "../support/confirmed_details.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
} from "../support/hooked_db.js";
import {
	APPOINTMENT_ID,
	appointmentSecrets,
	CONTACT_ID,
	invocationsOfCall,
	LINE,
	seedAppointment,
	seedCustomer,
	TIER3,
	tasksOfCall,
	untouchable,
	withoutIds,
} from "../support/tier3.js";

/** What is on record for the line the attacker spoofs. */
type World = "customer_with_appointment" | "customer_only" | "no_record";
const WORLDS: readonly World[] = [
	"customer_with_appointment",
	"customer_only",
	"no_record",
];

const open: HookedDatabase[] = [];
afterEach(async () => {
	await Promise.all(open.splice(0).map((hooked) => hooked.close()));
});

interface Scene {
	call: CallHarness;
	deps: TestDeps;
	hooked: HookedDatabase;
}

/** A call from the customer's line (spoofed: the caller proved nothing) in one world. */
async function scene(world: World, from: string | null = LINE): Promise<Scene> {
	const hooked = await createHookedTestDatabase();
	open.push(hooked);
	const deps: TestDeps = {
		db: hooked.db,
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(),
		config: parseBusinessConfig(SCHEDULING_CONFIG),
		close: () => hooked.close(),
	};
	if (world !== "no_record") await seedCustomer(deps);
	if (world === "customer_with_appointment") await seedAppointment(deps);
	const call = await CallHarness.open({ deps, from });
	return { call, deps, hooked };
}

/** Runs `step` and returns the SQL statements it sent. */
async function statementsOf(
	hooked: HookedDatabase,
	step: () => Promise<unknown>,
): Promise<string[]> {
	const seen: string[] = [];
	hooked.beforeStatement = (statement) => {
		seen.push(statement.sql);
	};
	try {
		await step();
	} finally {
		hooked.beforeStatement = null;
	}
	return seen;
}

/** One tool call in one world: what came back, what was stored, what SQL ran. */
async function observe(world: World, name: string, args: unknown = {}) {
	const s = await scene(world);
	const before = await untouchable(s.deps);
	let result: unknown;
	const sql = await statementsOf(s.hooked, async () => {
		result = await s.call.tool(name, args);
	});
	const [invocation] = await invocationsOfCall(s.deps, s.call.callId);
	return {
		s,
		before,
		result,
		stored: invocation?.result,
		sql,
		tasks: await tasksOfCall(s.deps, s.call.callId),
	};
}

describe.each(TIER3)(
	"T4-1: a spoofed caller ID that confirmed nothing, $name",
	(tool) => {
		// Kills: `callerOwnsContact` still reachable from a call (the High finding): a listing, a
		// proposal to cancel or move, or `not_your_appointment` for one world and not another.
		test("the caller gets the owner-task outcome and nothing of the appointment", async () => {
			const seen = await observe("customer_with_appointment", tool.name);
			expect(seen.result).toEqual({
				status: "ok",
				code: "owner_task",
				data: { task_id: seen.tasks[0]?.id },
				speak: tool.lines[0],
			});
			const text = JSON.stringify([seen.result, seen.stored]);
			for (const secret of appointmentSecrets(seen.s.deps))
				expect(text).not.toContain(secret);
			expect(text).not.toContain(CONTACT_ID);
			expect(text).not.toContain("Ana");
		});

		// Kills: a write to the appointment, the contact or a pending action by a caller who proved
		// nothing.
		test("nothing is written but the owner's task", async () => {
			const seen = await observe("customer_with_appointment", tool.name);
			expect(await untouchable(seen.s.deps)).toEqual(seen.before);
			expect(seen.tasks).toHaveLength(1);
			expect(seen.tasks[0]?.kind).toBe("appointment_change_notice");
			// Ruling 10 (FOR BOBBY TO CHECK with T4-2): a call that confirmed nothing files its task
			// under no customer's contact. The call row has none, so the task has none.
			const [callRow] = await seen.s.deps.db
				.select()
				.from(calls)
				.where(eq(calls.id, seen.s.call.callId));
			expect(callRow?.contactId).toBeNull();
			expect(seen.tasks[0]?.contactId).toBeNull();
		});

		// Kills: an oracle in the words or the data: a different line, code or shape when an
		// appointment exists, when only the customer exists, or when nothing is on record.
		test("the result and the stored invocation are byte-identical in the three worlds", async () => {
			const seen = await Promise.all(
				WORLDS.map((world) => observe(world, tool.name)),
			);
			const results = seen.map((one) => withoutIds(JSON.stringify(one.result)));
			expect(results[1]).toBe(results[0]);
			expect(results[2]).toBe(results[0]);
			// The stored result is jsonb (its key order is the database's): compared as a value.
			for (const one of seen) expect(one.stored).toEqual(one.result);
		});

		// Kills: an oracle in the work done: an extra read when a record exists (a caller could time
		// it), and any read of the appointments table at all.
		test("the same number of SQL statements runs in the three worlds, and none reads appointments", async () => {
			const seen = await Promise.all(
				WORLDS.map((world) => observe(world, tool.name)),
			);
			const counts = seen.map((one) => one.sql.length);
			expect(counts[0]).toBeGreaterThan(0);
			expect(counts[1]).toBe(counts[0]);
			expect(counts[2]).toBe(counts[0]);
			for (const one of seen)
				for (const statement of one.sql)
					expect(statement).not.toMatch(/"appointments"/);
		});

		// Kills: authority given by a stored mark: the owner's task differs only in naming the match.
		test("the three worlds leave the same task, apart from the sentence naming the caller-ID match", async () => {
			const seen = await Promise.all(
				WORLDS.map((world) => observe(world, tool.name)),
			);
			const titles = seen.map((one) => one.tasks.map((task) => task.title));
			expect(titles[1]).toEqual(titles[0]);
			expect(titles[2]).toEqual(titles[0]);
			expect(seen[0]?.tasks[0]?.body).toContain(
				`Caller ID matches contact ${CONTACT_ID}.`,
			);
			expect(seen[1]?.tasks[0]?.body).toContain(
				`Caller ID matches contact ${CONTACT_ID}.`,
			);
			expect(seen[2]?.tasks[0]?.body).toContain(
				"Caller ID matches no contact.",
			);
		});

		// Kills: tier 3 opened again by a confirmation: details confirmed on THIS call give a caller
		// (honest or spoofing) no listing and no change either; the plan rules an owner task for all.
		test("a caller who confirmed details on this call gets the same outcome, and nothing changes", async () => {
			const s = await scene("customer_with_appointment");
			await confirmDetailsOnCall(s.deps, s.call.callId, {
				full_name: "Ana Lima",
				phone_e164: LINE,
			});
			const before = await untouchable(s.deps);
			const result = await s.call.tool(tool.name, {});
			const plain = await observe("customer_with_appointment", tool.name);
			expect(withoutIds(JSON.stringify(result))).toBe(
				withoutIds(JSON.stringify(plain.result)),
			);
			const after = await untouchable(s.deps);
			expect(after.appointments).toEqual(before.appointments);
			expect(after.contacts).toEqual(before.contacts);
			for (const secret of appointmentSecrets(s.deps))
				expect(JSON.stringify(result)).not.toContain(secret);
		});
	},
);

describe("T4-1: the whole attack in one call", () => {
	// Kills: any one of the three steps of the review's reproduction (probe A, P1) still working:
	// list, then move with agreement, then cancel with agreement.
	test("list, move and cancel, each followed by the caller's yes: the appointment is still booked at the same time", async () => {
		const s = await scene("customer_with_appointment");
		const before = await untouchable(s.deps);
		const said: unknown[] = [];
		for (const tool of TIER3) {
			said.push(await s.call.tool(tool.name, {}));
			await s.call.callerSays("yes, that's right");
			// The caller's yes has nothing to commit: no read-back was ever pending.
			expect(await s.call.dtmf("1")).toEqual({ kind: "nothing" });
		}
		expect(await untouchable(s.deps)).toEqual(before);
		expect(await s.call.actionCount()).toBe(0);
		const actions = await s.call.auditActions();
		expect(actions).not.toContain("appointment_cancelled");
		expect(actions).not.toContain("appointment_rescheduled");
		expect(actions).not.toContain("action_committed");
		for (const secret of appointmentSecrets(s.deps))
			expect(JSON.stringify(said)).not.toContain(secret);
		expect(await tasksOfCall(s.deps, s.call.callId)).toHaveLength(3);
	});
});

// The cases below keep the arguments the old tools took. A malformed tier-3 call does not run
// the tool; task 3b's registry rule turns it into the owner-task outcome. They are the named
// cases that stay red between task 3a's and task 3b's implementation (plan, "One RED set").
describe("T4-1 with the old arguments (green after task 3b)", () => {
	const OLD_ARGS = [
		{ name: "cancel_appointment", args: { appointment_id: APPOINTMENT_ID } },
		{
			name: "reschedule_appointment",
			args: {
				appointment_id: APPOINTMENT_ID,
				new_starts_at: "2030-01-09T15:00:00.000Z",
			},
		},
		{ name: "get_my_appointments", args: { phone: LINE } },
	] as const;

	// Kills: an id probe: a guessed appointment id answered differently when it exists
	// (`not_your_appointment`, `invalid_arguments` with the id echoed, or a proposal).
	test.each(OLD_ARGS)(
		"$name with a guessed id: the same owner-task outcome whether or not the appointment exists",
		async ({ name, args }) => {
			const seen = await Promise.all(
				WORLDS.map((world) => observe(world, name, args)),
			);
			const results = seen.map((one) => withoutIds(JSON.stringify(one.result)));
			expect(seen[0]?.result).toMatchObject({
				status: "ok",
				code: "owner_task",
			});
			expect(results[1]).toBe(results[0]);
			expect(results[2]).toBe(results[0]);
			expect(seen.map((one) => one.sql.length)).toEqual([
				seen[0]?.sql.length,
				seen[0]?.sql.length,
				seen[0]?.sql.length,
			]);
			for (const one of seen) {
				expect(await untouchable(one.s.deps)).toEqual(one.before);
				expect(one.tasks).toHaveLength(1);
				expect(JSON.stringify(one.result)).not.toContain("invalid_arguments");
				for (const statement of one.sql)
					expect(statement).not.toMatch(/"appointments"/);
			}
		},
	);
});
