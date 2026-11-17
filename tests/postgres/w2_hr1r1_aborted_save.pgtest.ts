// H1R-6 (Low; fix round 1, the coordinator's ruling F6), on a real PostgreSQL server (run only
// through the harness: `vitest run --config vitest.pg.config.ts`). A save aborted by a deadlock
// (SQLSTATE 40P01) or a lock timeout (55P03) loses nothing and loses no lead.
//
// (a) After a save aborted either way, there is no half-written move: both contacts are exactly as
//     one sequential order leaves them, or exactly as before the failed save; audit payloads hold
//     ids only (no digit run of either number).
// (b) Through the real commit path of a confirmed-details action (the public registry's
//     `confirmAndCommit`: `confirmAndRun`, the tool's commit in a savepoint, the failure path),
//     a database failure of that kind ends with a callback or review task for the call, so the
//     lead is not lost, and the caller is not told the details were saved.
//
// The crossing saves are the reviewer's P3: A's own call from line M confirmed N (stated); B's own
// call from line N confirmed M (stated); then both calls save their own line at once, each a
// line-owner move off the other contact. Every legitimate end state (each save alone, both in
// either order, neither) is run on its own scratch database first. Every concurrent run is ordered
// by locks only: an owner session holds both contacts' rows until every save waits or settled.
// The lock timeout is set only on the test's own session (`set lock_timeout`), never on the server.
// Tests that pass today are labelled PIN.
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { auditEvents, contacts, tasks } from "../../src/db/schema.js";
import { FactLedger } from "../../src/domain/safety/index.js";
import { appendTurn, latestCallerSeq } from "../../src/services/calls.js";
import {
	type SaveDetailsResult,
	saveConfirmedCallerDetails,
} from "../../src/services/contacts.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import { noteReadBackSpoken } from "../../src/services/pending_actions.js";
import { OUTCOME } from "../../src/tools/outcome_lines.js";
import { createPublicToolRegistry } from "../../src/tools/public/index.js";
import type { ToolResult } from "../../src/tools/registry.js";
import {
	callFrom,
	contactOfCall,
	contactRow,
	LINE,
	type PhoneRow,
	phoneOf,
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

/** M: A's calling line, which B states (synthetic). N is LINE. */
const M = "+16475550177";
/** Digit runs of either number that no audit payload or task may hold. */
const NUMBER_RUNS = ["4165550101", "5550101", "6475550177", "5550177"];
const LOCK_TIMEOUT = "300ms";

const scratches: ScratchPg[] = [];
afterEach(async () => {
	for (const s of scratches.splice(0)) await s.drop();
});

async function freshScratch(): Promise<ScratchPg> {
	const s = await createScratchPg(ADMIN);
	scratches.push(s);
	await grantRuntime(s);
	return s;
}

const depsOn = (db: Database, at: Date, after: number): ServiceDeps => ({
	...pgServiceDeps(db, {}),
	clock: new ManualClock(at),
	ids: new SequentialIdGenerator(after),
});

/** Resolves once every save is waiting for a lock or settled (the holder excluded). */
async function untilHeldOrDone(
	scratch: ScratchPg,
	saves: { done: () => boolean }[],
	holderPid: number,
): Promise<void> {
	for (;;) {
		const waiting = (await lockWaiters(scratch)).filter((p) => p !== holderPid);
		const done = saves.filter((s) => s.done()).length;
		if (waiting.length + done >= saves.length) return;
		await onePollTick();
	}
}

/** A session of the runtime role with a lock timeout of its own (set on this session only). */
async function sessionWithLockTimeout(scratch: ScratchPg) {
	const client = await scratch.client("runtime");
	await client.query(`set lock_timeout = '${LOCK_TIMEOUT}'`);
	const db = drizzle(client, { schema }) as unknown as Database;
	return { db, close: () => client.end().catch(() => {}) };
}

/** The two crossing calls: A's own call from M holds N stated; B's own call from N holds M stated. */
async function crossing(d: ServiceDeps) {
	const aCall = await callFrom(d, "pc-hr1r1-f6-a", M);
	await saveConfirmedCallerDetails(d, aCall, {
		full_name: "Ana Lima",
		phone_e164: LINE,
	});
	const bCall = await callFrom(d, "pc-hr1r1-f6-b", LINE);
	await saveConfirmedCallerDetails(d, bCall, {
		full_name: "Bea Lima",
		phone_e164: M,
	});
	return { aCall, bCall };
}

interface Phones {
	a: PhoneRow;
	b: PhoneRow;
}

async function phonesOf(
	db: Database,
	aCall: string,
	bCall: string,
): Promise<Phones> {
	return {
		a: phoneOf(await contactOfCall(db, aCall)),
		b: phoneOf(await contactOfCall(db, bCall)),
	};
}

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

/** Audit payloads, task titles and bodies holding a digit run of either number. */
async function numberRunsIn(db: Database): Promise<string[]> {
	const found: string[] = [];
	const check = (where: string, text: string) => {
		const digits = text.replace(/\D/g, "");
		if (NUMBER_RUNS.some((run) => digits.includes(run)))
			found.push(`${where}: ${text.slice(0, 160)}`);
	};
	for (const a of await db.select().from(auditEvents))
		check(`audit ${a.action}`, JSON.stringify(a.data ?? {}));
	for (const t of await db.select().from(tasks)) {
		check("task title", t.title);
		check("task body", t.body ?? "");
	}
	return found;
}

/** s1: B's call saves N (moves N off A); s2: A's call saves M (moves M off B). */
type Which = "s1" | "s2";
type Plan = "neither" | "s1 alone" | "s2 alone" | "s1 then s2" | "s2 then s1";
const PLANS: readonly Plan[] = [
	"neither",
	"s1 alone",
	"s2 alone",
	"s1 then s2",
	"s2 then s1",
];

interface CrossState {
	phones: Phones;
	audits: string[];
	results: (SaveDetailsResult | null)[];
}

/** One legitimate end state of the crossing saves, run one at a time on its own database. */
async function sequentialCrossing(plan: Plan): Promise<CrossState> {
	const scratch = await freshScratch();
	const conn = scratch.connect("runtime", 1);
	try {
		const d = pgServiceDeps(conn.db, {});
		const { aCall, bCall } = await crossing(d);
		const at = d.clock.now();
		const run = {
			s1: () =>
				saveConfirmedCallerDetails(depsOn(conn.db, at, 0x100000), bCall, {
					phone_e164: LINE,
				}),
			s2: () =>
				saveConfirmedCallerDetails(depsOn(conn.db, at, 0x200000), aCall, {
					phone_e164: M,
				}),
		};
		const order: Which[] =
			plan === "neither"
				? []
				: plan === "s1 alone"
					? ["s1"]
					: plan === "s2 alone"
						? ["s2"]
						: plan === "s1 then s2"
							? ["s1", "s2"]
							: ["s2", "s1"];
		const results: Record<Which, SaveDetailsResult | null> = {
			s1: null,
			s2: null,
		};
		for (const which of order) results[which] = await run[which]();
		return {
			phones: await phonesOf(conn.db, aCall, bCall),
			audits: await auditsOf(conn.db),
			results: [results.s1, results.s2],
		};
	} finally {
		await conn.close();
	}
}

let legitimate: Promise<Map<Plan, CrossState>> | undefined;
/** Every legitimate end state, computed once per file run. */
function legitimateStates(): Promise<Map<Plan, CrossState>> {
	legitimate ??= (async () => {
		const states = new Map<Plan, CrossState>();
		for (const plan of PLANS) states.set(plan, await sequentialCrossing(plan));
		return states;
	})();
	return legitimate;
}

/** The plans a concurrent outcome may legitimately equal, by which saves succeeded. */
function plansFor(ok: Record<Which, boolean>): Plan[] {
	if (ok.s1 && ok.s2) return ["s1 then s2", "s2 then s1"];
	if (ok.s1) return ["s1 alone"];
	if (ok.s2) return ["s2 alone"];
	return ["neither"];
}

const ABORTS = ["40P01", "55P03"];

describe("H1R-6 (a) on PostgreSQL: a save aborted by a deadlock or a lock timeout writes nothing half", () => {
	test("F6 PIN two crossing line-owner saves at once (40P01 expected for one): each failure is a deadlock or lock timeout, and both contacts are exactly as the saves that succeeded leave them; audits hold ids only", async () => {
		const states = await legitimateStates();
		const scratch = await freshScratch();
		const setup = scratch.connect("runtime", 1);
		const c1 = scratch.connect("runtime", 1);
		const c2 = scratch.connect("runtime", 1);
		const holder = await scratch.client("owner");
		let holding = false;
		try {
			const d = pgServiceDeps(setup.db, {});
			const { aCall, bCall } = await crossing(d);
			const at = d.clock.now();
			const ids = (
				await setup.db.select({ id: contacts.id }).from(contacts)
			).map((c) => c.id);
			await holder.query("begin");
			holding = true;
			const pid = (await holder.query("select pg_backend_pid() as pid")).rows[0]
				?.pid as number;
			await holder.query(
				"select id from contacts where id = any($1::uuid[]) for update",
				[ids],
			);
			const s1 = watch(
				saveConfirmedCallerDetails(depsOn(c1.db, at, 0x100000), bCall, {
					phone_e164: LINE,
				}),
			);
			const s2 = watch(
				saveConfirmedCallerDetails(depsOn(c2.db, at, 0x200000), aCall, {
					phone_e164: M,
				}),
			);
			await untilHeldOrDone(scratch, [s1, s2], pid);
			await holder.query("commit");
			holding = false;
			const [r1, r2] = await Promise.allSettled([s1.promise, s2.promise]);
			const codes = [r1, r2].map((r) =>
				r?.status === "rejected" ? (errorCode(r.reason) ?? "no code") : "saved",
			);
			for (const code of codes)
				expect.soft(["saved", ...ABORTS], "each outcome").toContain(code);
			const ok = {
				s1: r1?.status === "fulfilled",
				s2: r2?.status === "fulfilled",
			};
			const actual: CrossState = {
				phones: await phonesOf(setup.db, aCall, bCall),
				audits: await auditsOf(setup.db),
				results: [
					r1?.status === "fulfilled" ? r1.value : null,
					r2?.status === "fulfilled" ? r2.value : null,
				],
			};
			const allowed = plansFor(ok).map((p) => states.get(p));
			expect(
				allowed,
				`the end state after ${codes.join(", ")} is a sequential one`,
			).toContainEqual(actual);
			expect
				.soft(await numberRunsIn(setup.db), "numbers in audits or tasks")
				.toEqual([]);
		} finally {
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
			await c1.close();
			await c2.close();
			await setup.close();
		}
	});

	test("F6 PIN a line-owner save aborted by a lock timeout (55P03, on the test's own session) leaves both contacts and the audit trail exactly as before", async () => {
		const scratch = await freshScratch();
		const setup = scratch.connect("runtime", 1);
		const timed = await sessionWithLockTimeout(scratch);
		const holder = await scratch.client("owner");
		let holding = false;
		try {
			const d = pgServiceDeps(setup.db, {});
			const { aCall, bCall } = await crossing(d);
			const at = d.clock.now();
			const before = {
				phones: await phonesOf(setup.db, aCall, bCall),
				audits: await auditsOf(setup.db),
			};
			const aId = (await contactOfCall(setup.db, aCall)).id;
			await holder.query("begin");
			holding = true;
			await holder.query("select id from contacts where id = $1 for update", [
				aId,
			]);
			const [r] = await Promise.allSettled([
				saveConfirmedCallerDetails(depsOn(timed.db, at, 0x100000), bCall, {
					phone_e164: LINE,
				}),
			]);
			await holder.query("rollback");
			holding = false;
			expect(
				r?.status === "rejected" ? errorCode(r.reason) : "saved",
				"the save ended at the lock timeout",
			).toBe("55P03");
			expect
				.soft(
					{
						phones: await phonesOf(setup.db, aCall, bCall),
						audits: await auditsOf(setup.db),
					},
					"both contacts and the audits as before",
				)
				.toEqual(before);
			expect
				.soft(phoneOf(await contactRow(setup.db, aId)).e164, "A keeps N")
				.toBe(LINE);
			expect.soft(await numberRunsIn(setup.db)).toEqual([]);
		} finally {
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
			await timed.close();
			await setup.close();
		}
	});
});

/** A proposed save_caller_details action of `call_id` for its own line, read back and agreed. */
async function proposeOwnLine(d: ServiceDeps, call_id: string, from: string) {
	const registry = createPublicToolRegistry();
	await appendTurn(d, call_id, {
		role: "caller",
		kind: "speech",
		text: "call me back on this line",
	});
	const ctx = async (deps: ServiceDeps) => ({
		deps,
		call: {
			call_id,
			from_e164: from,
			latest_caller_seq: await latestCallerSeq(deps, call_id),
		},
		ledger: new FactLedger(),
	});
	const proposed = await registry.execute(
		await ctx(d),
		"save_caller_details",
		{ use_caller_id_as_phone: true },
		`tc-${call_id.slice(-6)}`,
	);
	expect(proposed.status, "proposed (precondition)").toBe("needs_confirmation");
	await noteReadBackSpoken(d, {
		call_id,
		turn_row_id: null,
		spoken_text: proposed.speak ?? "",
	});
	await appendTurn(d, call_id, {
		role: "caller",
		kind: "speech",
		text: "yes, that's right",
	});
	const action_id = String(proposed.data?.confirmation_id);
	/** The caller's agreement committed, as the reply check does, on `deps`. */
	return async (deps: ServiceDeps): Promise<ToolResult> =>
		registry.confirmAndCommit(await ctx(deps), {
			action_id,
			source: "reply_check",
		});
}

/** The call's tasks that keep the lead (a callback or a review of the details). */
async function leadTasksOf(db: Database, call_id: string) {
	return (
		await db.select().from(tasks).where(eq(tasks.callId, call_id))
	).filter((t) =>
		["callback", "review_unverified", "follow_up"].includes(t.kind),
	);
}

function expectLeadKept(
	result: ToolResult,
	leadTasks: unknown[],
	label: string,
): void {
	if (result.status === "ok") {
		expect.soft(result.speak, `${label}: saved`).toBe(OUTCOME.details_saved);
		return;
	}
	expect
		.soft(
			result.speak,
			`${label}: the caller is not told the details were saved`,
		)
		.not.toBe(OUTCOME.details_saved);
	expect
		.soft(result.speak, `${label}: the caller hears it did not go through`)
		.toBe(OUTCOME.not_completed);
	expect
		.soft(leadTasks.length, `${label}: a callback or review task for the call`)
		.toBeGreaterThan(0);
}

describe("H1R-6 (b) on PostgreSQL: the real commit path of a confirmed-details action, failed by the database", () => {
	test("F6 PIN the caller's agreed save of their line fails at a lock timeout (55P03): a callback or review task for the call, the caller hears it did not go through, nothing half-written", async () => {
		const scratch = await freshScratch();
		const setup = scratch.connect("runtime", 1);
		const timed = await sessionWithLockTimeout(scratch);
		const holder = await scratch.client("owner");
		let holding = false;
		try {
			const d = pgServiceDeps(setup.db, {});
			const { aCall, bCall } = await crossing(d);
			const commit = await proposeOwnLine(d, bCall, LINE);
			const at = d.clock.now();
			const before = await phonesOf(setup.db, aCall, bCall);
			const aId = (await contactOfCall(setup.db, aCall)).id;
			await holder.query("begin");
			holding = true;
			await holder.query("select id from contacts where id = $1 for update", [
				aId,
			]);
			const [r] = await Promise.allSettled([
				commit(depsOn(timed.db, at, 0x100000)),
			]);
			await holder.query("rollback");
			holding = false;
			expect(r?.status, "the commit path settles (it does not throw)").toBe(
				"fulfilled",
			);
			const result = (r as PromiseFulfilledResult<ToolResult>).value;
			expect.soft(result.status, "the save did not go through").not.toBe("ok");
			expectLeadKept(result, await leadTasksOf(setup.db, bCall), "55P03");
			expect
				.soft(await phonesOf(setup.db, aCall, bCall), "both contacts as before")
				.toEqual(before);
			expect.soft(await numberRunsIn(setup.db)).toEqual([]);
		} finally {
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
			await timed.close();
			await setup.close();
		}
	});

	test("F6 PIN the two crossing agreed saves committed at once (40P01 expected for one): each call either saved or has a callback or review task, and its caller hears which; both contacts as a sequential order leaves them", async () => {
		const states = await legitimateStates();
		const scratch = await freshScratch();
		const setup = scratch.connect("runtime", 1);
		const c1 = scratch.connect("runtime", 1);
		const c2 = scratch.connect("runtime", 1);
		const holder = await scratch.client("owner");
		let holding = false;
		try {
			const d = pgServiceDeps(setup.db, {});
			const { aCall, bCall } = await crossing(d);
			const commitB = await proposeOwnLine(d, bCall, LINE);
			const commitA = await proposeOwnLine(d, aCall, M);
			const at = d.clock.now();
			const ids = (
				await setup.db.select({ id: contacts.id }).from(contacts)
			).map((c) => c.id);
			await holder.query("begin");
			holding = true;
			const pid = (await holder.query("select pg_backend_pid() as pid")).rows[0]
				?.pid as number;
			await holder.query(
				"select id from contacts where id = any($1::uuid[]) for update",
				[ids],
			);
			const s1 = watch(commitB(depsOn(c1.db, at, 0x100000)));
			const s2 = watch(commitA(depsOn(c2.db, at, 0x200000)));
			await untilHeldOrDone(scratch, [s1, s2], pid);
			await holder.query("commit");
			holding = false;
			const settled = await Promise.allSettled([s1.promise, s2.promise]);
			expect(
				settled.map((s) => s.status),
				"both commit paths settle",
			).toEqual(["fulfilled", "fulfilled"]);
			const [r1, r2] = settled.map(
				(s) => (s as PromiseFulfilledResult<ToolResult>).value,
			) as [ToolResult, ToolResult];
			expectLeadKept(r1, await leadTasksOf(setup.db, bCall), "B's call");
			expectLeadKept(r2, await leadTasksOf(setup.db, aCall), "A's call");
			const ok = { s1: r1.status === "ok", s2: r2.status === "ok" };
			const allowed = plansFor(ok).map((p) => states.get(p)?.phones);
			expect(
				allowed,
				`both contacts after ${r1.status}, ${r2.status}`,
			).toContainEqual(await phonesOf(setup.db, aCall, bCall));
			expect.soft(await numberRunsIn(setup.db)).toEqual([]);
		} finally {
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
			await c1.close();
			await c2.close();
			await setup.close();
		}
	});
});
