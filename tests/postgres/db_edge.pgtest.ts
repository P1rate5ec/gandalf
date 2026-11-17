import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as client from "../../src/db/client.js";
import { isDatabaseUnavailable } from "../../src/receptionist/dependency_error.js";
import {
	captureLogger,
	clientOf,
	openPg,
	rejection,
	unavailable,
	watchProcess,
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
 * CORE-9 / SEC-1, D-031 on a real PostgreSQL server (`pnpm test:pg`): DB-2 (bounds), DB-3
 * (a dropped connection mid-transaction applies nothing), DB-4 (the idle-in-transaction
 * limit), DB-1 and DB-8 (the maintenance timeout). Silence and drops are made by a
 * loopback proxy in front of the server, never by touching the server.
 */

const LIMITS = {
	connectTimeoutMs: 1_000,
	statementTimeoutMs: 500,
	lockTimeoutMs: 250,
	readDeadlineMs: 1_000,
	idleInTransactionTimeoutMs: 1_000,
	maintenanceTimeoutMs: 5_000,
};
const PROOF = { timeout: 60_000 };

let scratch: ScratchDatabase;
let proxy: TcpProxy;
const handles: { close(): Promise<void> }[] = [];

beforeAll(async () => {
	scratch = await createScratchDatabase();
	await scratch.admin(
		"create table edge_rows (id int primary key, v text not null default '')",
	);
	await scratch.admin("insert into edge_rows (id) values (1)");
	proxy = await startProxy();
});

afterAll(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await proxy?.close();
	await scratch?.drop();
});

async function open(
	viaProxy: boolean,
	extra: Record<string, unknown> = {},
): Promise<Awaited<ReturnType<typeof openPg>>> {
	const url = viaProxy
		? urlFor(scratch.name, proxy.port)
		: urlFor(scratch.name);
	const handle = await openPg(url, { limits: LIMITS, ...extra });
	handles.push(handle);
	return handle;
}

const committed = async (ids: number[]): Promise<number> => {
	const rows = await scratch.admin(
		"select count(*)::int as n from edge_rows where id = any($1::int[])",
		[ids],
	);
	return Number(rows[0]?.n);
};

describe("DB-2 (PostgreSQL) every query is bounded", () => {
	test(
		"DB-2 (PostgreSQL) a server that goes silent mid-query ends typed at the read deadline; health recovers only on a real query",
		PROOF,
		async () => {
			const handle = await open(true);
			await handle.db.execute(sql`select 1`);
			expect(handle.health?.()).toEqual({ ok: true });
			const before = proxy.accepted;
			proxy.freeze();
			const { error, ms } = await rejection(() =>
				handle.db.execute(sql`select 2`),
			);
			proxy.thaw();
			expect(unavailable(error)?.reason).toBe("read_deadline");
			expect(isDatabaseUnavailable(error)).toBe(true);
			expect(ms).toBeGreaterThanOrEqual(LIMITS.readDeadlineMs - 25);
			expect(ms).toBeLessThan(LIMITS.readDeadlineMs + 10_000);
			expect(handle.health?.()).toEqual({ ok: false, reason: "read_deadline" });
			await handle.db.execute(sql`select 3`);
			expect(proxy.accepted).toBeGreaterThan(before);
			expect(handle.health?.()).toEqual({ ok: true });
		},
	);

	test(
		"DB-2 (PostgreSQL) the server's statement timeout (57014) is a typed outage and the connection stays usable",
		PROOF,
		async () => {
			const handle = await open(false);
			const shown = await handle.db.execute(
				sql`select setting from pg_settings where name = 'statement_timeout'`,
			);
			expect(shown.rows[0]).toEqual({
				setting: String(LIMITS.statementTimeoutMs),
			});
			const { error } = await rejection(() =>
				handle.db.execute(sql`select pg_sleep(3)`),
			);
			expect(unavailable(error)?.reason).toBe("statement_timeout");
			expect(unavailable(error)?.sourceCode).toBe("57014");
			expect(isDatabaseUnavailable(error)).toBe(true);
			await expect(handle.db.execute(sql`select 1`)).resolves.toBeDefined();
		},
	);

	test(
		"DB-2 (PostgreSQL) a lock wait longer than the statement timeout takes the outage path",
		PROOF,
		async () => {
			const handle = await open(false);
			const holder = new pg.Client({ connectionString: urlFor(scratch.name) });
			holder.on("error", () => undefined);
			await holder.connect();
			try {
				await holder.query("begin");
				await holder.query("select * from edge_rows where id = 1 for update");
				const { error } = await rejection(() =>
					handle.db.execute(
						sql`update edge_rows set v = 'waited' where id = 1`,
					),
				);
				// DR-6 supersedes "statement_timeout": the lock timeout, set below the statement
				// timeout, now ends the wait first and names it.
				expect(unavailable(error)?.reason).toBe("lock_timeout");
				expect(isDatabaseUnavailable(error)).toBe(true);
			} finally {
				await holder.query("rollback").catch(() => undefined);
				await holder.end();
			}
		},
	);

	test(
		"DB-2 (PostgreSQL) a connection that is accepted and never answered ends at the connect timeout",
		PROOF,
		async () => {
			proxy.blackhole(true);
			try {
				const handle = await open(true);
				const { error, ms } = await rejection(() =>
					handle.db.execute(sql`select 1`),
				);
				expect(unavailable(error)?.reason).toBe("connect_timeout");
				expect(isDatabaseUnavailable(error)).toBe(true);
				expect(ms).toBeGreaterThanOrEqual(LIMITS.connectTimeoutMs - 25);
			} finally {
				proxy.blackhole(false);
			}
		},
	);
});

