import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { isDatabaseUnavailable } from "../../../src/receptionist/dependency_error.js";
import {
	captureLogger,
	clientOf,
	FAST_LIMITS,
	inChain,
	openPg,
	rejection,
	unavailable,
	watchProcess,
} from "../../support/db_edge.js";
import {
	DROP,
	errorAction,
	type FakePgServer,
	OK,
	SILENT,
	startFakePgServer,
} from "../../support/fake_pg_server.js";
import { until } from "../../support/until.js";

/**
 * CORE-9 / SEC-1 and D-031, proved against a fake PostgreSQL server on loopback: the
 * database client can neither crash the process nor hang a turn. The real-server proofs
 * of DB-2, DB-3 and DB-4 are tests/postgres/db_edge.pgtest.ts.
 */

const BOUND_TEST = { timeout: 20_000 };
/** A bound must not fire early; timers may run a few milliseconds short of their delay. */
const EARLY_MS = 25;

let fake: FakePgServer | undefined;
const handles: { close(): Promise<void> }[] = [];

afterEach(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await fake?.close();
	fake = undefined;
});

async function server(
	respond?: Parameters<typeof startFakePgServer>[0],
): Promise<FakePgServer> {
	fake = await startFakePgServer(respond);
	return fake;
}

async function open(
	url: string,
	options: Record<string, unknown> = {},
): Promise<Awaited<ReturnType<typeof openPg>>> {
	const handle = await openPg(url, options);
	handles.push(handle);
	return handle;
}

const hangs = (s: string) => s.includes("hang");

describe("DB-1 an idle pooled connection's error never crashes the process", () => {
	test(
		"DB-1 a dropped idle connection is logged without secrets and the pool recovers",
		BOUND_TEST,
		async () => {
			const f = await server();
			const log = captureLogger();
			const handle = await open(f.url("Pw-Idle-Secret"), {
				logger: log.logger,
			});
			const pool = clientOf(handle) as { idleCount: number };
			const { uncaught, unhandled } = await watchProcess(async () => {
				await handle.db.execute(sql`select 1`);
				await until(() => pool.idleCount === 1);
				f.connections[0]?.drop();
				await until(() => log.entries.length > 0);
				// The pool recovers: the next query opens a new connection and succeeds.
				await handle.db.execute(sql`select 2`);
			});
			expect(uncaught).toEqual([]);
			expect(unhandled).toEqual([]);
			expect(f.connections).toHaveLength(2);
			const text = JSON.stringify(log.entries);
			expect(text).not.toContain("Pw-Idle-Secret");
			expect(text).not.toContain(f.url("Pw-Idle-Secret"));
			expect(text).not.toContain(String(f.port));
			expect(log.entries[0]?.fields).toHaveProperty("error_class");
			// Only the event, the error's class and its plain code are logged.
			for (const entry of log.entries)
				for (const key of Object.keys(entry.fields))
					expect(["code", "error_class", "event", "reason"]).toContain(key);
		},
	);

	test(
		"DB-1 an operator terminating an idle backend (FATAL 57P01) is logged with its code",
		BOUND_TEST,
		async () => {
			const f = await server();
			const log = captureLogger();
			const handle = await open(f.url(), { logger: log.logger });
			const pool = clientOf(handle) as { idleCount: number };
			const { uncaught } = await watchProcess(async () => {
				await handle.db.execute(sql`select 1`);
				await until(() => pool.idleCount === 1);
				f.connections[0]?.fatal("57P01");
				await until(() => log.entries.length > 0);
				await handle.db.execute(sql`select 2`);
			});
			expect(uncaught).toEqual([]);
			expect(log.entries.some((e) => e.fields.code === "57P01")).toBe(true);
		},
	);

	test("DB-1 the pool has an error listener from the start", async () => {
		const f = await server();
		const handle = await open(f.url());
		const pool = clientOf(handle) as {
			listenerCount(event: string): number;
		};
		expect(pool.listenerCount("error")).toBeGreaterThan(0);
	});
});

