import { sql } from "drizzle-orm";
import type pg from "pg";
import { afterEach, describe, expect, test } from "vitest";
import {
	captureLogger,
	clientOf,
	openPg,
	rejection,
	unavailable,
} from "../../support/db_edge.js";
import {
	DROP,
	errorAction,
	type FakeAction,
	type FakeConnection,
	type FakePgServer,
	fatalKeepOpen,
	OK,
	startFakePgServer,
} from "../../support/fake_pg_server.js";
import { until } from "../../support/until.js";

/**
 * A connection the server ended must never go back into the pool (coordinator's defect
 * report, D-031). When the server's error reaches an active statement (a FATAL 25P03 or
 * 57P01 read before the socket's end), node-postgres still counts the client queryable,
 * and drizzle's transaction releases it without an error; the pool then hands the dead
 * connection to the next caller, whose query fails with a typed connection_lost for
 * nothing. Here the fake server answers with a connection-state code and keeps the socket
 * open, the deterministic form of that race (the real-server proofs are in
 * tests/postgres/db_lost_release.pgtest.ts).
 *
 * After each loss: the caller gets the typed error as before; the next queries all succeed
 * on other connections; health recovers on the first success; and the pool's size
 * accounting holds (more rounds than the pool's maximum, then a full pool of concurrent
 * queries).
 */

const TEST = { timeout: 30_000 };
const POOL_MAX = 2;
const ROUNDS = POOL_MAX * 2 + 1;
const FOLLOWERS = 4;

let fake: FakePgServer | undefined;
const handles: { close(): Promise<void> }[] = [];

afterEach(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await fake?.close();
	fake = undefined;
});

interface Rig {
	handle: Awaited<ReturnType<typeof openPg>>;
	pool: pg.Pool;
	/** Connection ids that served each successful `select 1`, in order. */
	served: number[];
	/** Connection ids that were ended by the server. */
	dead: Set<number>;
	/** Statements a dead connection received after its loss. */
	afterDeath: string[];
}

async function rig(
	lose: (statement: string, c: FakeConnection) => FakeAction | undefined,
): Promise<Rig> {
	const served: number[] = [];
	const dead = new Set<number>();
	const afterDeath: string[] = [];
	fake = await startFakePgServer({
		respond: (statement, c) => {
			if (dead.has(c.id)) afterDeath.push(statement);
			const action = lose(statement, c);
			if (action !== undefined) {
				dead.add(c.id);
				return action;
			}
			if (/select 1\b/.test(statement)) served.push(c.id);
			return OK;
		},
	});
	const log = captureLogger();
	const handle = await openPg(fake.url(), {
		poolMax: POOL_MAX,
		logger: log.logger,
	});
	handles.push(handle);
	return {
		handle,
		pool: clientOf(handle) as pg.Pool,
		served,
		dead,
		afterDeath,
	};
}

/** The queries after a loss: all succeed, none on a dead connection, health back at once. */
async function expectServed(r: Rig): Promise<void> {
	const before = r.served.length;
	for (let i = 0; i < FOLLOWERS; i++) {
		await r.handle.db.execute(sql`select 1`);
		if (i === 0) expect(r.handle.health?.()).toEqual({ ok: true });
	}
	const used = r.served.slice(before);
	expect(used).toHaveLength(FOLLOWERS);
	for (const id of used) expect(r.dead.has(id), `connection ${id}`).toBe(false);
	expect(r.afterDeath).toEqual([]);
	expect(r.pool.totalCount).toBeLessThanOrEqual(POOL_MAX);
}

/** Every slot still works: a full pool of concurrent queries, then one more. */
async function expectFullPool(r: Rig): Promise<void> {
	await Promise.all(
		Array.from({ length: POOL_MAX + 1 }, () =>
			r.handle.db.execute(sql`select 1`),
		),
	);
	expect(r.pool.totalCount).toBeLessThanOrEqual(POOL_MAX);
}

async function expectLost(work: () => Promise<unknown>, code?: string) {
	const { error } = await rejection(work);
	const typed = unavailable(error);
	expect(typed?.reason).toBe("connection_lost");
	if (code !== undefined) expect(typed?.sourceCode).toBe(code);
}

describe("a connection the server ended inside a transaction is discarded, not pooled", () => {
	for (const [label, code] of [
		["the idle-in-transaction limit (25P03)", "25P03"],
		["a terminated backend (57P01)", "57P01"],
		["an admin shutdown seen as a connection failure (08006)", "08006"],
	] as const)
		test(
			`${label}, read by the active statement before the socket ends`,
			TEST,
			async () => {
				const r = await rig((s) =>
					s.includes("fail_lost") ? fatalKeepOpen(code) : undefined,
				);
				for (let round = 0; round < ROUNDS; round++) {
					await expectLost(
						() =>
							r.handle.db.transaction(async (tx) => {
								await tx.execute(sql`select 1`);
								await tx.execute(sql`select fail_lost`);
							}),
						code,
					);
					expect(r.handle.health?.().ok).toBe(false);
					await expectServed(r);
				}
				await expectFullPool(r);
			},
		);

	test(
		"a FATAL followed by the server closing the socket (the race seen on the real server)",
		TEST,
		async () => {
			const r = await rig((s) =>
				s.includes("fail_lost") ? errorAction("25P03", "FATAL") : undefined,
			);
			for (let round = 0; round < ROUNDS; round++) {
				await expectLost(() =>
					r.handle.db.transaction(async (tx) => {
						await tx.execute(sql`select fail_lost`);
					}),
				);
				await expectServed(r);
			}
			await expectFullPool(r);
		},
	);

	test("a connection reset inside a transaction (pin)", TEST, async () => {
		const r = await rig((s) => (s.includes("fail_lost") ? DROP : undefined));
		for (let round = 0; round < ROUNDS; round++) {
			await expectLost(() =>
				r.handle.db.transaction(async (tx) => {
					await tx.execute(sql`select fail_lost`);
				}),
			);
			await expectServed(r);
		}
		await expectFullPool(r);
	});
});

describe("outside a transaction", () => {
	test(
		"a plain statement answered with a connection-state code, socket still open",
		TEST,
		async () => {
			const r = await rig((s) =>
				s.includes("fail_lost") ? fatalKeepOpen("57P01") : undefined,
			);
			for (let round = 0; round < ROUNDS; round++) {
				await expectLost(
					() => r.handle.db.execute(sql`select fail_lost`),
					"57P01",
				);
				await expectServed(r);
			}
			await expectFullPool(r);
		},
	);

	test(
		"a plain statement whose connection is reset mid-statement (pin)",
		TEST,
		async () => {
			const r = await rig((s) => (s.includes("fail_lost") ? DROP : undefined));
			for (let round = 0; round < ROUNDS; round++) {
				await expectLost(() => r.handle.db.execute(sql`select fail_lost`));
				await expectServed(r);
			}
			await expectFullPool(r);
		},
	);

	test("a connection lost while idle in the pool (pin)", TEST, async () => {
		const r = await rig(() => undefined);
		for (let round = 0; round < ROUNDS; round++) {
			await r.handle.db.execute(sql`select 1`);
			const idle = fake?.connections.filter((c) => !c.closed) ?? [];
			expect(idle.length).toBeGreaterThan(0);
			for (const c of idle) {
				r.dead.add(c.id);
				c.fatal("57P01");
			}
			await until(() => r.pool.idleCount === 0);
			await expectServed(r);
		}
		await expectFullPool(r);
	});
});