describe("DB-3 (PostgreSQL) a connection dropped mid-transaction applies nothing", () => {
	test(
		"DB-3 (PostgreSQL) the connection is cut between two statements of a transaction",
		PROOF,
		async () => {
			const handle = await open(true);
			const watched = await watchProcess(() =>
				rejection(() =>
					handle.db.transaction(async (tx) => {
						await tx.execute(sql`insert into edge_rows (id) values (100)`);
						proxy.cut();
						await tx.execute(sql`insert into edge_rows (id) values (101)`);
					}),
				),
			);
			expect(watched.uncaught).toEqual([]);
			expect(watched.unhandled).toEqual([]);
			expect(isDatabaseUnavailable(watched.result.error)).toBe(true);
			expect(unavailable(watched.result.error)).toBeDefined();
			expect(await committed([100, 101])).toBe(0);
		},
	);

	test(
		"DB-3 (PostgreSQL) the backend is terminated while the transaction is idle",
		PROOF,
		async () => {
			const handle = await open(false);
			const watched = await watchProcess(() =>
				rejection(() =>
					handle.db.transaction(async (tx) => {
						await tx.execute(sql`insert into edge_rows (id) values (200)`);
						const pid = (await tx.execute(sql`select pg_backend_pid() as pid`))
							.rows[0]?.pid;
						await scratch.admin("select pg_terminate_backend($1::int)", [pid]);
						await new Promise((resolve) => setTimeout(resolve, 100));
						await tx.execute(sql`insert into edge_rows (id) values (201)`);
					}),
				),
			);
			expect(watched.uncaught).toEqual([]);
			expect(watched.unhandled).toEqual([]);
			expect(isDatabaseUnavailable(watched.result.error)).toBe(true);
			expect(unavailable(watched.result.error)?.reason).toBe("connection_lost");
			expect(await committed([200, 201])).toBe(0);
		},
	);

	test(
		"DB-3 (PostgreSQL) the backend is terminated in the middle of a statement",
		PROOF,
		async () => {
			const handle = await open(false, {
				limits: {
					...LIMITS,
					statementTimeoutMs: 5_000,
					readDeadlineMs: 6_000,
					maintenanceTimeoutMs: 10_000,
				},
			});
			let pid: unknown;
			const watched = await watchProcess(() =>
				rejection(() =>
					handle.db.transaction(async (tx) => {
						await tx.execute(sql`insert into edge_rows (id) values (300)`);
						pid = (await tx.execute(sql`select pg_backend_pid() as pid`))
							.rows[0]?.pid;
						// drizzle's builders are lazy: Promise.resolve starts the statement now.
						const sleeping = Promise.resolve(
							tx.execute(sql`select pg_sleep(4)`),
						);
						sleeping.catch(() => undefined);
						let active = false;
						while (!active) {
							await new Promise((resolve) => setTimeout(resolve, 20));
							const rows = await scratch.admin(
								"select state from pg_stat_activity where pid = $1::int",
								[pid],
							);
							active = rows[0]?.state === "active";
						}
						await scratch.admin("select pg_terminate_backend($1::int)", [pid]);
						await sleeping;
					}),
				),
			);
			expect(watched.uncaught).toEqual([]);
			expect(watched.unhandled).toEqual([]);
			expect(isDatabaseUnavailable(watched.result.error)).toBe(true);
			// DR-5: typed by the client as a lost connection (57P01 from the server), not
			// merely recognised by the outage path's own code list.
			const typed = unavailable(watched.result.error);
			expect(typed?.reason).toBe("connection_lost");
			expect(typed?.sourceCode).toBe("57P01");
			expect(await committed([300])).toBe(0);
		},
	);
});

