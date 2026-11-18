// Fix round 1 check of the lane HR-1 to HR-5 (H1C-2 and decision 8): pins for three locks that
// close a race against the line-owner move, on a real PostgreSQL server (run only through the
// harness: `vitest run --config vitest.pg.config.ts`). Each passes on the code as it is and fails
// when its lock is dropped or moved (the reviewer's mutations R06, R03 and R04).
//
// - R06 (decision 8): a card-digit withdrawal on A's call reads A's row FOR UPDATE, so a
//   line-owner move committed meanwhile (N made A's confirmed raw number) is seen and never
//   withdrawn (the reviewer's Q1; A in HR-1 case 4).
// - R03: `writeCallerDetails` takes the number's lock before the call's own contact row, so A's
//   own save of N waiting on A's row and the line-owner move of N do not deadlock (Q10).
// - R04: `storeGiven` takes the number's lock in the same order, so a settle of N on A's call and
//   the move do not deadlock, and the confirmed line-owner save is never the victim (Q11).
//
// Each scenario is run one after the other in both orders, each on its own scratch database, to
// establish the legitimate end states (A's and B's phone columns with exact timestamps, both
// operations' results, every audit row as action, entity and data). The concurrent run is ordered
// by locks only, never by time: an owner session holds A's row (`select ... for update`); the
// first operation starts and the gate waits until it waits for a lock or settled; the second
// starts and the gate waits for both; the holder commits. Both must succeed, and the end state
// must be one of the sequential ones.
import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import type { Database } from "../../src/db/client.js";
import { auditEvents, calls } from "../../src/db/schema.js";
import { closeUnfinishedActions } from "../../src/services/action_settle.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../src/services/contacts.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import { propose } from "../../src/services/pending_actions.js";
import { withdrawCallPhone } from "../../src/services/phone_withdrawal.js";
import {
	type ASpec,
	callFrom,
	contactOfCall,
	contactRow,
	LINE,
	type PhoneRow,
	phoneOf,
	RAW,
	setUpA,
} from "../integration/services/w2_hr1_support.js";
import {
	createScratchPg,
	errorCode,
	pgServiceDeps,
	type ScratchPg,
} from "./support.js";
import {
	grantRuntime,
	lockWaiters,
	onePollTick,
	watch,
} from "./w2_r3b_pg_support.js";

// Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

const scratches: ScratchPg[] = [];
afterEach(async () => {
	for (const s of scratches.splice(0)) await s.drop();
});

/** Same clock reading for every operation, distinct id ranges per operation. */
const depsOn = (db: Database, at: Date, after: number): ServiceDeps => ({
	...pgServiceDeps(db, {}),
	clock: new ManualClock(at),
	ids: new SequentialIdGenerator(after),
});

type Op = (db: Database, at: Date) => Promise<unknown>;

interface Scenario {
	/** Builds A and B's call; returns A, B's call and the two operations, first and second. */
	setup: (
		d: ServiceDeps,
		db: Database,
	) => Promise<{ a: string; bCall: string; first: Op; second: Op }>;
}

type Order = "first, then second" | "second, then first" | "concurrent";

/** What a run leaves: both contacts' phone columns, both results, the audit rows. */
interface EndState {
	a: PhoneRow;
	b: PhoneRow | null;
	results: unknown[];
	audits: string[];
}

const outcome = (o: PromiseSettledResult<unknown>) =>
	o.status === "fulfilled"
		? o.value
		: `failed: ${errorCode(o.reason) ?? "no code"}`;

async function auditsOf(db: Database): Promise<string[]> {
	const rows = await db
		.select({
			action: auditEvents.action,
			entity: auditEvents.entityId,
			data: auditEvents.data,
		})
		.from(auditEvents)
		.orderBy(asc(auditEvents.id));
	return rows.map((r) => JSON.stringify(r)).sort();
}

async function callOf(db: Database, contact_id: string): Promise<string> {
	const [row] = await db
		.select({ id: calls.id })
		.from(calls)
		.where(eq(calls.contactId, contact_id));
	if (row === undefined) throw new Error("no call of A");
	return row.id;
}

