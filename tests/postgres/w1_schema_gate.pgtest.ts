// Task 8 Part C, real PostgreSQL: the schema gate must not refuse a correctly migrated
// database when it reads the catalog as the runtime role (no false refusal from missing
// catalog visibility). Run only through `pnpm test:pg`; BLOCKED where no server is given.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { openDatabase } from "../../src/cli/open_database.js";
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