describe("DB-4 (PostgreSQL) the idle-in-transaction limit", () => {
	test(
		"DB-4 (PostgreSQL) runtime connections carry the limit",
		PROOF,
		async () => {
			const handle = await open(false);
			const shown = await handle.db.execute(
				sql`select setting from pg_settings where name = 'idle_in_transaction_session_timeout'`,
			);
			expect(shown.rows[0]).toEqual({
				setting: String(LIMITS.idleInTransactionTimeoutMs),
			});
		},
	);

	test(
		"DB-4 (PostgreSQL) a transaction left idle loses its backend and its locks; the caller gets a typed error, not a crash",
		PROOF,
		async () => {
			const handle = await open(false, { logger: captureLogger().logger });
			const prober = new pg.Client({ connectionString: urlFor(scratch.name) });
			prober.on("error", () => undefined);
			await prober.connect();
			try {
				const watched = await watchProcess(() =>
					rejection(() =>
						handle.db.transaction(async (tx) => {
							await tx.execute(
								sql`select * from edge_rows where id = 1 for update`,
							);
							// Wait for the condition itself: the row lock is released by the server.
							let free = false;
							while (!free) {
								await new Promise((resolve) => setTimeout(resolve, 100));
								await prober.query("begin");
								free = await prober
									.query(
										"select * from edge_rows where id = 1 for update nowait",
									)
									.then(
										() => true,
										() => false,
									);
								await prober.query("rollback");
							}
							await tx.execute(
								sql`update edge_rows set v = 'late' where id = 1`,
							);
						}),
					),
				);
				expect(watched.uncaught).toEqual([]);
				expect(watched.unhandled).toEqual([]);
				expect(isDatabaseUnavailable(watched.result.error)).toBe(true);
				expect(unavailable(watched.result.error)?.reason).toBe(
					"connection_lost",
				);
				const rows = await scratch.admin(
					"select v from edge_rows where id = 1",
				);
				expect(rows[0]?.v).toBe("");
			} finally {
				await prober.end();
			}
		},
	);
});

describe("DB-1 (PostgreSQL) an idle backend terminated by an operator", () => {
	test(
		"DB-1 (PostgreSQL) is logged, never thrown, and the pool recovers",
		PROOF,
		async () => {
			const log = captureLogger();
			const handle = await open(false, { logger: log.logger });
			const pid = (await handle.db.execute(sql`select pg_backend_pid() as pid`))
				.rows[0]?.pid;
			const pool = clientOf(handle) as { idleCount: number };
			await until(() => pool.idleCount === 1);
			const watched = await watchProcess(async () => {
				await scratch.admin("select pg_terminate_backend($1::int)", [pid]);
				await until(() => log.entries.length > 0);
				await handle.db.execute(sql`select 1`);
			});
			expect(watched.uncaught).toEqual([]);
			expect(log.entries[0]?.fields.code).toBe("57P01");
		},
	);
});

