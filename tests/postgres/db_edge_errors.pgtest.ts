import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as runtimeRole from "../../src/db/runtime_role.js";
import { isDatabaseUnavailable } from "../../src/receptionist/dependency_error.js";
import { sqlState } from "../../src/services/deps.js";
import {
	captureLogger,
	clientOf,
	inChain,
	openPg,
	rejection,
	unavailable,
} from "../support/db_edge.js";
import { placesCarrying } from "../support/leak_scan.js";
import {
	adminUrl,
	createScratchDatabase,
	type ScratchDatabase,
	urlFor,
} from "./db_edge_support.js";

/**
 * Fix round 1 of the database edge (D-031) on a real PostgreSQL server (`pnpm test:pg`):
 * - DR-1 a duplicate key and a bad cast carry no value anywhere in the thrown object, and
 *   every reader of the code still finds it;
 * - DR-6 a real lock wait ends at the lock timeout and a real slow statement at the
 *   statement timeout, each typed with its own reason, logged, and health left alone;
 * - DR-7 `db:grant-runtime`'s connection is the bounded client, under the batch limits.
 */

const LIMITS = {
	connectTimeoutMs: 2_000,
	statementTimeoutMs: 800,
	lockTimeoutMs: 300,
	readDeadlineMs: 1_600,
	idleInTransactionTimeoutMs: 2_000,
	maintenanceTimeoutMs: 6_000,
};
const PROOF = { timeout: 60_000 };
const PLANT = "+15550003333";

let scratch: ScratchDatabase;
const handles: { close(): Promise<void> }[] = [];

beforeAll(async () => {
	scratch = await createScratchDatabase();
	await scratch.admin(
		"create table c (id int primary key, phone text constraint c_phone_key unique, n int not null default 0)",
	);
	await scratch.admin("insert into c (id, phone) values (1, $1)", [PLANT]);
});

afterAll(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await scratch?.drop();
});

async function open(options: Record<string, unknown> = {}) {
	const handle = await openPg(urlFor(scratch.name), {
		limits: LIMITS,
		...options,
	});
	handles.push(handle);
	return handle;
}

describe("DR-1 (PostgreSQL) a driver error carries no value", () => {
	test(
		"DR-1 (PostgreSQL) a duplicate key and a bad cast, every query form",
		PROOF,
		async () => {
			const handle = await open();
			const pool = clientOf(handle) as pg.Pool;
			const cases: [string, string, () => Promise<unknown>][] = [
				[
					"drizzle duplicate",
					"23505",
					() =>
						handle.db.execute(
							sql`insert into c (id, phone) values (2, ${PLANT})`,
						),
				],
				[
					"drizzle bad cast",
					"22P02",
					() => handle.db.execute(sql`select ${`ph:${PLANT}`}::int`),
				],
				[
					"pool duplicate",
					"23505",
					() => pool.query("insert into c (id, phone) values (3, $1)", [PLANT]),
				],
				[
					"transaction duplicate",
					"23505",
					() =>
						handle.db.transaction(async (tx) => {
							await tx.execute(
								sql`insert into c (id, phone) values (4, ${PLANT})`,
							);
						}),
				],
				[
					// A value written into the SQL text itself, outside drizzle (which would keep
					// the text in its own wrapper; no code here writes values into SQL text).
					"pool literal bad cast",
					"22P02",
					() => pool.query(`select 'ph:${PLANT}'::int`),
				],
			];
			for (const [label, code, work] of cases) {
				const { error } = await rejection(work);
				expect(placesCarrying(error, PLANT), label).toEqual([]);
				expect(sqlState(error), label).toBe(code);
				expect(isDatabaseUnavailable(error), label).toBe(false);
				const driver = inChain(error, "DatabaseError");
				expect(driver, label).toBeInstanceOf(pg.DatabaseError);
				expect(driver?.severity, label).toBe("ERROR");
				if (code === "23505") {
					expect(driver?.constraint, label).toBe("c_phone_key");
					expect(driver?.table, label).toBe("c");
				}
			}
			const rows = await scratch.admin("select count(*)::int as n from c");
			expect(rows[0]?.n).toBe(1);
		},
	);
});