describe("DB-2 every query a turn makes is bounded", () => {
	test(
		"DB-2 connect timeout: a server that accepts TCP and never answers the start-up",
		BOUND_TEST,
		async () => {
			const f = await server();
			f.startup = "silent";
			const handle = await open(f.url());
			const { error, ms } = await rejection(() =>
				handle.db.execute(sql`select 1`),
			);
			expect(unavailable(error)?.reason).toBe("connect_timeout");
			expect(unavailable(error)?.code).toBe("08001");
			expect(isDatabaseUnavailable(error)).toBe(true);
			expect(ms).toBeGreaterThanOrEqual(
				FAST_LIMITS.connectTimeoutMs - EARLY_MS,
			);
		},
	);

	test(
		"DB-2 connect timeout: waiting for a pooled connection is bounded too",
		BOUND_TEST,
		async () => {
			const f = await server();
			const handle = await open(f.url(), { poolMax: 1 });
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			const holder = handle.db.transaction(async (tx) => {
				await tx.execute(sql`select 'held'`);
				await gate;
			});
			await until(
				() => f.connections[0]?.statements.includes("select 'held'") === true,
			);
			const { error, ms } = await rejection(() =>
				handle.db.execute(sql`select 'waits'`),
			);
			release();
			await holder;
			expect(unavailable(error)?.reason).toBe("connect_timeout");
			expect(isDatabaseUnavailable(error)).toBe(true);
			expect(ms).toBeGreaterThanOrEqual(
				FAST_LIMITS.connectTimeoutMs - EARLY_MS,
			);
		},
	);

	test(
		"DB-2 read deadline: a server that goes silent mid-query ends the query typed, and the dead connection is discarded",
		BOUND_TEST,
		async () => {
			const f = await server({ respond: (s) => (hangs(s) ? SILENT : OK) });
			const handle = await open(f.url());
			await handle.db.execute(sql`select 1`);
			const { error, ms } = await rejection(() =>
				handle.db.execute(sql`select 'hang'`),
			);
			expect(unavailable(error)?.reason).toBe("read_deadline");
			expect(unavailable(error)?.code).toBe("08006");
			expect(isDatabaseUnavailable(error)).toBe(true);
			expect(ms).toBeGreaterThanOrEqual(FAST_LIMITS.readDeadlineMs - EARLY_MS);
			await until(() => f.connections[0]?.closed === true);
			await handle.db.execute(sql`select 3`);
			expect(f.connections).toHaveLength(2);
		},
	);

	test(
		"DB-2 read deadline: silence inside a transaction ends the transaction typed",
		BOUND_TEST,
		async () => {
			const f = await server({ respond: (s) => (hangs(s) ? SILENT : OK) });
			const handle = await open(f.url());
			const { result } = await watchProcess(() =>
				rejection(() =>
					handle.db.transaction(async (tx) => {
						await tx.execute(sql`select 'inside'`);
						await tx.execute(sql`select 'hang'`);
					}),
				),
			);
			expect(isDatabaseUnavailable(result.error)).toBe(true);
			expect(unavailable(result.error)).toBeDefined();
			expect(f.connections[0]?.statements).not.toContain("commit");
		},
	);

	test(
		"DB-2 statement timeout: a server-side cancel (57014) is a typed outage and the connection stays usable",
		BOUND_TEST,
		async () => {
			const f = await server({
				respond: (s) => (s.includes("slow") ? errorAction("57014") : OK),
			});
			const handle = await open(f.url());
			const { error } = await rejection(() =>
				handle.db.execute(sql`select 'slow'`),
			);
			expect(unavailable(error)?.reason).toBe("statement_timeout");
			expect(unavailable(error)?.sourceCode).toBe("57014");
			expect(isDatabaseUnavailable(error)).toBe(true);
			await handle.db.execute(sql`select 4`);
			expect(f.connections).toHaveLength(1);
		},
	);

	test("DB-2 the statement timeout is sent at start-up on every connection", async () => {
		const f = await server();
		const handle = await open(f.url());
		await handle.db.execute(sql`select 1`);
		expect(f.connections[0]?.params.statement_timeout).toBe(
			String(FAST_LIMITS.statementTimeoutMs),
		);
	});

	test("DB-2 a refused connection is a typed outage", BOUND_TEST, async () => {
		const f = await server();
		const url = f.url();
		await f.close();
		fake = undefined;
		const handle = await open(url);
		const { error } = await rejection(() => handle.db.execute(sql`select 1`));
		expect(unavailable(error)?.reason).toBe("connect_failed");
		expect(unavailable(error)?.sourceCode).toBe("ECONNREFUSED");
		expect(isDatabaseUnavailable(error)).toBe(true);
	});

	test(
		"DB-2 a server that is starting up (FATAL 57P03 at start-up) is a typed outage",
		BOUND_TEST,
		async () => {
			const f = await server();
			f.startup = { fatal: "57P03" };
			const handle = await open(f.url());
			const { error } = await rejection(() => handle.db.execute(sql`select 1`));
			expect(unavailable(error)?.reason).toBe("connect_failed");
			expect(isDatabaseUnavailable(error)).toBe(true);
		},
	);

	test(
		"DB-2 (RE-3) a TLS misconfiguration is not an outage: it propagates as a configuration error",
		BOUND_TEST,
		async () => {
			const f = await server();
			const handle = await open(`${f.url()}?sslmode=no-verify`);
			const { error } = await rejection(() => handle.db.execute(sql`select 1`));
			expect(unavailable(error)).toBeUndefined();
			expect(isDatabaseUnavailable(error)).toBe(false);
		},
	);

	test(
		"DB-2 a refused login (28P01) is not an outage",
		BOUND_TEST,
		async () => {
			const f = await server();
			f.startup = { fatal: "28P01" };
			const handle = await open(f.url());
			const { error } = await rejection(() => handle.db.execute(sql`select 1`));
			expect(unavailable(error)).toBeUndefined();
			expect(isDatabaseUnavailable(error)).toBe(false);
		},
	);

	test("DB-2 an ordinary SQL error (23505) passes through unchanged", async () => {
		const f = await server({
			respond: (s) => (s.includes("dup") ? errorAction("23505") : OK),
		});
		const handle = await open(f.url());
		const { error } = await rejection(() =>
			handle.db.execute(sql`select 'dup'`),
		);
		expect(unavailable(error)).toBeUndefined();
		expect(isDatabaseUnavailable(error)).toBe(false);
		const code = (error as { cause?: { code?: string } }).cause?.code;
		expect(code).toBe("23505");
	});

	test("DB-2 a connection string that overrides a bound is refused", async () => {
		const f = await server();
		for (const param of [
			"statement_timeout=0",
			"idle_in_transaction_session_timeout=0",
			"query_timeout=1",
		]) {
			const { error } = await rejection(() =>
				openPg(`${f.url("Pw-Override")}?${param}`),
			);
			expect((error as Error).name).toBe("DatabaseConfigError");
			expect((error as Error).message).toContain(param.split("=")[0]);
			expect((error as Error).message).not.toContain("Pw-Override");
			expect(isDatabaseUnavailable(error)).toBe(false);
		}
	});
});

