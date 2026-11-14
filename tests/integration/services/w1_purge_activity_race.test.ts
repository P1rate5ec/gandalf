// Task 8 Part B (review I-2): the age purge re-checks a contact's activity inside the
// erase's own transaction, and every UPDATE of the erase is limited to rows older than
// the cutoff. A call or appointment that arrives between the snapshot and the erase
// must never lose the lead, its fields or its callback number (invariant 7, Review
// Focus 4).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { runRetentionPurge } from "../../../src/cli/retention_purge.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	appointments,
	calls,
	callTurns,
	contacts,
	leads,
} from "../../../src/db/schema.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import {
	type AgeEraseResult,
	eraseInactiveContact,
} from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
	type Run,
} from "../../support/hooked_db.js";
import { expectPresent } from "../../support/narrow.js";
import { MemorySpool } from "../cli/spool_memory.js";
import { capture } from "../cli/support.js";
import { START } from "./support.js";

const DAY = 86_400_000;
const NUMBER = "+14165550142";
const NOW = new Date(START.getTime() + 800 * DAY);
/** record_days 730: the contact's own call at START is 800 days old. */
const CUTOFF = new Date(NOW.getTime() - 730 * DAY);
const RECENT = new Date(NOW.getTime() - DAY).toISOString();

let opened: HookedDatabase[] = [];
afterEach(async () => {
	for (const h of opened) await h.close();
	opened = [];
});

async function hookedDeps(): Promise<{ h: HookedDatabase; deps: ServiceDeps }> {
	const h = await createHookedTestDatabase();
	opened.push(h);
	const deps: ServiceDeps = {
		db: h.db,
		clock: new ManualClock(NOW),
		ids: new SequentialIdGenerator(),
		config: parseBusinessConfig({
			retention: { transcript_days: 90, record_days: 730 },
		}),
	};
	return { h, deps };
}

/** An inactive contact on its own line, its one old call (with a turn) and a closed old lead. */
async function seedInactive(db: ServiceDeps["db"]) {
	const [contact] = await db
		.insert(contacts)
		.values({
			fullName: "Odessa Idlewood",
			phoneE164: NUMBER,
			phoneOwnership: "caller_id",
			createdAt: START,
			updatedAt: START,
		})
		.returning();
	const contactId = contact?.id as string;
	const [call] = await db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "t",
			providerCallId: "old-1",
			fromE164: NUMBER,
			contactId,
			summary: "Odessa asked about a fence",
			startedAt: START,
		})
		.returning();
	const oldCallId = call?.id as string;
	await db.insert(callTurns).values({
		callId: oldCallId,
		seq: 1,
		role: "caller",
		kind: "speech",
		text: "Odessa here about a fence",
	});
	await db.insert(leads).values({
		contactId,
		callId: oldCallId,
		kind: "construction",
		status: "lost",
		details: "Odessa wanted a fence",
		createdAt: START,
		updatedAt: START,
	});
	return { contactId, oldCallId };
}

/** A new call from the contact's number (no contact_id) with an open lead: a concurrent write. */
async function insertRecentCallWithLead(run: Run) {
	const [call] = await run(
		`insert into calls (direction, provider, provider_call_id, from_e164, summary, started_at)
		 values ('inbound', 't', 'new-1', $1, 'Odessa called again', $2) returning *`,
		[NUMBER, RECENT],
	);
	const callId = String(call?.id);
	const [turn] = await run(
		`insert into call_turns (call_id, seq, role, kind, text, created_at)
		 values ($1, 1, 'caller', 'speech', 'I want the fence after all', $2) returning *`,
		[callId, RECENT],
	);
	const [lead] = await run(
		`insert into leads (call_id, kind, status, job_type, details, location_text, created_at, updated_at)
		 values ($1, 'construction', 'new', 'fence', 'Odessa wants a cedar fence', 'back yard', $2, $2) returning *`,
		[callId, RECENT],
	);
	const [task] = await run(
		`insert into tasks (kind, status, title, body, call_id, created_at, updated_at)
		 values ('callback', 'open', 'Call Odessa back', 'about the fence', $1, $2, $2) returning *`,
		[callId, RECENT],
	);
	return {
		callId,
		rows: {
			calls: call,
			call_turns: turn,
			leads: lead,
			tasks: task,
		} as Record<string, Record<string, unknown> | undefined>,
	};
}

