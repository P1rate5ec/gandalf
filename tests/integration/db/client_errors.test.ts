import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterEach, describe, expect, test } from "vitest";
import * as client from "../../../src/db/client.js";
import { isDatabaseUnavailable } from "../../../src/receptionist/dependency_error.js";
import { sqlState } from "../../../src/services/deps.js";
import {
	captureLogger,
	clientOf,
	FAST_LIMITS,
	inChain,
	openPg,
	rejection,
	unavailable,
} from "../../support/db_edge.js";
import {
	DROP,
	type ErrorFields,
	errorAction,
	type FakePgServer,
	OK,
	startFakePgServer,
} from "../../support/fake_pg_server.js";
import { placesCarrying } from "../../support/leak_scan.js";
import { until } from "../../support/until.js";

/**
 * Fix round 1 of the database edge (D-031), against a fake server and the embedded
 * database:
 * - DR-1 (a) a driver error leaves the client with its class and its code, constraint,
 *   table, column and severity, a fixed message, and nothing that carries a value;
 *   (b) drizzle's own wrapper no longer carries the parameters;
 * - DR-6 a lock timeout (55P03) and a statement timeout (57014) are typed outages with
 *   their own reasons that do not mark health down, and every query-level outage is
 *   logged once with its reason and the driver's code;
 * - DR-10 the log line's error class is meaningful for a driver error.
 * The real-server proofs are tests/postgres/db_edge_errors.pgtest.ts.
 */

const TEST = { timeout: 20_000 };
/** A caller's phone number: the kind of value that must never leave in an error. */
const PLANT = "+15550001111";

let fake: FakePgServer | undefined;
const handles: { close(): Promise<void> }[] = [];

afterEach(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await fake?.close();
	fake = undefined;
});

async function open(
	options: Record<string, unknown> = {},
	serverOptions: Parameters<typeof startFakePgServer>[0] = {},
) {
	fake = await startFakePgServer(serverOptions);
	const handle = await openPg(fake.url(), options);
	handles.push(handle);
	return { fake, handle };
}

/** Everything a real server puts in an ErrorResponse, each field carrying the value. */
const DUPLICATE: ErrorFields = {
	message: `duplicate key value violates unique constraint "c_phone_key" ${PLANT}`,
	detail: `Key (phone)=(${PLANT}) already exists.`,
	hint: `hint ${PLANT}`,
	where: `where ${PLANT}`,
	internalQuery: `select ${PLANT}`,
	schema: "public",
	table: "c",
	column: "phone",
	constraint: "c_phone_key",
	routine: "_bt_check_unique",
};
const BAD_CAST: ErrorFields = {
	message: `invalid input syntax for type integer: "${PLANT}"`,
	where: `unnamed portal parameter $1 = '${PLANT}'`,
};

const failsWith = (code: string, fields: ErrorFields) => (s: string) =>
	s.includes("fail_me") ? errorAction(code, "ERROR", fields) : OK;

describe("DR-1 (a) the client cleans a driver error at its boundary (fake PostgreSQL server)", () => {
	for (const [label, code, fields] of [
		["a duplicate key", "23505", DUPLICATE],
		["a bad cast", "22P02", BAD_CAST],
	] as const) {
		test(
			`DR-1 ${label}: no value anywhere in the thrown object, through drizzle`,
			TEST,
			async () => {
				const { handle } = await open({}, { respond: failsWith(code, fields) });
				const { error } = await rejection(() =>
					handle.db.execute(sql`insert into fail_me values (${PLANT})`),
				);
				expect(placesCarrying(error, PLANT)).toEqual([]);
				// Every reader of the code still finds it.
				expect(sqlState(error)).toBe(code);
				const driver = inChain(error, "DatabaseError");
				expect(driver).toBeInstanceOf(pg.DatabaseError);
				expect(driver?.code).toBe(code);
				expect(driver?.severity).toBe("ERROR");
				expect(driver?.message).not.toContain(fields.message ?? "");
				for (const dropped of [
					"detail",
					"hint",
					"where",
					"internalQuery",
					"position",
					"internalPosition",
					"file",
					"line",
					"routine",
					"dataType",
					"schema",
				])
					expect(driver?.[dropped], dropped).toBeUndefined();
				if (code === "23505") {
					expect(driver?.constraint).toBe("c_phone_key");
					expect(driver?.table).toBe("c");
					expect(driver?.column).toBe("phone");
				}
				// Not an outage: a constraint violation keeps propagating as a bug or a conflict.
				expect(isDatabaseUnavailable(error)).toBe(false);
			},
		);
	}

	test(
		"DR-1 the same holds for pool.query, a checked-out client, and inside a transaction",
		TEST,
		async () => {
			const { handle } = await open(
				{},
				{ respond: failsWith("23505", DUPLICATE) },
			);
			const pool = clientOf(handle) as pg.Pool;
			const viaPool = await rejection(() =>
				pool.query("insert into fail_me values ($1)", [PLANT]),
			);
			expect(placesCarrying(viaPool.error, PLANT)).toEqual([]);
			expect(sqlState(viaPool.error)).toBe("23505");
			const session = await pool.connect();
			try {
				const viaClient = await rejection(() =>
					session.query({ text: "insert into fail_me values ($1)" }, [PLANT]),
				);
				expect(placesCarrying(viaClient.error, PLANT)).toEqual([]);
			} finally {
				session.release();
			}
			const inTx = await rejection(() =>
				handle.db.transaction(async (tx) => {
					await tx.execute(sql`insert into fail_me values (${PLANT})`);
				}),
			);
			expect(placesCarrying(inTx.error, PLANT)).toEqual([]);
			expect(sqlState(inTx.error)).toBe("23505");
		},
	);

	test(
		"DR-1 a start-up refusal that names a value is cleaned too, and keeps its code",
		TEST,
		async () => {
			const { handle } = await open(
				{},
				{
					startup: {
						fatal: "28P01",
						fields: {
							message: `password authentication failed for user "${PLANT}"`,
						},
					},
				},
			);
			const { error } = await rejection(() => handle.db.execute(sql`select 1`));
			expect(placesCarrying(error, PLANT)).toEqual([]);
			expect(sqlState(error)).toBe("28P01");
		},
	);
});

