import { performance } from "node:perf_hooks";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startCall } from "../../src/services/calls.js";
import { lockCall } from "../../src/services/deps.js";
import {
	createScratchPg,
	errorCode,
	pgServiceDeps,
	type ScratchPg,
} from "./support.js";

/**
 * DR2-5 (D-031, fix round 2): `lockCall` serialises the writers of one call without
 * waiting behind a transaction that only inserts a row referencing that call. A foreign
 * key check takes FOR KEY SHARE on the call row, which conflicts with FOR UPDATE but not
 * with FOR NO KEY UPDATE; two FOR NO KEY UPDATE locks on one row still conflict.
 *
 * Each waiting session sets its own `lock_timeout`, so a lock that is not granted ends in
 * 55P03 instead of hanging the proof. Run only through `pnpm test:pg`.
 */

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const WAIT = "1s";

let scratch: ScratchPg;
let callId: string;

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	const conn = scratch.connect("owner", 1);
	try {
		const { call } = await startCall(pgServiceDeps(conn.db, {}), {
			provider: "sim",
			provider_call_id: "dr2-5",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		});
		callId = call.id;
	} finally {
		await conn.close();
	}
});

afterAll(async () => {
	await scratch?.drop();
});

test("DR2-5 (PostgreSQL) lockCall is not blocked by an open transaction inserting a row that references the call", async () => {
	const inserter = await scratch.client("owner");
	const locker = scratch.connect("owner", 1);
	try {
		await inserter.query("begin");
		// The foreign key check on call_turns.call_id takes FOR KEY SHARE on the call row.
		await inserter.query(
			"insert into call_turns (call_id, seq, role, kind, text) values ($1, 900, 'caller', 'speech', 'held')",
			[callId],
		);
		const started = performance.now();
		const outcome = await locker.db
			.transaction(async (tx) => {
				await tx.execute(sql.raw(`set local lock_timeout = '${WAIT}'`));
				const row = await lockCall(tx, callId);
				return row.id;
			})
			.then(
				(id) => ({ ok: true as const, id }),
				(error: unknown) => ({ ok: false as const, code: errorCode(error) }),
			);
		expect(outcome).toEqual({ ok: true, id: callId });
		// Granted at once, not after the lock timeout.
		expect(performance.now() - started).toBeLessThan(900);
	} finally {
		await inserter.query("rollback").catch(() => undefined);
		await inserter.end().catch(() => undefined);
		await locker.close();
	}
});

test("DR2-5 (PostgreSQL) two lockCalls on the same call still serialise", async () => {
	const first = scratch.connect("owner", 1);
	const second = scratch.connect("owner", 1);
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let entered: () => void = () => {};
	const inside = new Promise<void>((resolve) => {
		entered = resolve;
	});
	try {
		const holding = first.db.transaction(async (tx) => {
			await lockCall(tx, callId);
			entered();
			await held;
		});
		await inside;
		// While the first holds the lock, the second waits and ends at its lock timeout.
		const blocked = await second.db
			.transaction(async (tx) => {
				await tx.execute(sql.raw(`set local lock_timeout = '${WAIT}'`));
				await lockCall(tx, callId);
			})
			.then(
				() => "granted",
				(error: unknown) => errorCode(error),
			);
		expect(blocked).toBe("55P03");
		release();
		await holding;
		// Once the first commits, the second gets it.
		const after = await second.db.transaction(async (tx) => {
			await tx.execute(sql.raw(`set local lock_timeout = '${WAIT}'`));
			return (await lockCall(tx, callId)).id;
		});
		expect(after).toBe(callId);
	} finally {
		release();
		await first.close();
		await second.close();
	}
});