/** Resolves once every operation is waiting for a lock or settled (the holder excluded). */
async function untilHeldOrDone(
	scratch: ScratchPg,
	ops: { done: () => boolean }[],
	holderPid: number,
): Promise<void> {
	for (;;) {
		const waiting = (await lockWaiters(scratch)).filter((p) => p !== holderPid);
		const done = ops.filter((s) => s.done()).length;
		if (waiting.length + done >= ops.length) return;
		await onePollTick();
	}
}

/** One run of a scenario on its own scratch database. */
async function run(scenario: Scenario, order: Order): Promise<EndState> {
	const scratch = await createScratchPg(ADMIN);
	scratches.push(scratch);
	await grantRuntime(scratch);
	const setup = scratch.connect("runtime", 1);
	const c1 = scratch.connect("runtime", 1);
	const c2 = scratch.connect("runtime", 1);
	const holder = await scratch.client("owner");
	let holding = false;
	try {
		const d = pgServiceDeps(setup.db, {});
		const { a, bCall, first, second } = await scenario.setup(d, setup.db);
		const at = d.clock.now();
		let settled: PromiseSettledResult<unknown>[];
		if (order === "first, then second") {
			const [f] = await Promise.allSettled([first(c1.db, at)]);
			const [s] = await Promise.allSettled([second(c2.db, at)]);
			settled = [f as never, s as never];
		} else if (order === "second, then first") {
			const [s] = await Promise.allSettled([second(c2.db, at)]);
			const [f] = await Promise.allSettled([first(c1.db, at)]);
			settled = [f as never, s as never];
		} else {
			await holder.query("begin");
			holding = true;
			const pid = (await holder.query("select pg_backend_pid() as pid")).rows[0]
				?.pid as number;
			await holder.query("select id from contacts where id = $1 for update", [
				a,
			]);
			const f = watch(first(c1.db, at));
			await untilHeldOrDone(scratch, [f], pid);
			const s = watch(second(c2.db, at));
			await untilHeldOrDone(scratch, [f, s], pid);
			await holder.query("commit");
			holding = false;
			settled = await Promise.allSettled([f.promise, s.promise]);
		}
		const b = await contactOfCall(setup.db, bCall).catch(() => undefined);
		return {
			a: phoneOf(await contactRow(setup.db, a)),
			b: b === undefined ? null : phoneOf(b),
			results: settled.map(outcome),
			audits: await auditsOf(setup.db),
		};
	} finally {
		if (holding) await holder.query("rollback").catch(() => {});
		await holder.end().catch(() => {});
		await c1.close();
		await c2.close();
		await setup.close();
	}
}

/** The line owner's confirmed save of N on B's call (the move). */
const theMove =
	(bCall: string): Op =>
	(db, at) =>
		saveConfirmedCallerDetails(depsOn(db, at, 0x100000), bCall, {
			phone_e164: LINE,
		});

const failures = (s: EndState) =>
	s.results.filter((r) => typeof r === "string" && r.startsWith("failed"));

/** Runs both sequential orders, then the concurrent run; returns all three. */
async function sequentialAndConcurrent(scenario: Scenario) {
	const sequential = [
		await run(scenario, "first, then second"),
		await run(scenario, "second, then first"),
	];
	const concurrent = await run(scenario, "concurrent");
	return { sequential, concurrent };
}

const CASE_4: ASpec = {
	raw: "other",
	raw_confirmed: false,
	e164_confirmed: true,
};
const CASE_1: ASpec = {
	raw: "none",
	raw_confirmed: false,
	e164_confirmed: true,
};
const CASE_1_UNCONFIRMED: ASpec = {
	raw: "none",
	raw_confirmed: false,
	e164_confirmed: false,
};

/** R06 (Q1): first the move, then a card-digit withdrawal of A's unconfirmed raw number. */
const WITHDRAWAL: Scenario = {
	setup: async (d, db) => {
		const a = await setUpA(d, "r2w", CASE_4);
		const aCall = await callOf(db, a.id);
		const bCall = await callFrom(d, "pc-hr1r2-w-b", LINE);
		return {
			a: a.id,
			bCall,
			first: theMove(bCall),
			second: (x, at) =>
				withdrawCallPhone(depsOn(x, at, 0x200000), aCall, [RAW]),
		};
	},
};