describe("DR-1 (b) drizzle's wrapper no longer carries the parameters", () => {
	test(
		"DR-1 the wrapper's message and its params field hold no value",
		TEST,
		async () => {
			const { handle } = await open(
				{},
				{ respond: failsWith("23505", DUPLICATE) },
			);
			const { error } = await rejection(() =>
				handle.db.execute(
					sql`insert into fail_me values (${PLANT}, ${`second ${PLANT}`})`,
				),
			);
			const wrapper = error as Error & { params?: unknown[]; query?: string };
			expect(wrapper.constructor.name).toBe("DrizzleQueryError");
			expect(wrapper.message).not.toContain(PLANT);
			expect(Array.isArray(wrapper.params)).toBe(true);
			expect(wrapper.params).toHaveLength(2);
			for (const value of wrapper.params ?? [])
				expect(String(value)).not.toContain(PLANT);
		},
	);
});

describe("DR-1 (a, b) the embedded database (PGlite)", () => {
	async function pglite() {
		const handle = await client.createDatabase({});
		handles.push(handle);
		await handle.db.execute(
			sql`create table c (phone text unique, n int not null default 0)`,
		);
		await handle.db.execute(sql`insert into c (phone) values (${PLANT})`);
		return handle;
	}

	/** The class PGlite itself throws, from a raw instance outside the client. */
	async function rawPgliteErrorClass(): Promise<unknown> {
		const raw = new PGlite();
		try {
			await raw.query("select 'x'::int");
		} catch (error) {
			return (error as Error).constructor;
		} finally {
			await raw.close();
		}
		throw new Error("expected a PGlite error");
	}

	test("DR-1 a duplicate key and a bad cast carry no value, through drizzle, query, exec and a transaction", {
		timeout: 60_000,
	}, async () => {
		const handle = await pglite();
		const pgliteClass = await rawPgliteErrorClass();
		const raw = clientOf(handle) as PGlite;
		const cases: [string, string, () => Promise<unknown>][] = [
			[
				"drizzle duplicate",
				"23505",
				() => handle.db.execute(sql`insert into c (phone) values (${PLANT})`),
			],
			[
				"drizzle bad cast",
				"22P02",
				() => handle.db.execute(sql`select ${`ph:${PLANT}`}::int`),
			],
			[
				"query duplicate",
				"23505",
				() => raw.query("insert into c (phone) values ($1)", [PLANT]),
			],
			["exec bad cast", "22P02", () => raw.exec(`select 'ph:${PLANT}'::int`)],
			[
				"transaction duplicate",
				"23505",
				() =>
					handle.db.transaction(async (tx) => {
						await tx.execute(sql`insert into c (phone) values (${PLANT})`);
					}),
			],
			[
				"raw transaction bad cast",
				"22P02",
				() =>
					raw.transaction(async (tx) => {
						await tx.query("select $1::int", [`ph:${PLANT}`]);
					}),
			],
		];
		for (const [label, code, work] of cases) {
			const { error } = await rejection(work);
			expect(placesCarrying(error, PLANT), label).toEqual([]);
			expect(sqlState(error), label).toBe(code);
			const driver = inChain(error, "DatabaseError");
			expect(driver, label).toBeDefined();
			expect(driver?.constructor, label).toBe(pgliteClass);
			expect(driver?.severity, label).toBe("ERROR");
			if (code === "23505") {
				expect(driver?.constraint, label).toBe("c_phone_key");
				expect(driver?.table, label).toBe("c");
			}
		}
		// The handle still works after every failure.
		const rows = await handle.db.execute(sql`select count(*)::int as n from c`);
		expect(rows.rows[0]).toEqual({ n: 1 });
	});
});

