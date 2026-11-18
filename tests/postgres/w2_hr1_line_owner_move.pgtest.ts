// HR-1 on a real PostgreSQL server (run only through `pnpm test:pg`): the line-owner move never
// drops a confirmed number (the ruling is in tests/integration/services/w2_hr1_support.ts). Every
// save runs as the runtime role, as the app does. Case 4 and case 5 one at a time, then two calls
// from the line N, each on its own server session, that both want the move at once.
//
// The concurrent proofs are ordered by a lock, never by time: an owner session holds contact A's
// row (`select ... for update`) while both saves start; the gate opens once each save is either
// waiting for a lock or already finished (an implementation that never touches A's row is not
// held). Then both must succeed (a save that fails loses the caller's details), no confirmed
// number of A is gone, and phone_e164 stays unique. Today the second save fails on
// contacts_phone_e164_key and A loses N.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import type { Database } from "../../src/db/client.js";
import { contacts } from "../../src/db/schema.js";
import {
	type ASpec,
	auditRowsOf,
	callerIdOfCall,
	caseOf,
	comparable,
	contactOfCall,
	contactRow,
	duplicateTasksOf,
	expectedA,
	expectedB,
	expectNoConfirmedNumberLost,
	forbiddenDigitsInTasksAndAudit,
	LINE,
	lineOwnerCall,
	phoneOf,
	RELEASED,
	type Save,
	save,
	setUpA,
} from "../integration/services/w2_hr1_support.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";
import {
	grantRuntime,
	lockWaiters,
	onePollTick,
	watch,
} from "./w2_r3b_pg_support.js";

// Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let scratch: ScratchPg;

// A scratch database per test: N is the same line in every scenario and phone_e164 is unique.
beforeEach(async () => {
	scratch = await createScratchPg(ADMIN);
	await grantRuntime(scratch);
});

afterEach(async () => {
	await scratch?.drop();
});

const CASE_4: ASpec = {
	raw: "other",
	raw_confirmed: false,
	e164_confirmed: true,
};
const CASE_5: ASpec = {
	raw: "other",
	raw_confirmed: true,
	e164_confirmed: true,
};
const CASES = [
	["case 4", CASE_4],
	["case 5", CASE_5],
] as const;

describe("HR-1 on PostgreSQL, one save at a time", () => {
	for (const [label, spec] of CASES)
		for (const how of ["confirmed", "unverified"] as Save[])
			test(`HR-1 ${label}, the line owner's ${how} save: A and B as ruled, the release audit only when the move happens, no number in a task or audit payload`, async () => {
				const conn = scratch.connect("runtime", 1);
				try {
					const d = pgServiceDeps(conn.db, {});
					const before = await setUpA(d, `pg-${label}-${how}`, spec);
					const b = await lineOwnerCall(d, `pg-${label}-${how}`, false);
					const at = d.clock.now().toISOString();
					await save(how)(d, b.call_id, { phone_e164: LINE });
					const after = await contactRow(conn.db, before.id);
					expect
						.soft(comparable(spec, phoneOf(after)), "contact A")
						.toEqual(comparable(spec, expectedA(spec, before)));
					expectNoConfirmedNumberLost(before, after);
					expect
						.soft(phoneOf(await contactOfCall(conn.db, b.call_id)), "contact B")
						.toEqual(expectedB(spec, how, at, null));
					expect.soft(await callerIdOfCall(conn.db, b.call_id)).toBe(LINE);
					expect
						.soft((await duplicateTasksOf(conn.db, b.call_id)).length)
						.toBe(1);
					expect
						.soft((await auditRowsOf(conn.db, RELEASED)).map((r) => r.entityId))
						.toEqual(caseOf(spec) === 5 ? [] : [before.id]);
					expect
						.soft(await forbiddenDigitsInTasksAndAudit(conn.db))
						.toEqual([]);
				} finally {
					await conn.close();
				}
			});
});

