// Task 8 Part C, real PostgreSQL: the schema gate must not refuse a correctly migrated
// database when it reads the catalog as the runtime role (no false refusal from missing
// catalog visibility). Run only through `pnpm test:pg`; BLOCKED where no server is given.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
	openDatabase,
	SchemaBehindError,
} from "../../src/cli/open_database.js";
import { runtimeRoleStatements } from "../../src/db/runtime_role.js";
import { createScratchPg, type ScratchPg } from "./support.js";

// Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let scratch: ScratchPg;

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	// The grants, run by the owner on one session, as `pnpm db:grant-runtime` does.
	const c = await scratch.client("owner");
	try {
		for (const statement of runtimeRoleStatements({
			runtime_role: scratch.runtime_role,
			owner_role: scratch.owner_role,
		})) {
			await c.query(statement);
		}
	} finally {
		await c.end();
	}
});

afterAll(async () => {
	await scratch?.drop();
});

/** The admin URL on the scratch database, taking the runtime role (NOLOGIN, reached by role option). */
function runtimeUrl(): string {
	const url = new URL(ADMIN);
	url.pathname = `/${scratch.database}`;
	url.searchParams.set("options", `-c role=${scratch.runtime_role}`);
	return url.toString();
}

test("the runtime role, after the grants, can open a migrated database with DATABASE_MIGRATE=off", async () => {
	const handle = await openDatabase({
		DATABASE_URL: runtimeUrl(),
		DATABASE_MIGRATE: "off",
	});
	try {
		expect(handle.driver).toBe("postgres");
		const who = await handle.db.execute(sql`select current_user as role`);
		expect(who.rows[0]?.role).toBe(scratch.runtime_role);
	} finally {
		await handle.close();
	}
});

test("Task 3b Part A: the runtime role reads pg_enum, so a missing enum label is named and a matching one is not", async () => {
	// pg_enum, pg_type and pg_namespace are system catalogs with SELECT granted to PUBLIC,
	// so the runtime role (NOLOGIN, no catalog grant of its own) reads them. A false refusal
	// of a correctly migrated database would show in the test above; this one shows the
	// label check itself runs as the runtime role. The rename is done by the admin login (a
	// superuser) and undone in `finally`; ALTER TYPE ... RENAME VALUE is PostgreSQL 10+.
	const rename = (from: string, to: string) =>
		scratch.admin(
			`ALTER TYPE "public"."pending_action_status" RENAME VALUE '${from}' TO '${to}'`,
		);
	const handle = await openDatabase({
		DATABASE_URL: runtimeUrl(),
		DATABASE_MIGRATE: "off",
	});
	try {
		const rows = await handle.db.execute(
			sql`select count(*)::int as n from pg_catalog.pg_enum e
				join pg_catalog.pg_type t on t.oid = e.enumtypid
				join pg_catalog.pg_namespace n on n.oid = t.typnamespace
				where n.nspname = 'public' and t.typname = 'pending_action_status'
				  and e.enumlabel in ('declined', 'failed')`,
		);
		expect(rows.rows[0]?.n).toBe(2);
	} finally {
		await handle.close();
	}
	try {
		await rename("declined", "cancelled");
		const outcome = await openDatabase({
			DATABASE_URL: runtimeUrl(),
			DATABASE_MIGRATE: "off",
		}).then(
			async (h) => {
				await h.close();
				return "resolved";
			},
			(error: unknown) => error,
		);
		expect(outcome).toBeInstanceOf(SchemaBehindError);
		expect((outcome as SchemaBehindError).missing).toEqual([
			"enum pending_action_status.declined",
		]);
	} finally {
		await rename("cancelled", "declined");
	}
});