describe("DR-6 a lock timeout and a statement timeout are typed, logged, and leave health alone", () => {
	for (const [code, reason] of [
		["55P03", "lock_timeout"],
		["57014", "statement_timeout"],
	] as const) {
		test(`DR-6 ${code} becomes reason ${reason}`, TEST, async () => {
			const log = captureLogger();
			const { handle } = await open(
				{ logger: log.logger },
				{
					respond: (s) =>
						s.includes("slow_one")
							? errorAction(code, "ERROR", {
									message: `canceling statement ${PLANT}`,
								})
							: OK,
				},
			);
			await handle.db.execute(sql`select 1`);
			expect(handle.health?.()).toEqual({ ok: true });
			const { error } = await rejection(() =>
				handle.db.execute(sql`select slow_one(${PLANT})`),
			);
			const typed = unavailable(error);
			expect(typed?.reason).toBe(reason);
			expect(typed?.code).toBe("08006");
			expect(typed?.sourceCode).toBe(code);
			expect(isDatabaseUnavailable(error)).toBe(true);
			expect(placesCarrying(error, PLANT)).toEqual([]);
			// The server answered: the database is up, so health stays ok.
			expect(handle.health?.()).toEqual({ ok: true });
			const lines = log.entries.filter(
				(e) => e.fields.event === "database_query_unavailable",
			);
			expect(lines).toHaveLength(1);
			expect(lines[0]?.fields).toEqual({
				event: "database_query_unavailable",
				reason,
				error_class: "DatabaseError",
				code,
			});
			expect(JSON.stringify(log.entries)).not.toContain(PLANT);
			expect(JSON.stringify(log.entries)).not.toContain("slow_one");
			// The connection is still usable.
			await handle.db.execute(sql`select 2`);
		});
	}

	test(
		"DR-6 a connection lost under a query marks health down and is logged with its reason",
		TEST,
		async () => {
			const log = captureLogger();
			const { handle } = await open(
				{ logger: log.logger },
				{ respond: (s) => (s.includes("drop_me") ? DROP : OK) },
			);
			await handle.db.execute(sql`select 1`);
			const { error } = await rejection(() =>
				handle.db.execute(sql`select drop_me()`),
			);
			expect(unavailable(error)?.reason).toBe("connection_lost");
			expect(handle.health?.()).toEqual({
				ok: false,
				reason: "connection_lost",
			});
			const lines = log.entries.filter(
				(e) => e.fields.event === "database_query_unavailable",
			);
			expect(lines).toHaveLength(1);
			expect(lines[0]?.fields.reason).toBe("connection_lost");
		},
	);

	test(
		"DR-6 every runtime connection starts with a lock_timeout below the statement timeout",
		TEST,
		async () => {
			const { fake, handle } = await open();
			await handle.db.execute(sql`select 1`);
			const params = fake.connections[0]?.params ?? {};
			expect(params.lock_timeout).toBe(String(FAST_LIMITS.lockTimeoutMs));
			expect(Number(params.lock_timeout)).toBeLessThan(
				Number(params.statement_timeout),
			);
		},
	);

	test("DR-6 a lock timeout at or above the statement timeout, or in the URL, is refused", async () => {
		const create = client.createDatabase as (o: unknown) => Promise<unknown>;
		const url = "postgres://u@127.0.0.1:1/db";
		for (const lockTimeoutMs of [300, 301, 0, 49, 1.5]) {
			await expect(
				create({
					connectionString: url,
					limits: { ...FAST_LIMITS, lockTimeoutMs },
				}),
				String(lockTimeoutMs),
			).rejects.toBeInstanceOf(client.DatabaseConfigError);
		}
		await expect(
			create({
				connectionString: `${url}?lock_timeout=5`,
				limits: FAST_LIMITS,
			}),
		).rejects.toBeInstanceOf(client.DatabaseConfigError);
	});
});

describe("DR-10 the log line's error class names the driver's class", () => {
	test(
		"DR-10 a start-up refusal and an idle termination log DatabaseError, not the driver's 'error'",
		TEST,
		async () => {
			const log = captureLogger();
			const { fake, handle } = await open({ logger: log.logger });
			await handle.db.execute(sql`select 1`);
			const pool = clientOf(handle) as { idleCount: number };
			await until(() => pool.idleCount === 1);
			fake.connections[0]?.fatal("57P01");
			await until(() =>
				log.entries.some((e) => e.fields.event === "database_connection_error"),
			);
			fake.startup = { fatal: "57P03" };
			await rejection(() => handle.db.execute(sql`select 1`));
			const classes = log.entries.map((e) => e.fields.error_class);
			expect(classes.length).toBeGreaterThanOrEqual(2);
			for (const entry of log.entries.filter((e) =>
				["database_connection_error", "database_connect_failed"].includes(
					String(e.fields.event),
				),
			))
				expect(entry.fields.error_class).toBe("DatabaseError");
		},
	);
});
