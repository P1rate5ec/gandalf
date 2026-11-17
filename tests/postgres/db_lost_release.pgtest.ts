import { type SQL, sql } from "drizzle-orm";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	captureLogger,
	clientOf,
	openPg,
	rejection,
	unavailable,
} from "../support/db_edge.js";
import { until } from "../support/until.js";
import {
	createScratchDatabase,
	type ScratchDatabase,
	startProxy,
	type TcpProxy,
	urlFor,
} from "./db_edge_support.js";

/**
 * A connection the server ended must never go back into the pool (coordinator's defect
 * report, found by the caps lane's proofs), on a real PostgreSQL server (`pnpm test:pg`).
 *
 * When the server ends a connection while a statement of a drizzle transaction is active
 * (the idle-in-transaction limit fired while the event loop was stalled, an operator
 * terminated the backend), the client reads the FATAL error before the socket's end and
 * drizzle releases the client without an error, so the pool kept the dead connection and
 * the next query from any caller failed with a typed connection_lost.
 *
 * Each way of losing the connection, several rounds (more than the pool's maximum):
 * the caller gets the typed error; the next queries all succeed, on other backends; health
 * recovers on the first success; then a full pool of concurrent queries still runs.
 */

const LIMITS = {
	connectTimeoutMs: 2_000,
	// Long enough that a statement is always still running when the test ends its connection.
	statementTimeoutMs: 20_000,
	lockTimeoutMs: 500,
	readDeadlineMs: 25_000,
	idleInTransactionTimeoutMs: 300,
	maintenanceTimeoutMs: 30_000,
};
const PROOF = { timeout: 120_000 };
const POOL_MAX = 2;
const ROUNDS = POOL_MAX * 2 + 1;
const FOLLOWERS = 4;
/** Longer than the idle-in-transaction limit, so the server ends the session during it. */
const STALL_MS = 1_200;

let scratch: ScratchDatabase;
let proxy: TcpProxy;
const handles: { close(): Promise<void> }[] = [];

beforeAll(async () => {
	scratch = await createScratchDatabase();
	proxy = await startProxy();
});

afterAll(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await proxy?.close();
	await scratch?.drop();
});

type Handle = Awaited<ReturnType<typeof openPg>>;

async function open(viaProxy = false): Promise<Handle> {
	const url = viaProxy
		? urlFor(scratch.name, proxy.port)
		: urlFor(scratch.name);
	const log = captureLogger();
	const handle = await openPg(url, {
		limits: LIMITS,
		poolMax: POOL_MAX,
		logger: log.logger,
	});
	handles.push(handle);
	return handle;
}

const poolOf = (handle: Handle) => clientOf(handle) as pg.Pool;

async function pidOn(db: {
	execute(q: SQL): Promise<unknown>;
}): Promise<number> {
	const result = (await db.execute(sql`select pg_backend_pid() as pid`)) as {
		rows: { pid: number }[];
	};
	const pid = result.rows[0]?.pid;
	if (typeof pid !== "number") throw new Error("no backend pid");
	return pid;
}

/** The seconds a statement sleeps; it is always ended by the test well before. */
const SLEEP = "pg_sleep(15)";

/**
 * Starts a drizzle query now (drizzle runs a query only once it is awaited) and settles to
 * its error, or undefined; nothing is left to reject unhandled while the test acts.
 */
function start(query: PromiseLike<unknown>): Promise<unknown> {
	return Promise.resolve(query).then(
		() => undefined,
		(error: unknown) => error,
	);
}

async function rethrow(settled: Promise<unknown>): Promise<void> {
	const error = await settled;
	if (error !== undefined) throw error;
}

