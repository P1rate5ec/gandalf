// FROZEN (security review of the owner phone server, MINOR-3; RED written by the test author).
// Implementers may not edit this file. Until `pnpm db:grant-runtime` is re-run after migration 0020,
// the default privileges give the public and office runtime roles INSERT and UPDATE on the phone
// tables; with that, a public-world SQL compromise could insert or swap a device key and sign
// tier-2 approvals. `owner:phone` refuses to start while any role other than the tables' owner
// (and superusers, and the predefined pg_ roles themselves) can INSERT or UPDATE `phone_devices` or
// `phone_pair_codes`, by table or column grant, directly or through a role it belongs to. The role
// names are the owner's to choose and no process is told them, so every role is looked at.
//
// Interface assumed: src/cli/owner_phone_server.ts exports
//   phoneWritersProblem(query: (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>)
//     : Promise<string | undefined>
// undefined when no such role exists; otherwise a refusal naming each such role and
// `pnpm db:grant-runtime`. It fails closed: a query that throws or answers an unexpected shape is a
// refusal (or a throw), never undefined. main() awaits it before the server listens.
//
// PGlite: the session user is the superuser `postgres`, which owns every migrated table; the roles
// here are NOLOGIN and live only in this test's in-memory database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runtimeRoleStatements } from "../../../src/db/runtime_role.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

type Query = (
	sql: string,
	params: unknown[],
) => Promise<Record<string, unknown>[]>;
type Check = (query: Query) => Promise<string | undefined>;

async function phoneWritersProblem(query: Query): Promise<string | undefined> {
	const module = (await import("../../../src/cli/owner_phone_server.js")) as {
		phoneWritersProblem?: Check;
	};
	if (typeof module.phoneWritersProblem !== "function")
		throw new Error("owner_phone_server.ts exports no phoneWritersProblem");
	return module.phoneWritersProblem(query);
}

const PUBLIC = "ph_public_rt";
const OFFICE = "ph_office_rt";
const OWNER = "ph_owner";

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
});
afterEach(async () => {
	await t.close();
});

async function granted(): Promise<void> {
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
}

describe("owner:phone's grant check", () => {
	test("no role but the owner can write the phone tables: no problem (control once it exists)", async () => {
		expect(await phoneWritersProblem(q)).toBeUndefined();
	});

	test("after db:grant-runtime for the public and the office role: no problem", async () => {
		await granted();
		expect(await phoneWritersProblem(q)).toBeUndefined();
	});

	test.each([
		["public", PUBLIC, "INSERT", "phone_devices"],
		["public", PUBLIC, "UPDATE", "phone_devices"],
		["office", OFFICE, "INSERT", "phone_pair_codes"],
		["office", OFFICE, "UPDATE", "phone_pair_codes"],
	])(
		"the %s role (%s) holding %s on %s (the window after migration 0020): refused, naming it",
		async (_kind, role, privilege, table) => {
			await granted();
			await q(`GRANT ${privilege} ON public.${table} TO ${role}`, []);
			const problem = await phoneWritersProblem(q);
			expect(problem).toBeDefined();
			expect(problem).toContain(role);
			expect(problem).toContain("db:grant-runtime");
		},
	);

	test("a column grant (UPDATE of the device key) is refused too", async () => {
		await granted();
		await q(
			`GRANT UPDATE (pub, key_id) ON public.phone_devices TO ${PUBLIC}`,
			[],
		);
		expect(await phoneWritersProblem(q)).toContain(PUBLIC);
	});

	test("through membership: a role that belongs to a writer, or to pg_write_all_data, is refused", async () => {
		await granted();
		await q("CREATE ROLE ph_writer NOLOGIN", []);
		await q("GRANT INSERT ON public.phone_devices TO ph_writer", []);
		await q(`GRANT ph_writer TO ${OFFICE}`, []);
		await q(`GRANT pg_write_all_data TO ${PUBLIC}`, []);
		const problem = await phoneWritersProblem(q);
		expect(problem).toContain(OFFICE);
		expect(problem).toContain(PUBLIC);
	});

	test("SELECT alone is not writing (control once it exists)", async () => {
		await granted();
		await q(`GRANT SELECT ON public.phone_devices TO ${PUBLIC}`, []);
		expect(await phoneWritersProblem(q)).toBeUndefined();
	});

	test("fails closed: a query that throws, or answers an unexpected shape, is never 'no problem'", async () => {
		const outcome = async (query: Query) =>
			phoneWritersProblem(query).then(
				(problem) => problem,
				(error: unknown) =>
					error instanceof Error &&
					/exports no phoneWritersProblem/.test(error.message)
						? Promise.reject(error)
						: "threw",
			);
		expect(
			await outcome(async () => {
				throw new Error("connection lost");
			}),
		).toBeDefined();
		expect(await outcome(async () => [{ unexpected: 1 }])).toBeDefined();
	});

	test("main() runs the check before the server listens", () => {
		const source = readFileSync(
			join(import.meta.dirname, "../../../src/cli/owner_phone_server.ts"),
			"utf8",
		);
		const main = source.slice(source.indexOf("async function main"));
		const check = main.indexOf("phoneWritersProblem(");
		const listen = main.indexOf(".listen(");
		expect(check).toBeGreaterThan(-1);
		expect(listen).toBeGreaterThan(-1);
		expect(check).toBeLessThan(listen);
	});
});
