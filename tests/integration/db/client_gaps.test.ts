import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { connectGrantClient } from "../../../src/db/runtime_role.js";
import {
	captureLogger,
	clientOf,
	FAST_LIMITS,
	openPg,
	rejection,
	unavailable,
} from "../../support/db_edge.js";
import {
	delay,
	errorAction,
	type FakePgServer,
	OK,
	startFakePgServer,
} from "../../support/fake_pg_server.js";
import { until } from "../../support/until.js";

/**
 * DR2-3 (D-031, fix round 2): three behaviours the first fix round had but no test pinned.
 * - A query run on a connection already marked lost still has its values overwritten.
 * - Under the batch profile the read deadline is the maintenance one: a statement longer
 *   than the per-turn read deadline completes.
 * - The grant session copies its values: the caller's array is intact after a failure.
 */

const TEST = { timeout: 20_000 };
const PLANT = "+15550005555";

let fake: FakePgServer | undefined;
const handles: { close(): Promise<void> }[] = [];

afterEach(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await fake?.close();
	fake = undefined;
});

type Session = {
	query(text: string, values?: unknown[]): Promise<unknown>;
	release(): void;
};

describe("DR2-3 values on a connection already marked lost", () => {
	test(
		"DR2-3 the values of a query on a lost connection are overwritten",
		TEST,
		async () => {
			fake = await startFakePgServer();
			const log = captureLogger();
			const handle = await openPg(fake.url(), { logger: log.logger });
			handles.push(handle);
			const pool = clientOf(handle) as { connect(): Promise<Session> };
			const session = await pool.connect();
			try {
				await session.query("select 1");
				fake.connections[0]?.drop();
				await until(() =>
					log.entries.some(
						(e) => e.fields.event === "database_connection_error",
					),
				);
				const values = [PLANT, `second ${PLANT}`];
				const { error } = await rejection(() =>
					session.query("select $1, $2", values),
				);
				expect(unavailable(error)?.reason).toBe("connection_lost");
				expect(values).toEqual(["[redacted]", "[redacted]"]);
			} finally {
				session.release();
			}
		},
	);
});

describe("DR2-3 the batch profile's read deadline", () => {
	const slow = FAST_LIMITS.readDeadlineMs + 400;

	test(
		"DR2-3 a statement longer than the per-turn read deadline completes under batch",
		TEST,
		async () => {
			fake = await startFakePgServer({
				respond: (s) => (s.includes("slow") ? delay(slow) : OK),
			});
			const handle = await openPg(fake.url(), { profile: "batch" });
			handles.push(handle);
			await handle.db.execute(sql`select 'slow'`);
			expect(handle.health?.()).toEqual({ ok: true });
		},
	);

	test(
		"DR2-3 control: the same statement misses the per-turn read deadline",
		TEST,
		async () => {
			fake = await startFakePgServer({
				respond: (s) => (s.includes("slow") ? delay(slow) : OK),
			});
			const handle = await openPg(fake.url());
			handles.push(handle);
			const { error } = await rejection(() =>
				handle.db.execute(sql`select 'slow'`),
			);
			expect(unavailable(error)?.reason).toBe("read_deadline");
		},
	);
});

describe("DR2-3 the grant session copies its values", () => {
	test(
		"DR2-3 the caller's array is intact after a failed grant statement",
		TEST,
		async () => {
			fake = await startFakePgServer({
				respond: (s) => (s.includes("fail_me") ? errorAction("42501") : OK),
			});
			const grant = await connectGrantClient(fake.url(), {
				DATABASE_STATEMENT_TIMEOUT_MS: "300",
				DATABASE_LOCK_TIMEOUT_MS: "200",
				DATABASE_READ_DEADLINE_MS: "600",
				DATABASE_CONNECT_TIMEOUT_MS: "300",
				DATABASE_MAINTENANCE_TIMEOUT_MS: "2000",
			});
			try {
				const values = [PLANT, "runtime_role"];
				await rejection(() => grant.query("select fail_me($1, $2)", values));
				expect(values).toEqual([PLANT, "runtime_role"]);
			} finally {
				await grant.end();
			}
		},
	);
});