/** Resolves once backend `pid` is running a statement. */
async function untilActive(pid: number): Promise<void> {
	// No deadline of its own: the proof's timeout is the only one.
	for (;;) {
		const rows = await scratch.admin(
			"select 1 from pg_stat_activity where pid = $1 and state = 'active'",
			[pid],
		);
		if (rows.length > 0) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

/** The backend running a statement that carries `marker`, once it is running. */
async function backendRunning(marker: string): Promise<number> {
	// No deadline of its own: the proof's timeout is the only one.
	for (;;) {
		const rows = (await scratch.admin(
			"select pid from pg_stat_activity where datname = current_database() and state = 'active' and query like $1 and pid <> pg_backend_pid()",
			[`%${marker}%`],
		)) as { pid: number }[];
		const found = rows[0]?.pid;
		if (found !== undefined) return found;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

const terminate = (pid: number) =>
	scratch.admin("select pg_terminate_backend($1)", [pid]);

function stall(ms: number): void {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		// A blocked event loop: the server's error and end wait unread in the socket.
	}
}

async function expectLost(
	work: () => Promise<unknown>,
	code?: string,
): Promise<void> {
	const { error } = await rejection(work);
	const typed = unavailable(error);
	expect(typed?.reason).toBe("connection_lost");
	if (code !== undefined) expect(typed?.sourceCode).toBe(code);
}

/** The queries after a loss: all succeed, none on a dead backend, health back at once. */
async function expectServed(handle: Handle, dead: Set<number>): Promise<void> {
	for (let i = 0; i < FOLLOWERS; i++) {
		const pid = await pidOn(handle.db);
		expect(dead.has(pid), `backend ${pid} was ended`).toBe(false);
		if (i === 0) expect(handle.health?.()).toEqual({ ok: true });
	}
	expect(poolOf(handle).totalCount).toBeLessThanOrEqual(POOL_MAX);
}

/** Every slot still works: a full pool of concurrent statements, then one more. */
async function expectFullPool(handle: Handle): Promise<void> {
	await Promise.all(
		Array.from({ length: POOL_MAX + 1 }, () =>
			handle.db.execute(sql`select pg_sleep(0.05)`),
		),
	);
	expect(poolOf(handle).totalCount).toBeLessThanOrEqual(POOL_MAX);
}

describe("(PostgreSQL) a connection the server ended inside a transaction is discarded", () => {
	test(
		"the idle-in-transaction limit fires while the event loop is stalled (25P03)",
		PROOF,
		async () => {
			const handle = await open();
			const dead = new Set<number>();
			for (let round = 0; round < ROUNDS; round++) {
				await expectLost(
					() =>
						handle.db.transaction(async (tx) => {
							dead.add(await pidOn(tx));
							stall(STALL_MS);
							await tx.execute(sql`select 1`);
						}),
					"25P03",
				);
				await expectServed(handle, dead);
			}
			await expectFullPool(handle);
		},
	);

	test(
		"an operator terminates the backend during a statement (57P01)",
		PROOF,
		async () => {
			const handle = await open();
			const dead = new Set<number>();
			for (let round = 0; round < ROUNDS; round++) {
				await expectLost(
					() =>
						handle.db.transaction(async (tx) => {
							const pid = await pidOn(tx);
							dead.add(pid);
							const running = start(tx.execute(sql.raw(`select ${SLEEP}`)));
							await untilActive(pid);
							await terminate(pid);
							await rethrow(running);
						}),
					"57P01",
				);
				await expectServed(handle, dead);
			}
			await expectFullPool(handle);
		},
	);

	test("the connection is reset during a statement (pin)", PROOF, async () => {
		const handle = await open(true);
		const dead = new Set<number>();
		for (let round = 0; round < ROUNDS; round++) {
			await expectLost(() =>
				handle.db.transaction(async (tx) => {
					const pid = await pidOn(tx);
					dead.add(pid);
					const running = start(tx.execute(sql.raw(`select ${SLEEP}`)));
					await untilActive(pid);
					proxy.cut();
					await rethrow(running);
				}),
			);
			await expectServed(handle, dead);
		}
		await expectFullPool(handle);
	});
});

describe("(PostgreSQL) outside a transaction", () => {
	test(
		"a plain statement whose backend is terminated mid-statement (57P01)",
		PROOF,
		async () => {
			const handle = await open();
			const dead = new Set<number>();
			for (let round = 0; round < ROUNDS; round++) {
				const marker = `lost_plain_${round}`;
				await expectLost(async () => {
					const running = start(
						handle.db.execute(sql.raw(`select ${SLEEP} /* ${marker} */`)),
					);
					const pid = await backendRunning(marker);
					dead.add(pid);
					await terminate(pid);
					await rethrow(running);
				}, "57P01");
				await expectServed(handle, dead);
			}
			await expectFullPool(handle);
		},
	);

	test(
		"a connection terminated while idle in the pool (pin)",
		PROOF,
		async () => {
			const handle = await open();
			const dead = new Set<number>();
			for (let round = 0; round < ROUNDS; round++) {
				const pid = await pidOn(handle.db);
				dead.add(pid);
				await terminate(pid);
				await until(() => poolOf(handle).idleCount === 0);
				await expectServed(handle, dead);
			}
			await expectFullPool(handle);
		},
	);
});