/** R03 (Q10): first A's own unverified save of N on A's call, then the move. */
const OWN_SAVE: Scenario = {
	setup: async (d, db) => {
		const a = await setUpA(d, "r2o", CASE_1);
		const aCall = await callOf(db, a.id);
		const bCall = await callFrom(d, "pc-hr1r2-o-b", LINE);
		return {
			a: a.id,
			bCall,
			first: (x, at) =>
				saveUnverifiedCallerDetails(depsOn(x, at, 0x200000), aCall, {
					phone_e164: LINE,
				}),
			second: theMove(bCall),
		};
	},
};

/** R04 (Q11): first a settle of N on A's call (A holds N unconfirmed), then the move. */
const SETTLE: Scenario = {
	setup: async (d, db) => {
		const a = await setUpA(d, "r2s", CASE_1_UNCONFIRMED);
		const aCall = await callOf(db, a.id);
		await propose(d, {
			call_id: aCall,
			tool_name: "save_caller_details",
			payload: { phone_e164: LINE },
			read_back: "I have 4 1 6, 5 5 5, 0 1 0 1.",
		});
		const bCall = await callFrom(d, "pc-hr1r2-s-b", LINE);
		return {
			a: a.id,
			bCall,
			first: (x, at) => closeUnfinishedActions(depsOn(x, at, 0x200000), aCall),
			second: theMove(bCall),
		};
	},
};

describe("H1C-2 and decision 8 PINS on PostgreSQL: the locks that order a save against the line-owner move", () => {
	test("PIN (R06) the move waits on A's row, then a card-digit withdrawal of A's unconfirmed raw number on A's call: A keeps N as a confirmed raw number, and the end state is a sequential one", async () => {
		const { sequential, concurrent } =
			await sequentialAndConcurrent(WITHDRAWAL);
		for (const [i, s] of sequential.entries()) {
			expect.soft(s.a.raw, `sequential ${i + 1}: A's raw number`).toBe(LINE);
			expect.soft(s.a.raw_at, `sequential ${i + 1}: confirmed`).not.toBeNull();
		}
		expect.soft(failures(concurrent), "both succeed").toEqual([]);
		expect.soft(concurrent.a.raw, "A keeps N as its raw number").toBe(LINE);
		expect
			.soft(concurrent.a.raw_at, "A's raw number keeps N's confirmation")
			.toBe(sequential[0]?.a.raw_at);
		expect(
			sequential,
			"the concurrent end state is one of the sequential ones",
		).toContainEqual(concurrent);
	});

	test("PIN (R03) A's own unverified save of N on A's call waits on A's row, then the move: both succeed (no 40P01), and the end state is a sequential one", async () => {
		const { sequential, concurrent } = await sequentialAndConcurrent(OWN_SAVE);
		for (const [i, s] of sequential.entries())
			expect.soft(failures(s), `sequential ${i + 1}`).toEqual([]);
		expect
			.soft(concurrent.results.map((r) => (typeof r === "string" ? r : "ok")))
			.toEqual(["ok", "ok"]);
		expect(
			sequential,
			"the concurrent end state is one of the sequential ones",
		).toContainEqual(concurrent);
	});

	test("PIN (R04) a settle of N on A's call (A holds N unconfirmed) waits on A's row, then the move: both succeed, the confirmed line-owner save is never the deadlock victim, and the end state is a sequential one", async () => {
		const { sequential, concurrent } = await sequentialAndConcurrent(SETTLE);
		for (const [i, s] of sequential.entries())
			expect.soft(failures(s), `sequential ${i + 1}`).toEqual([]);
		expect
			.soft(
				typeof concurrent.results[1] === "string"
					? concurrent.results[1]
					: "saved",
				"the line owner's confirmed save",
			)
			.toBe("saved");
		expect
			.soft(
				typeof concurrent.results[0] === "string"
					? concurrent.results[0]
					: "settled",
				"the settle",
			)
			.toBe("settled");
		expect(
			sequential,
			"the concurrent end state is one of the sequential ones",
		).toContainEqual(concurrent);
	});
});
