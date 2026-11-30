// FROZEN (fix round 2, security review F6; D-147 rule 3, binding). RED written by the test author;
// implementers may not edit this file. Companion to phone_table_writers.test.ts (same harness).
//
// Under D-147 rule 2 a row in `phone_devices` (removed or not) is what ends the spoken-yes fallback,
// so a role that can DELETE (or TRUNCATE) the phone tables can turn every tier-2 act back into a
// spoken yes. The writer check therefore also refuses DELETE and TRUNCATE, by any route the INSERT
// and UPDATE check already covers (directly, through a role it belongs to). And it runs in
// `owner:server` too, where the spoken yes is decided (src/owner/surface.ts), not only in
// `owner:phone`: owner:server's main() awaits it before the server listens, at the same seam as
// owner:phone's (the source-order check below, as phone_table_writers.test.ts does for owner:phone).
//
// Interface assumed: phoneWritersProblem(query) exported from src/cli/owner_phone_server.ts, as
// before (undefined, or a refusal naming each role and `pnpm db:grant-runtime`). owner:server may
// import it from there or from a shared module; the check below only needs the call
// `phoneWritersProblem(` in owner_server.ts's main() before `.listen(`. The refusal's prefix
// ("owner:phone:" today) is not pinned.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { phoneWritersProblem } from "../../../src/cli/owner_phone_server.js";
import { runtimeRoleStatements } from "../../../src/db/runtime_role.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

type Query = (
	sql: string,
	params: unknown[],
) => Promise<Record<string, unknown>[]>;

const PUBLIC = "ph2_public_rt";
const OFFICE = "ph2_office_rt";
const OWNER = "ph2_owner";

let t: TestDatabase;
let pg: PGlite;
const q: Query = async (statement, params) =>
	(await pg.query<Record<string, unknown>>(statement, params)).rows;

beforeEach(async () => {
	t = await createTestDatabase();
	const client = (t.db as unknown as { $client?: PGlite }).$client;
	if (client === undefined) throw new Error("test database exposes no $client");
	pg = client;
	for (const role of [PUBLIC, OFFICE, OWNER])
		await q(`CREATE ROLE ${role} NOLOGIN`, []);
	for (const statement of runtimeRoleStatements(
		{ runtime_role: PUBLIC, owner_role: OWNER },
		"public",
	))
		await q(statement, []);
	for (const statement of runtimeRoleStatements(
		{ runtime_role: OFFICE, owner_role: OWNER },
		"office",
	))
		await q(statement, []);
});
afterEach(async () => {
	await t.close();
});

describe("D-147 rule 3: the writer check covers DELETE and TRUNCATE", () => {
	test("after db:grant-runtime alone: no problem (control)", async () => {
		expect(await phoneWritersProblem(q)).toBeUndefined();
	});

	test.each([
		[PUBLIC, "DELETE", "phone_devices"],
		[PUBLIC, "TRUNCATE", "phone_devices"],
		[OFFICE, "DELETE", "phone_pair_codes"],
		[OFFICE, "TRUNCATE", "phone_pair_codes"],
	])(
		"%s holding %s on %s: refused, naming it",
		async (role, privilege, table) => {
			await q(`GRANT ${privilege} ON public.${table} TO ${role}`, []);
			const problem = await phoneWritersProblem(q);
			expect(problem).toBeDefined();
			expect(problem).toContain(role);
			expect(problem).toContain("db:grant-runtime");
		},
	);

	test("DELETE through membership: a role that belongs to a deleter is refused", async () => {
		await q("CREATE ROLE ph2_deleter NOLOGIN", []);
		await q("GRANT DELETE ON public.phone_devices TO ph2_deleter", []);
		await q(`GRANT ph2_deleter TO ${OFFICE}`, []);
		expect((await phoneWritersProblem(q)) ?? "no problem found").toContain(
			OFFICE,
		);
	});

	test("SELECT alone is still not writing (control)", async () => {
		await q(`GRANT SELECT ON public.phone_devices TO ${PUBLIC}`, []);
		expect(await phoneWritersProblem(q)).toBeUndefined();
	});
});

describe("D-147 rule 3: owner:server runs the check too", () => {
	const mainOf = (file: string): string => {
		const source = readFileSync(
			join(import.meta.dirname, "../../../src/cli", file),
			"utf8",
		);
		return source.slice(source.indexOf("async function main"));
	};

	test("owner:server's main() awaits phoneWritersProblem before the server listens (and before it composes the surface)", () => {
		const main = mainOf("owner_server.ts");
		const check = main.indexOf("phoneWritersProblem(");
		const listen = main.indexOf(".listen(");
		const compose = main.indexOf("composeOwner(");
		expect(check).toBeGreaterThan(-1);
		expect(listen).toBeGreaterThan(-1);
		expect(compose).toBeGreaterThan(-1);
		expect(check).toBeLessThan(listen);
		expect(check).toBeLessThan(compose);
		// A problem is a refusal to start (EnvError), as owner:phone does.
		const after = main.slice(check, listen);
		expect(after).toMatch(/throw new EnvError\(/);
	});

	test("owner:phone still does (control)", () => {
		const main = mainOf("owner_phone_server.ts");
		const check = main.indexOf("phoneWritersProblem(");
		expect(check).toBeGreaterThan(-1);
		expect(check).toBeLessThan(main.indexOf(".listen("));
	});
});