describe("DB-3 a connection dropped mid-transaction ends typed and applies nothing", () => {
	test(
		"DB-3 the server drops the connection under a statement inside a transaction",
		BOUND_TEST,
		async () => {
			const f = await server({
				respond: (s) => (s.includes("drop-here") ? DROP : OK),
			});
			const handle = await open(f.url());
			const watched = await watchProcess(() =>
				rejection(() =>
					handle.db.transaction(async (tx) => {
						await tx.execute(sql`insert into t values ('first')`);
						await tx.execute(sql`select 'drop-here'`);
					}),
				),
			);
			expect(watched.uncaught).toEqual([]);
			expect(watched.unhandled).toEqual([]);
			expect(isDatabaseUnavailable(watched.result.error)).toBe(true);
			expect(unavailable(watched.result.error)?.reason).toBe("connection_lost");
			expect(f.connections[0]?.statements).not.toContain("commit");
			// The pool recovers on a new connection.
			await handle.db.execute(sql`select 5`);
			expect(f.connections).toHaveLength(2);
		},
	);

	test(
		"DB-3 the backend is terminated while the transaction is idle between statements",
		BOUND_TEST,
		async () => {
			const f = await server();
			const handle = await open(f.url());
			const watched = await watchProcess(() =>
				rejection(() =>
					handle.db.transaction(async (tx) => {
						await tx.execute(sql`insert into t values ('first')`);
						f.connections[0]?.fatal("57P01");
						await until(() => f.connections[0]?.closed === true);
						await new Promise((resolve) => setTimeout(resolve, 20));
						await tx.execute(sql`select 'after'`);
					}),
				),
			);
			expect(watched.uncaught).toEqual([]);
			expect(watched.unhandled).toEqual([]);
			expect(isDatabaseUnavailable(watched.result.error)).toBe(true);
			expect(unavailable(watched.result.error)?.reason).toBe("connection_lost");
			expect(f.connections[0]?.statements).not.toContain("commit");
		},
	);
});

describe("DB-4 the idle-in-transaction limit is set on runtime connections", () => {
	test("DB-4 idle_in_transaction_session_timeout is sent at start-up", async () => {
		const f = await server();
		const handle = await open(f.url());
		await handle.db.execute(sql`select 1`);
		expect(f.connections[0]?.params.idle_in_transaction_session_timeout).toBe(
			String(FAST_LIMITS.idleInTransactionTimeoutMs),
		);
	});
});

