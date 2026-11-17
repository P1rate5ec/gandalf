import { sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import * as client from "../../../src/db/client.js";
import { isDatabaseUnavailable } from "../../../src/receptionist/dependency_error.js";
import { inChain, rejection } from "../../support/db_edge.js";

/**
 * DB-10: the embedded (PGlite) path keeps working and gets the same typed errors where the
 * concept applies. Timeouts, read deadlines and dropped connections are PostgreSQL-only:
 * PGlite runs in this process, with no socket and no server to go silent.
 */

type Handle = Awaited<ReturnType<typeof client.createDatabase>> & {
	health?: () => { ok: boolean; reason?: string };
};

describe("DB-10 the embedded database", () => {
	test("DB-10 queries and migrations still work, and health follows a real query", async () => {
		const handle = (await client.createDatabase({})) as Handle;
		try {
			expect(handle.driver).toBe("pglite");
			expect(handle.health?.()).toEqual({ ok: false, reason: "unverified" });
			await client.migrate(handle.db);
			const result = await handle.db.execute(
				sql`select count(*)::int as n from information_schema.tables where table_name = 'calls'`,
			);
			expect(result.rows[0]).toEqual({ n: 1 });
			expect(handle.health?.()).toEqual({ ok: true });
			const value = await handle.db.transaction(async (tx) => {
				await tx.execute(sql`select 1`);
				return "committed";
			});
			expect(value).toBe("committed");
		} finally {
			await handle.close();
		}
	});

	test("DB-10 (DB-6) use after close is DatabaseClosedError, not an outage", async () => {
		const handle = (await client.createDatabase({})) as Handle;
		await handle.db.execute(sql`select 1`);
		await handle.close();
		await handle.close(); // idempotent
		expect(handle.health?.()).toEqual({ ok: false, reason: "closed" });
		for (const [name, attempt] of [
			["execute", () => handle.db.execute(sql`select 1`)],
			["transaction", () => handle.db.transaction(async () => undefined)],
			["select", () => handle.db.execute(sql`select now()`)],
		] as const) {
			const { error } = await rejection(attempt);
			expect(inChain(error, "DatabaseClosedError"), name).toBeDefined();
			expect(isDatabaseUnavailable(error), name).toBe(false);
		}
	});
});