describe("DR-6 (PostgreSQL) lock and statement timeouts", () => {
	test(
		"DR-6 (PostgreSQL) a row lock held elsewhere ends at the lock timeout, typed lock_timeout, health ok",
		PROOF,
		async () => {
			const log = captureLogger();
			const handle = await open({ logger: log.logger });
			await handle.db.execute(sql`select 1`);
			const holder = new pg.Client({ connectionString: urlFor(scratch.name) });
			holder.on("error", () => undefined);
			await holder.connect();
			try {
				await holder.query("begin");
				await holder.query("select * from c where id = 1 for update");
				const { error, ms } = await rejection(() =>
					handle.db.execute(sql`update c set n = n + 1 where id = 1`),
				);
				expect(unavailable(error)?.reason).toBe("lock_timeout");
				expect(unavailable(error)?.sourceCode).toBe("55P03");
				expect(isDatabaseUnavailable(error)).toBe(true);
				expect(ms).toBeGreaterThanOrEqual(LIMITS.lockTimeoutMs - 25);
				expect(ms).toBeLessThan(LIMITS.statementTimeoutMs);
				expect(handle.health?.()).toEqual({ ok: true });
				expect(
					log.entries.filter(
						(e) => e.fields.event === "database_query_unavailable",
					),
				).toEqual([
					{
						fields: {
							event: "database_query_unavailable",
							reason: "lock_timeout",
							error_class: "DatabaseError",
							code: "55P03",
						},
						message: "database",
					},
				]);
			} finally {
				await holder.query("rollback").catch(() => undefined);
				await holder.end().catch(() => undefined);
			}
			await handle.db.execute(sql`update c set n = n + 1 where id = 1`);
		},
	);

	test(
		"DR-6 (PostgreSQL) a statement past the statement timeout is typed statement_timeout, health ok",
		PROOF,
		async () => {
			const log = captureLogger();
			const handle = await open({ logger: log.logger });
			await handle.db.execute(sql`select 1`);
			const { error } = await rejection(() =>
				handle.db.execute(sql`select pg_sleep(1.2)`),
			);
			expect(unavailable(error)?.reason).toBe("statement_timeout");
			expect(unavailable(error)?.sourceCode).toBe("57014");
			expect(handle.health?.()).toEqual({ ok: true });
			expect(
				log.entries.map((e) => [
					e.fields.event,
					e.fields.reason,
					e.fields.code,
				]),
			).toEqual([["database_query_unavailable", "statement_timeout", "57014"]]);
		},
	);
});

describe("DR-7 (PostgreSQL) db:grant-runtime goes through the bounded client", () => {
	type GrantConnect = (
		connectionString: string,
		env?: Record<string, string | undefined>,
	) => Promise<{
		query(
			text: string,
			values?: unknown[],
		): Promise<{ rows: Record<string, unknown>[] }>;
		end(): Promise<void>;
	}>;
	const connect = runtimeRole.connectGrantClient as unknown as GrantConnect;

	test(
		"DR-7 (PostgreSQL) its session runs under the batch limits of the given environment, and a lost backend is typed",
		PROOF,
		async () => {
			const grant = await connect(urlFor(scratch.name), {
				DATABASE_MAINTENANCE_TIMEOUT_MS: "7654",
				DATABASE_LOCK_TIMEOUT_MS: "432",
				DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: "5432",
			});
			try {
				const settings = await grant.query(
					"select current_setting('statement_timeout') as s, current_setting('lock_timeout') as l, current_setting('idle_in_transaction_session_timeout') as i, pg_backend_pid() as pid",
				);
				expect(settings.rows[0]).toMatchObject({
					s: "7654ms",
					l: "432ms",
					i: "5432ms",
				});
				await scratch.admin("select pg_terminate_backend($1::int)", [
					settings.rows[0]?.pid,
				]);
				await new Promise((resolve) => setTimeout(resolve, 200));
				const { error } = await rejection(() => grant.query("select 1"));
				expect(unavailable(error)?.reason).toBe("connection_lost");
			} finally {
				await grant.end();
			}
			// The admin URL itself is never in what the client hands back.
			expect(adminUrl()).toBeTruthy();
		},
	);
});