describe("DB-5 health follows real query outcomes", () => {
	test(
		"DB-5 unhealthy after a failure; a connect or a wait does not restore it; a successful query does",
		BOUND_TEST,
		async () => {
			const f = await server({ respond: (s) => (hangs(s) ? SILENT : OK) });
			const handle = await open(f.url());
			expect(handle.health?.()).toEqual({ ok: false, reason: "unverified" });
			await handle.db.execute(sql`select 1`);
			expect(handle.health?.()).toEqual({ ok: true });
			await rejection(() => handle.db.execute(sql`select 'hang'`));
			expect(handle.health?.()).toEqual({ ok: false, reason: "read_deadline" });
			// A mere connect (checked out and released with no query) does not restore it.
			const pool = clientOf(handle) as {
				connect(): Promise<{ release(): void }>;
			};
			const c = await pool.connect();
			c.release();
			expect(handle.health?.()).toEqual({ ok: false, reason: "read_deadline" });
			// Nor does time passing.
			await new Promise((resolve) =>
				setTimeout(resolve, FAST_LIMITS.readDeadlineMs * 2),
			);
			expect(handle.health?.()).toEqual({ ok: false, reason: "read_deadline" });
			await handle.db.execute(sql`select 2`);
			expect(handle.health?.()).toEqual({ ok: true });
		},
	);

	test(
		"DB-5 an idle connection error makes the client unhealthy",
		BOUND_TEST,
		async () => {
			const f = await server();
			const handle = await open(f.url(), { logger: captureLogger().logger });
			const pool = clientOf(handle) as { idleCount: number };
			await handle.db.execute(sql`select 1`);
			await until(() => pool.idleCount === 1);
			f.connections[0]?.drop();
			await until(() => handle.health?.().ok === false);
			expect(handle.health?.()).toEqual({
				ok: false,
				reason: "connection_lost",
			});
		},
	);

	test("DB-5 an ordinary SQL error does not change health", async () => {
		const f = await server({
			respond: (s) => (s.includes("dup") ? errorAction("23505") : OK),
		});
		const handle = await open(f.url());
		await handle.db.execute(sql`select 1`);
		await rejection(() => handle.db.execute(sql`select 'dup'`));
		expect(handle.health?.()).toEqual({ ok: true });
	});

	test("DB-5 a closed client reports closed", async () => {
		const f = await server();
		const handle = await open(f.url());
		await handle.db.execute(sql`select 1`);
		await handle.close();
		expect(handle.health?.()).toEqual({ ok: false, reason: "closed" });
	});
});

describe("DB-6 using the client after close is a programming error, not an outage", () => {
	test("DB-6 every entry point refuses with DatabaseClosedError", async () => {
		const f = await server();
		const handle = await open(f.url());
		await handle.db.execute(sql`select 1`);
		await handle.close();
		await handle.close(); // idempotent
		const pool = clientOf(handle) as {
			query(text: string): Promise<unknown>;
			query(text: string, cb: (e: unknown) => void): void;
			connect(): Promise<unknown>;
			connect(cb: (e: unknown) => void): void;
		};
		const attempts: [string, () => Promise<unknown>][] = [
			["db.execute", () => handle.db.execute(sql`select 1`)],
			["db.transaction", () => handle.db.transaction(async () => undefined)],
			["pool.query", () => pool.query("select 1")],
			[
				"pool.query(cb)",
				() =>
					new Promise((resolve, reject) =>
						pool.query("select 1", (e) => (e ? reject(e) : resolve(e))),
					),
			],
			["pool.connect", () => pool.connect()],
			[
				"pool.connect(cb)",
				() =>
					new Promise((resolve, reject) =>
						pool.connect((e) => (e ? reject(e) : resolve(e))),
					),
			],
		];
		for (const [name, attempt] of attempts) {
			const { error } = await rejection(attempt);
			expect(inChain(error, "DatabaseClosedError"), name).toBeDefined();
			expect(isDatabaseUnavailable(error), name).toBe(false);
		}
	});

	test(
		"DB-6 a transaction in flight when close() is called still completes",
		BOUND_TEST,
		async () => {
			const f = await server();
			const handle = await open(f.url());
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			const tx = handle.db.transaction(async (t) => {
				await t.execute(sql`select 'a'`);
				await gate;
				await t.execute(sql`select 'b'`);
				return "done";
			});
			await until(
				() => f.connections[0]?.statements.includes("select 'a'") === true,
			);
			const closing = handle.close();
			release();
			await expect(tx).resolves.toBe("done");
			await closing;
			expect(f.connections[0]?.statements).toContain("commit");
		},
	);
});