async function contactRow(deps: ServiceDeps, id: string) {
	return (await deps.db.select().from(contacts).where(eq(contacts.id, id)))[0];
}

describe("the age purge re-checks activity inside the erase (Task 8 Part B)", () => {
	test("a call from the contact's number that arrives after the snapshot keeps the contact, its lead and its number", async () => {
		const { h, deps } = await hookedDeps();
		const { contactId } = await seedInactive(deps.db);
		let newCallId: string | undefined;
		// The purge's first statement after the snapshot is the erase's transaction.
		h.beforeTransaction = async (run) => {
			if (newCallId !== undefined) return;
			newCallId = (await insertRecentCallWithLead(run)).callId;
		};
		const r = await purgeExpiredPersonalData(deps, NOW);
		expect(newCallId).toBeDefined();
		expect((await contactRow(deps, contactId))?.deletedAt).toBeNull();
		expect((await contactRow(deps, contactId))?.fullName).toBe(
			"Odessa Idlewood",
		);
		const [newCall] = await deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, newCallId as string));
		expect(newCall?.fromE164).toBe(NUMBER);
		const [lead] = await deps.db
			.select()
			.from(leads)
			.where(eq(leads.callId, newCallId as string));
		expect(lead).toMatchObject({
			jobType: "fence",
			details: "Odessa wants a cedar fence",
		});
		expect(r.skipped.became_active).toBe(1);
		expect(r.counts.contacts).toBe(0);
	});

	test("an appointment booked after the snapshot keeps the contact", async () => {
		const { h, deps } = await hookedDeps();
		const { contactId } = await seedInactive(deps.db);
		let booked = false;
		h.beforeTransaction = async (run) => {
			if (booked) return;
			booked = true;
			await run(
				`insert into appointments (contact_id, resource_id, starts_at, ends_at, status, purpose)
				 values ($1, 'estimator', $2, $3, 'booked', 'fence estimate for Odessa')`,
				[
					contactId,
					new Date(NOW.getTime() + DAY).toISOString(),
					new Date(NOW.getTime() + DAY + 3_600_000).toISOString(),
				],
			);
		};
		const r = await purgeExpiredPersonalData(deps, NOW);
		expect(booked).toBe(true);
		expect((await contactRow(deps, contactId))?.deletedAt).toBeNull();
		const [appointment] = await deps.db
			.select()
			.from(appointments)
			.where(eq(appointments.contactId, contactId));
		expect(appointment?.purpose).toBe("fence estimate for Odessa");
		expect(r.skipped.became_active).toBe(1);
		expect(r.counts.contacts).toBe(0);
	});

	test("control: with nothing injected the inactive contact is erased exactly as before", async () => {
		const { h, deps } = await hookedDeps();
		const { contactId, oldCallId } = await seedInactive(deps.db);
		let transactions = 0;
		h.beforeTransaction = () => {
			transactions++;
		};
		const r = await purgeExpiredPersonalData(deps, NOW);
		expect(transactions).toBeGreaterThan(0);
		expect(r.counts).toEqual({
			calls: 0,
			tool_invocations: 0,
			pending_actions: 0,
			contacts: 1,
			call_numbers: 0,
			leads: 0,
			tasks: 0,
			appointments: 0,
			product_requests: 0,
			outbound_messages: 0,
		});
		expect(r.skipped).toMatchObject({
			contacts_with_open_work: 0,
			not_terminal: 0,
			kept_contact: 0,
		});
		expect(r.skipped.became_active ?? 0).toBe(0);
		expect(
			expectPresent(await contactRow(deps, contactId)).deletedAt,
		).not.toBeNull();
		const [oldCall] = await deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, oldCallId));
		expect(oldCall?.fromE164).toBeNull();
		expect((await deps.db.select().from(leads))[0]?.details).toBeNull();
	});

	test("through retention:purge --confirm the skipped line counts the contact that became active", async () => {
		const { h, deps } = await hookedDeps();
		const { contactId } = await seedInactive(deps.db);
		// --confirm runs the transcript purge first; inject after the snapshot reads contacts.
		let snapshotRead = false;
		let injected = false;
		h.beforeStatement = (s) => {
			if (!s.inTransaction && s.sql.includes('from "contacts"'))
				snapshotRead = true;
		};
		h.beforeTransaction = async (run) => {
			if (!snapshotRead || injected) return;
			injected = true;
			await insertRecentCallWithLead(run);
		};
		const c = capture();
		const code = await runRetentionPurge(["--confirm"], {
			deps,
			spool: new MemorySpool(),
			...c.io,
		});
		expect(injected).toBe(true);
		expect(code).toBe(0);
		const out = c.out.join("");
		expect(out).toMatch(/records inactive since .*: contacts 0,/);
		const skipped = out.split("\n").find((l) => l.includes("skipped:"));
		expect(skipped).toContain(", 1 contacts that became active during the run");
		expect((await contactRow(deps, contactId))?.deletedAt).toBeNull();
	});
});