/** Resolves once every save is waiting for a lock or settled (throws if none can progress). */
async function untilHeldOrDone(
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

describe("HR-1 on PostgreSQL, two calls from the line save it at once", () => {
	for (const [label, spec] of CASES)
		test(`HR-1 ${label}, two concurrent confirmed saves of N from two calls on the line: both succeed, A keeps every confirmed number as ruled, exactly one contact holds N as phone_e164`, async () => {
			const setup = scratch.connect("runtime", 1);
			const connB1 = scratch.connect("runtime", 1);
			const connB2 = scratch.connect("runtime", 1);
			const holder = await scratch.client("owner");
			let holding = false;
			try {
				const d = pgServiceDeps(setup.db, {});
				const before = await setUpA(d, `pg-race-${label}`, spec);
				const b1 = await lineOwnerCall(d, `pg-race-${label}-1`, false);
				const b2 = await lineOwnerCall(d, `pg-race-${label}-2`, false);
				const at = d.clock.now();
				// Same time, distinct id ranges: the two sessions never hand out the same contact id.
				const depsOn = (db: Database, after: number) => ({
					...pgServiceDeps(db, {}),
					clock: new ManualClock(at),
					ids: new SequentialIdGenerator(after),
				});
				const d1 = depsOn(connB1.db, 0x100000);
				const d2 = depsOn(connB2.db, 0x200000);
				await holder.query("begin");
				holding = true;
				const pid = (await holder.query("select pg_backend_pid() as pid"))
					.rows[0]?.pid as number;
				await holder.query("select id from contacts where id = $1 for update", [
					before.id,
				]);
				const s1 = watch(
					save("confirmed")(d1, b1.call_id, { phone_e164: LINE }),
				);
				const s2 = watch(
					save("confirmed")(d2, b2.call_id, { phone_e164: LINE }),
				);
				await untilHeldOrDone([s1, s2], pid);
				await holder.query("commit");
				holding = false;
				const outcomes = await Promise.allSettled([s1.promise, s2.promise]);
				expect(
					outcomes.map((o) =>
						o.status === "fulfilled"
							? "saved"
							: `failed: ${errorCode(o.reason)}`,
					),
					"both saves succeed",
				).toEqual(["saved", "saved"]);
				const after = await contactRow(setup.db, before.id);
				expect
					.soft(comparable(spec, phoneOf(after)), "contact A")
					.toEqual(comparable(spec, expectedA(spec, before)));
				expectNoConfirmedNumberLost(before, after);
				const holders = (await setup.db.select().from(contacts)).filter(
					(c) => c.phoneE164 === LINE,
				);
				expect
					.soft(
						holders.map((c) => (c.id === before.id ? "A" : "B")),
						"N as phone_e164",
					)
					.toEqual(caseOf(spec) === 5 ? ["A"] : ["B"]);
				for (const b of [b1, b2]) {
					const row = await contactOfCall(setup.db, b.call_id);
					expect
						.soft(row.id, "each call has its own contact")
						.not.toBe(before.id);
					expect
						.soft([row.phoneE164, row.phoneRaw], "each line owner keeps N")
						.toContain(LINE);
				}
				expect
					.soft(
						(await auditRowsOf(setup.db, RELEASED)).length,
						"released at most once",
					)
					.toBe(caseOf(spec) === 5 ? 0 : 1);
				expect.soft(await forbiddenDigitsInTasksAndAudit(setup.db)).toEqual([]);
			} finally {
				if (holding) await holder.query("rollback").catch(() => {});
				await holder.end().catch(() => {});
				await connB1.close();
				await connB2.close();
				await setup.close();
			}
		});
});

function errorCode(e: unknown): string {
	for (const c of [e, (e as { cause?: unknown } | undefined)?.cause]) {
		const code = (c as { code?: unknown } | undefined)?.code;
		if (typeof code === "string") return code;
	}
	return e instanceof Error ? e.name : "unknown";
}
