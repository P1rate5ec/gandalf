import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import type { Database } from "../../src/db/client.js";
import { bookAppointment } from "../../src/services/booking.js";
import { startCall } from "../../src/services/calls.js";
import type { DbOrTx, ServiceDeps } from "../../src/services/deps.js";
import { SCHEDULING_CONFIG } from "../integration/services/support.js";
import {
	confirmDetailsOnCall,
	contactIdOfCall,
} from "../support/confirmed_details.js";
import {
	createScratchPg,
	errorCode,
	pgServiceDeps,
	type ScratchPg,
} from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

const POLL_INTERVAL_MS = 50;

let scratch: ScratchPg;

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
});

// F1 leaves a booked row that overlaps F2's first slot; each test starts empty.
afterEach(async () => {
	const owner = scratch.connect("owner", 1);
	try {
		await owner.db.execute(sql`delete from appointments`);
	} finally {
		await owner.close();
	}
});

afterAll(async () => {
	await scratch?.drop();
});

/** A booked "estimator" appointment written by hand (NOT NULL columns without a default). */
function insertBooked(
	db: Database,
	contactId: string,
	startsAt: string,
	endsAt: string,
) {
	return db.execute(
		sql`insert into appointments (contact_id, resource_id, starts_at, ends_at, status) values (${contactId}, 'estimator', ${startsAt}::timestamptz, ${endsAt}::timestamptz, 'booked')`,
	);
}

async function bookedCount(db: Database): Promise<unknown> {
	const result = await db.execute(
		sql`select count(*)::int as n from appointments where status = 'booked'`,
	);
	return result.rows[0]?.n;
}

/** The server process of the pool's one session; with max 1 it is stable for the pool's life. */
async function backendPid(db: DbOrTx): Promise<number> {
	const result = await db.execute(sql`select pg_backend_pid() as pid`);
	const pid = result.rows[0]?.pid;
	expect(Number.isInteger(pid)).toBe(true);
	expect(pid).toBeGreaterThan(0);
	return pid as number;
}

/**
 * Waits until exactly one session waits on a lock. No deadline of its own (the test timeout
 * is the hang guard): it fails at once, by name, if `pending` settles first, because the
 * statement it ran could then never have waited (the lock it would wait for is still held).
 */
async function waitForOneLockWaiter(pending: Promise<unknown>): Promise<void> {
	let settled = false;
	const done = (): void => {
		settled = true;
	};
	// Both arms handled: watching it never turns its rejection into an unhandled one.
	pending.then(done, done);
	for (;;) {
		const rows = await scratch.admin(
			"select count(*)::int as n from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'",
			[scratch.database],
		);
		if (rows[0]?.n === 1) return;
		if (settled) throw new Error("second insert never waited");
		await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
	}
}

test("F1: two connections insert overlapping booked appointments: the second waits, then fails 23P01", async () => {
	// Two pools of one connection each: two server sessions, never one.
	const a = scratch.connect("owner", 1);
	const b = scratch.connect("owner", 1);
	let aOpen = false;
	let bOpen = false;
	let bOutcome: Promise<unknown> | undefined;
	try {
		expect(await backendPid(a.db)).not.toBe(await backendPid(b.db));
		const contact = await a.db.execute(
			sql`insert into contacts default values returning id`,
		);
		const contactId = String(contact.rows[0]?.id);

		await a.db.execute(sql`begin`);
		aOpen = true;
		await insertBooked(
			a.db,
			contactId,
			"2030-01-08T15:00:00Z",
			"2030-01-08T16:00:00Z",
		);

		await b.db.execute(sql`begin`);
		bOpen = true;
		const bInsert = insertBooked(
			b.db,
			contactId,
			"2030-01-08T15:30:00Z",
			"2030-01-08T16:30:00Z",
		);
		// Settled value is the error (or the result); attached now so a rejection is never unhandled.
		bOutcome = bInsert.catch((e: unknown) => e);

		await waitForOneLockWaiter(bOutcome);

		await a.db.execute(sql`commit`);
		aOpen = false;

		expect(errorCode(await bOutcome)).toBe("23P01");

		// pg-pool destroys a client whose query failed, so b's session (and its
		// transaction) may already be gone and this ROLLBACK may be a no-op.
		await b.db.execute(sql`rollback`);
		bOpen = false;
		expect(await bookedCount(a.db)).toBe(1);
	} finally {
		// Never leave a session blocked: release a's lock, let b's insert settle, end b.
		if (aOpen) await a.db.execute(sql`rollback`).catch(() => undefined);
		if (bOutcome !== undefined) await bOutcome;
		if (bOpen) await b.db.execute(sql`rollback`).catch(() => undefined);
		await a.close();
		await b.close();
	}
});

test("F2: bookAppointment on two connections races for one slot: exactly one wins, five times", async () => {
	const connA = scratch.connect("owner", 1);
	const connB = scratch.connect("owner", 1);
	try {
		// F2 proves two sessions and one winner per slot; F1's lock-wait poll is what
		// proves the cross-session wait.
		const depsA = pgServiceDeps(connA.db, SCHEDULING_CONFIG);
		// Own id range: a shared sequence would collide on an appointment id, raising
		// 23505 and failing F2 for a reason that is not the slot race.
		const depsB: ServiceDeps = {
			...pgServiceDeps(connB.db, SCHEDULING_CONFIG),
			ids: new SequentialIdGenerator(1_000_000),
		};

		const caller = async (id: string, phone: string, name: string) => {
			const { call } = await startCall(depsA, {
				provider: "sim",
				provider_call_id: id,
				from_e164: phone,
				to_e164: null,
				is_simulated: true,
			});
			// Wave 3 task 4 (K-08): details are confirmed on the call, as a call does; a direct
			// confirmed save no longer lets a call book or hold.
			await confirmDetailsOnCall(depsA, call.id, {
				full_name: name,
				phone_e164: phone,
			});
			const saved = { contact_id: await contactIdOfCall(depsA, call.id) };
			return { call_id: call.id, contact_id: saved.contact_id };
		};
		const a = await caller("a", "+14165550101", "Ana");
		const b = await caller("b", "+14165550202", "Ben");

		const pidA = await backendPid(depsA.db);
		const pidB = await backendPid(depsB.db);
		expect(pidA).not.toBe(pidB);

		for (const slot of ["15:00", "16:00", "17:00", "18:00", "19:00"].map(
			(t) => new Date(`2030-01-08T${t}:00.000Z`),
		)) {
			const results = await Promise.all([
				bookAppointment(depsA, {
					call_id: a.call_id,
					contact_id: a.contact_id,
					starts_at: slot,
					purpose: "x",
				}),
				bookAppointment(depsB, {
					call_id: b.call_id,
					contact_id: b.contact_id,
					starts_at: slot,
					purpose: "y",
				}),
			]);
			expect(results.filter((r) => r.ok)).toHaveLength(1);
			expect(results.find((r) => !r.ok)).toMatchObject({
				ok: false,
				error: { code: "slot_taken" },
			});
		}

		// Same sessions throughout: every booking of A ran on A's, every one of B on B's.
		expect(await backendPid(depsA.db)).toBe(pidA);
		expect(await backendPid(depsB.db)).toBe(pidB);
		expect(await bookedCount(connA.db)).toBe(5);
	} finally {
		await connA.close();
		await connB.close();
	}
});
