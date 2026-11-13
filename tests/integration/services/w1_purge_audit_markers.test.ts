// Task 8 Part F (review M-2): the call-data erasure (step 2 of the age purge) is audited
// in its own transaction, so it stays on record when step 3 fails.
// Task 8 Part G (review M-3): one definition of the blank markers; the purge does not
// re-blank a row the contact erase already blanked.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	calls,
	contacts,
	leads,
	pendingActions,
	tasks,
	toolInvocations,
} from "../../../src/db/schema.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
} from "../../support/hooked_db.js";
import { auditRows, START } from "./support.js";

const DAY = 86_400_000;
/** transcript_days 90, record_days 730. */
const NOW = new Date(START.getTime() + 800 * DAY);
const CALL_CUTOFF = new Date(NOW.getTime() - 90 * DAY);

let opened: HookedDatabase | undefined;
afterEach(async () => {
	await opened?.close();
	opened = undefined;
});

async function hookedDeps(): Promise<{ h: HookedDatabase; deps: ServiceDeps }> {
	const h = await createHookedTestDatabase();
	opened = h;
	return {
		h,
		deps: {
			db: h.db,
			clock: new ManualClock(NOW),
			ids: new SequentialIdGenerator(),
			config: parseBusinessConfig({
				retention: { transcript_days: 90, record_days: 730 },
			}),
		},
	};
}

/** One expired call with call data, and a closed old lead for step 3. No contact. */
async function seedCallData(db: ServiceDeps["db"]) {
	const [call] = await db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "t",
			providerCallId: "old-1",
			fromE164: "+14165550177",
			summary: "Quinlan asked about gutters",
			startedAt: START,
		})
		.returning();
	const callId = call?.id as string;
	await db.insert(toolInvocations).values({
		callId,
		toolCallId: "tc-1",
		toolName: "request_callback",
		args: { reason: "call Quinlan" },
		result: { status: "ok" },
		status: "ok",
	});
	await db.insert(pendingActions).values({
		callId,
		toolName: "save_caller_details",
		payload: { full_name: "Quinlan Quill" },
		payloadHash: "hash-of-quinlan",
		readBack: "Quinlan Quill, is that right?",
		issuedAfterCallerSeq: 1,
		expiresAt: START,
	});
	const [lead] = await db
		.insert(leads)
		.values({
			callId,
			kind: "construction",
			status: "lost",
			details: "Quinlan wanted gutters",
			updatedAt: START,
		})
		.returning();
	return { callId, leadId: lead?.id as string };
}

/** The messages along an error's cause chain (drizzle wraps driver errors). */
function causeMessages(error: unknown): string[] {
	const out: string[] = [];
	for (let e = error; e instanceof Error; e = e.cause) out.push(e.message);
	return out;
}

describe("the call-data erasure is audited in its own transaction (Task 8 Part F)", () => {
	test("when step 3 fails, the call_data_expired row exists and matches what was blanked", async () => {
		const { h, deps } = await hookedDeps();
		const { callId, leadId } = await seedCallData(deps.db);
		// Step 3's transaction fails at its audit insert, so all of step 3 rolls back.
		h.beforeStatement = (s) => {
			if (s.inTransaction && s.params.includes("personal_data_expired"))
				throw new Error("injected failure in step 3");
		};
		const error = await purgeExpiredPersonalData(deps, NOW).then(
			() => "resolved",
			(e: unknown) => e,
		);
		h.beforeStatement = null;
		expect(causeMessages(error)).toContain("injected failure in step 3");

		expect(await auditRows(h.db, "personal_data_expired")).toEqual([]);
		// Step 3 rolled back: the closed old lead still has its text.
		const [lead] = await h.db.select().from(leads).where(eq(leads.id, leadId));
		expect(lead?.details).toBe("Quinlan wanted gutters");

		// Step 2 committed, and its audit row says exactly what it blanked.
		const [call] = await h.db.select().from(calls).where(eq(calls.id, callId));
		expect(call?.summary).toBeNull();
		const invocations = await h.db.select().from(toolInvocations);
		expect(invocations.map((i) => i.result)).toEqual([{ expired: true }]);
		const actions = await h.db.select().from(pendingActions);
		expect(actions.map((a) => a.readBack)).toEqual(["[expired]"]);
		const audit = await auditRows(h.db, "call_data_expired");
		expect(audit).toHaveLength(1);
		expect(audit[0]?.actorType).toBe("system");
		expect(audit[0]?.data).toEqual({
			counts: { calls: 1, tool_invocations: 1, pending_actions: 1 },
			call_cutoff: CALL_CUTOFF.toISOString(),
		});
	});

	test("a normal run writes exactly one of each audit", async () => {
		const { h, deps } = await hookedDeps();
		await seedCallData(deps.db);
		const r = await purgeExpiredPersonalData(deps, NOW);
		expect(r.counts.calls).toBe(1);
		expect(await auditRows(h.db, "call_data_expired")).toHaveLength(1);
		expect(await auditRows(h.db, "personal_data_expired")).toHaveLength(1);
	});
});

describe("one definition of the blank markers (Task 8 Part G)", () => {
	test("a task the contact erase blanked keeps its title after an age purge", async () => {
		const { h, deps } = await hookedDeps();
		const [contact] = await h.db
			.insert(contacts)
			.values({
				fullName: "Rosalind Rookwood",
				phoneE164: "+14165550178",
				phoneOwnership: "caller_id",
			})
			.returning();
		const contactId = contact?.id as string;
		const [task] = await h.db
			.insert(tasks)
			.values({
				kind: "callback",
				status: "done",
				title: "Call Rosalind Rookwood back",
				body: "about the porch",
				contactId,
			})
			.returning();
		// `pnpm contact:delete` blanks it at START (the clock of the erase).
		const erased = await deleteContactData(
			{ ...deps, clock: new ManualClock(START) },
			contactId,
			"owner",
		);
		expect(erased.ok).toBe(true);
		const [blanked] = await h.db
			.select()
			.from(tasks)
			.where(eq(tasks.id, task?.id as string));
		expect(blanked?.title).toBe("Details removed (contact deleted)");

		// 800 days later the task is old and closed; the age purge must leave it as it is.
		const r = await purgeExpiredPersonalData(deps, NOW);
		expect(r.counts.tasks).toBe(0);
		const [after] = await h.db
			.select()
			.from(tasks)
			.where(eq(tasks.id, task?.id as string));
		expect(after?.title).toBe("Details removed (contact deleted)");
		expect(after?.updatedAt).toEqual(blanked?.updatedAt);
	});
});
