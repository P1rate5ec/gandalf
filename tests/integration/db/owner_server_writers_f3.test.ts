// FROZEN (third security review F3; D-147 rule 3, binding). RED written by the test author;
// implementers may not edit this file.
//
// F3: owner:server's writer check was pinned only by source text, so the mutant that ignores its
// result (`if (problem === "never")`, M7) passed every test. Here the real start function runs on a
// migrated database (PGlite) where a runtime role can DELETE from phone_devices: it must refuse to
// start with an EnvError naming that role and `pnpm db:grant-runtime`, close the database it opened,
// and never listen. A writer check that cannot answer refuses too (fail closed).
//
// Interface assumed: src/cli/owner_server.ts exports its start function as
//   export async function main(seams?: { openDatabase?: (env) => Promise<DatabaseHandle> }): Promise<void>
// (runCli still calls it with no argument; without the seam it opens the database as today). The
// rest of main is unchanged: it reads process.env (stubbed here), runs phoneWritersProblem through
// catalogQuery on the handle's db, and throws EnvError on a problem before composeOwner and listen.
// The source-order check in phone_table_writers_d147.test.ts still holds.
import { createServer } from "node:net";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { phoneWritersProblem } from "../../../src/cli/owner_phone_server.js";
import { ownerServerSettings } from "../../../src/cli/owner_server.js";
import { EnvError } from "../../../src/config/env.js";
import type { DatabaseHandle } from "../../../src/db/handle.js";
import { runtimeRoleStatements } from "../../../src/db/runtime_role.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

type Query = (
	sql: string,
	params: unknown[],
) => Promise<Record<string, unknown>[]>;

const PUBLIC = "f3_public_rt";
const OFFICE = "f3_office_rt";
const OWNER = "f3_owner";

let t: TestDatabase;
let pg: PGlite;
let port: number;
let closed = 0;
const q: Query = async (statement, params) =>
	(await pg.query<Record<string, unknown>>(statement, params)).rows;

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	if (address === null || typeof address === "string")
		throw new Error("no port");
	return address.port;
}

/** Whether something accepts a connection on 127.0.0.1:port. */
async function listening(at: number): Promise<boolean> {
	const { connect } = await import("node:net");
	return new Promise((resolve) => {
		const socket = connect({ host: "127.0.0.1", port: at });
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", () => resolve(false));
	});
}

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
	closed = 0;
	port = await freePort();
	// Fixture settings only: never a token or address of a running instance.
	vi.stubEnv("NODE_ENV", "test");
	vi.stubEnv("OWNER_API_TOKEN", "fixture-owner-token-".padEnd(40, "F"));
	vi.stubEnv("BRAIN_API_TOKEN", "fixture-brain-token-".padEnd(40, "B"));
	vi.stubEnv("OWNER_DATABASE_URL", "postgres://fixture.invalid/owner");
	vi.stubEnv("OWNER_PORT", String(port));
	vi.stubEnv("VOICEBOX_PORT", "");
	vi.stubEnv("SITE_LINK_SECRET", "");
	vi.stubEnv("OWNER_BUSINESS_CONFIG", "");
	vi.stubEnv("OWNER_BRIEFING_AT", "");
	vi.stubEnv("OWNER_DEBRIEF_AT", "");
	for (const name of [
		"OWNER_AGENT_SHELL",
		"OWNER_AGENT_BROWSER",
		"OWNER_AGENT_COMPUTER",
		"OWNER_AGENT_SKILL_SEARCH",
		"OWNER_STOCK_DESCRIBER",
	])
		vi.stubEnv(name, "off");
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await t.close();
});

/** The handle main opens: the test database; closing it is counted, not done (afterEach does). */
const handle = (): DatabaseHandle => ({
	db: t.db,
	driver: "pglite",
	close: async () => {
		closed++;
	},
});

type Main = (seams?: {
	openDatabase?: (
		env: Readonly<Record<string, string | undefined>>,
	) => Promise<DatabaseHandle>;
}) => Promise<void>;

async function ownerServerMain(): Promise<Main> {
	const module = (await import(
		"../../../src/cli/owner_server.js"
	)) as unknown as Record<string, unknown>;
	if (typeof module.main !== "function")
		throw new Error("src/cli/owner_server.ts exports no main");
	return module.main as Main;
}

/** Runs main with the seam; what it threw, or "started". */
async function startWith(): Promise<unknown> {
	const main = await ownerServerMain();
	try {
		await main({ openDatabase: async () => handle() });
		return "started";
	} catch (error) {
		return error;
	}
}

describe("F3: owner:server refuses to start when another role can write the phone tables", () => {
	test("control: the fixture settings themselves are accepted (the refusal below is the writer check's)", () => {
		expect(() => ownerServerSettings(process.env)).not.toThrow();
	});

	test.each([
		[PUBLIC, "DELETE", "phone_devices"],
		[OFFICE, "INSERT", "phone_pair_codes"],
	])(
		"%s holding %s on %s: EnvError naming it and db:grant-runtime; the database closed; never listens",
		async (role, privilege, table) => {
			await q(`GRANT ${privilege} ON public.${table} TO ${role}`, []);
			// The check itself sees the problem (control for the wiring under test).
			expect(await phoneWritersProblem(q)).toContain(role);
			const thrown = await startWith();
			expect(thrown).toBeInstanceOf(EnvError);
			const problems = (thrown as EnvError).problems.join("\n");
			expect(problems).toContain(role);
			expect(problems).toContain("db:grant-runtime");
			expect(closed).toBe(1);
			expect(await listening(port)).toBe(false);
		},
	);

	test("a writer check that cannot answer (the catalogue read fails): refused, closed, never listens", async () => {
		// The owner role's catalogue read fails: the phone tables are gone from the catalogue's view.
		await q(
			"ALTER TABLE public.phone_pair_codes RENAME TO phone_pair_codes_gone",
			[],
		);
		const thrown = await startWith();
		expect(thrown).toBeInstanceOf(EnvError);
		expect((thrown as EnvError).problems.join("\n")).toMatch(
			/could not check who can write the phone tables/,
		);
		expect(closed).toBe(1);
		expect(await listening(port)).toBe(false);
	});
});