/** A drizzle migrations folder with one migration of these statements. */
function migrationsFolder(statements: readonly string[]): string {
	const dir = mkdtempSync(join(tmpdir(), "db-edge-pg-migrations-"));
	mkdirSync(join(dir, "meta"));
	writeFileSync(
		join(dir, "meta", "_journal.json"),
		JSON.stringify({
			version: "7",
			dialect: "postgresql",
			entries: [
				{
					idx: 0,
					version: "7",
					when: 1_700_000_000_000,
					tag: "0000_edge",
					breakpoints: true,
				},
			],
		}),
	);
	writeFileSync(
		join(dir, "0000_edge.sql"),
		statements.join("\n--> statement-breakpoint\n"),
	);
	return dir;
}

type Migrate = (
	db: unknown,
	options?: { migrationsFolder?: string },
) => Promise<void>;
const migrate = client.migrate as unknown as Migrate;

describe("DB-8 (PostgreSQL) the start-up migration's maintenance timeout", () => {
	test(
		"DB-8 (PostgreSQL) a migration slower than the per-turn statement timeout completes, under the maintenance value",
		PROOF,
		async () => {
			const db = await createScratchDatabase();
			const folder = migrationsFolder([
				"select pg_sleep(0.8)",
				"create table maint_probe as select current_setting('statement_timeout') as v",
			]);
			try {
				const handle = await openPg(urlFor(db.name), { limits: LIMITS });
				try {
					await migrate(handle.db, { migrationsFolder: folder });
					// Per-turn queries afterwards still carry the per-turn limit.
					const turn = await handle.db.execute(
						sql`select setting from pg_settings where name = 'statement_timeout'`,
					);
					expect(turn.rows[0]).toEqual({
						setting: String(LIMITS.statementTimeoutMs),
					});
				} finally {
					await handle.close();
				}
				const rows = await db.admin("select v from maint_probe");
				expect(rows[0]?.v).toBe(`${LIMITS.maintenanceTimeoutMs / 1000}s`);
			} finally {
				rmSync(folder, { recursive: true, force: true });
				await db.drop();
			}
		},
	);

	test(
		"DB-8 (PostgreSQL) a migration longer than the maintenance timeout is cancelled, typed, and leaves nothing applied",
		PROOF,
		async () => {
			const db = await createScratchDatabase();
			const folder = migrationsFolder([
				"create table never_applied (id int)",
				"select pg_sleep(4)",
			]);
			const limits = { ...LIMITS, maintenanceTimeoutMs: 1_000 };
			try {
				const handle = await openPg(urlFor(db.name), { limits });
				try {
					const { error } = await rejection(() =>
						migrate(handle.db, { migrationsFolder: folder }),
					);
					expect(unavailable(error)?.reason).toBe("statement_timeout");
					expect(isDatabaseUnavailable(error)).toBe(true);
				} finally {
					await handle.close();
				}
				const rows = await db.admin(
					"select to_regclass('public.never_applied') is null as absent",
				);
				expect(rows[0]?.absent).toBe(true);
			} finally {
				rmSync(folder, { recursive: true, force: true });
				await db.drop();
			}
		},
	);

	test("DB-8 (PostgreSQL) the repository's own migrations apply through the client when every round trip takes longer than the per-turn read deadline (DR-5)", {
		timeout: 180_000,
	}, async () => {
		// Every reply from the server is held for longer than the per-turn read deadline,
		// so any migration statement run under the per-turn limits ends in read_deadline.
		// Only the maintenance session's longer deadline lets the migrations through.
		const slow = await startProxy({ replyDelayMs: 300 });
		const db = await createScratchDatabase();
		const limits = {
			...LIMITS,
			statementTimeoutMs: 100,
			lockTimeoutMs: 50,
			readDeadlineMs: 200,
			connectTimeoutMs: 5_000,
		};
		try {
			const handle = await openPg(urlFor(db.name, slow.port), { limits });
			try {
				// Control: a per-turn query through the same link misses its deadline.
				const control = await rejection(() => handle.db.execute(sql`select 1`));
				expect(unavailable(control.error)?.reason).toBe("read_deadline");
				await client.migrate(handle.db);
			} finally {
				await handle.close();
			}
			const rows = await db.admin(
				"select to_regclass('public.calls') is not null as present",
			);
			expect(rows[0]).toEqual({ present: true });
		} finally {
			await slow.close();
			await db.drop();
		}
	});
});