describe("eraseInactiveContact: every UPDATE is limited to rows older than the cutoff (Task 8 Part B)", () => {
	/**
	 * One erase with the newer rows inserted, inside the erase's transaction, just before
	 * its statement number `at` (none when `at` is null). Inserted after the keep test has
	 * run, they bypass it: what is left to protect them is the age limit on each UPDATE.
	 */
	async function eraseWithInsertBefore(at: number | null) {
		const { h, deps } = await hookedDeps();
		const { contactId, oldCallId } = await seedInactive(deps.db);
		const state: {
			index: number;
			insertedAt: number | null;
			rows: Record<string, Record<string, unknown> | undefined>;
		} = { index: 0, insertedAt: null, rows: {} };
		h.beforeStatement = async (s, run) => {
			if (!s.inTransaction) return;
			if (state.index === at && state.insertedAt === null) {
				state.insertedAt = state.index;
				state.rows = (await insertRecentCallWithLead(run)).rows;
			}
			state.index++;
		};
		const result: AgeEraseResult = await eraseInactiveContact(
			deps,
			contactId,
			CUTOFF,
			"system",
		);
		h.beforeStatement = null;
		const after: Record<string, Record<string, unknown> | undefined> = {};
		for (const [table, row] of Object.entries(state.rows))
			[after[table]] = await h.raw(`select * from ${table} where id = $1`, [
				row?.id,
			]);
		return {
			h,
			result,
			statements: state.index,
			insertedAt: state.insertedAt,
			before: state.rows,
			after,
			contactId,
			oldCallId,
		};
	}

	test("a row newer than the cutoff linked only through the number is never modified, at any point the keep test is bypassed", async () => {
		const plain = await eraseWithInsertBefore(null);
		expect(plain.result).toEqual({ ok: true });
		expect(plain.statements).toBeGreaterThan(1);
		let bypassed = 0;
		for (let at = 0; at < plain.statements; at++) {
			const run = await eraseWithInsertBefore(at);
			expect(run.insertedAt).toBe(at);
			const present = Object.values(run.after).every((r) => r !== undefined);
			if (run.result.ok) {
				bypassed++;
				// The erase really ran: the contact and its old call number are gone.
				const [contact] = await run.h.raw(
					"select deleted_at from contacts where id = $1",
					[run.contactId],
				);
				expect(expectPresent(contact).deleted_at).not.toBeNull();
				const [oldCall] = await run.h.raw(
					"select from_e164 from calls where id = $1",
					[run.oldCallId],
				);
				expect(oldCall?.from_e164).toBeNull();
				expect(present, `newer rows lost (insert before ${at})`).toBe(true);
			} else {
				expect(run.result).toEqual({ ok: false, code: "active" });
			}
			// Every newer row still there is unmodified. On a refusal the erase's transaction
			// rolls back and takes the rows inserted inside it; on success all are present.
			const surviving = Object.keys(run.after).filter(
				(t) => run.after[t] !== undefined,
			);
			expect(
				Object.fromEntries(surviving.map((t) => [t, run.after[t]])),
				`newer rows modified (insert before ${at})`,
			).toEqual(Object.fromEntries(surviving.map((t) => [t, run.before[t]])));
		}
		// At least one interleaving got past the keep test, so the age limit was what held.
		expect(bypassed).toBeGreaterThan(0);
	});
});
