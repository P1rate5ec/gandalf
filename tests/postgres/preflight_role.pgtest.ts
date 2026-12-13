// `pnpm preflight` against a real PostgreSQL server (fix round 1, reviews DR2-3, DR2-5, DR2-8,
// DR2-9): the whole command, through its real opener, as each kind of session an operator can
// end up with. The role line must fail for a role that could not store a call, for the owner,
// for a superuser and for a member of the owner role, and pass only for the granted runtime role.
//
// Run through the PostgreSQL configuration only (vitest.pg.config.ts), never the embedded
// suite. Invariant 12: no password is created or typed; the roles are NOLOGIN and every
// session logs in with the admin URL from the environment and takes its role through the
// `role` connection option. The admin URL is never printed. Every name made here starts with
// `doctor_fix_`; all of it is dropped at the end, and a last query proves nothing is left.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openPreflightDatabase } from "../../src/cli/preflight_probes.js";
import { type Database, migrate } from "../../src/db/client.js";
import { applyRuntimeGrants } from "../../src/db/runtime_role.js";
import * as schema from "../../src/db/schema.js";
import {
	completeEnv,
	FULL_BUSINESS,
	harness,
	loadPreflight,
	makeRepo,
	SENTINEL,
	writeBusiness,
} from "../integration/cli/preflight_support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const hex = randomBytes(6).toString("hex");
const NAME = /^doctor_fix_[a-z]*_?[0-9a-f]{12}$/;
const name = (kind: string): string => {
	const made = kind === "" ? `doctor_fix_${hex}` : `doctor_fix_${kind}_${hex}`;
	if (!NAME.test(made))
		throw new Error("a scratch name has an unexpected shape");
	return made;
};
const DATABASE = name("");
const ROLE = {
	owner: name("owner"),
	runtime: name("runtime"),
	member: name("member"),
	bare: name("bare"),
};

/** The admin URL pointed at `database`, taking `role` when one is given. Never printed. */
function urlFor(database: string, role?: string): string {
	const url = new URL(ADMIN);
	url.pathname = `/${database}`;
	if (role !== undefined) url.searchParams.set("options", `-c role=${role}`);
	return url.toString();
}

/** One statement on one short session; an error keeps its code only. */
async function run(
	url: string,
	statement: string,
	params: unknown[] = [],
): Promise<Record<string, unknown>[]> {
	const client = new pg.Client({
		connectionString: url,
		connectionTimeoutMillis: 5_000,
	});
	try {
		await client.connect();
		return (await client.query(statement, params)).rows;
	} catch (error) {
		throw new Error(
			`a harness statement failed (${(error as { code?: string }).code ?? "no code"})`,
		);
	} finally {
		await client.end().catch(() => undefined);
	}
}
const admin = (statement: string, params?: unknown[]) =>
	run(ADMIN, statement, params);
const asOwner = (statement: string, params?: unknown[]) =>
	run(urlFor(DATABASE, ROLE.owner), statement, params);

/** The role line names at most this many missing privileges, and counts them all. */
const MAX_LISTED = 10;

let repo: string;
let outer: string;

async function dropEverything(): Promise<void> {
	await admin(`drop database if exists ${DATABASE} with (force)`);
	for (const role of Object.values(ROLE))
		await admin(`drop role if exists ${role}`);
}

beforeAll(async () => {
	await loadPreflight();
	repo = makeRepo();
	writeBusiness(repo, FULL_BUSINESS);
	outer = mkdtempSync(join(tmpdir(), "nick-preflight-pg-"));
	mkdirSync(join(outer, "spool"), { mode: 0o700 });
	for (const role of Object.values(ROLE))
		await admin(`create role ${role} nologin`);
	await admin(`grant ${ROLE.owner} to ${ROLE.member}`);
	await admin(`create database ${DATABASE} owner ${ROLE.owner}`);
	const pool = new pg.Pool({
		connectionString: urlFor(DATABASE, ROLE.owner),
		max: 1,
	});
	try {
		await migrate(drizzle(pool, { schema }) as unknown as Database);
		const outcome = await applyRuntimeGrants(
			{
				query: async (text, values) => ({
					rows: (await pool.query(text, values ?? [])).rows,
				}),
			},
			{ runtime_role: ROLE.runtime, owner_role: ROLE.owner },
		);
		expect(outcome).toEqual({ ok: true, statements: 10 });
	} finally {
		await pool.end();
	}
});

afterAll(async () => {
	rmSync(repo, { recursive: true, force: true });
	rmSync(outer, { recursive: true, force: true });
	await dropEverything();
	// Nothing named doctor_fix* is left on the server.
	expect(
		await admin(
			"select datname as name from pg_database where datname like 'doctor\\_fix%' union all select rolname from pg_roles where rolname like 'doctor\\_fix%'",
		),
	).toEqual([]);
});

/** The whole command, with its real opener, as `role` (undefined: the admin login itself). */
async function preflight(
	role: string | undefined,
	database = DATABASE,
	argv: string[] = [],
) {
	const spoolDir = join(outer, "spool");
	const { run: done, report } = await harness({
		db: undefined,
		spoolDir,
		repoRoot: repo,
		env: { ...completeEnv(spoolDir), DATABASE_URL: urlFor(database, role) },
		over: { openDatabase: openPreflightDatabase },
	}).json(argv);
	const line = (id: string) => {
		const found = report.checks.find((check) => check.id === id);
		return { is: `${found?.status} ${found?.code}`, details: found?.details };
	};
	return { done, report, line };
}

const counts = async (): Promise<string> =>
	JSON.stringify(
		await asOwner(
			"select (select count(*) from calls)::int as calls, (select count(*) from audit_events)::int as audit, (select count(*) from tasks)::int as tasks",
		),
	);

describe("the role line on a real server (DR2-3)", () => {
	test("the granted runtime role: every database line passes, exit 0, and nothing is stored", async () => {
		const before = await counts();
		for (const argv of [[], ["--for", "live"]]) {
			const { done, line, report } = await preflight(
				ROLE.runtime,
				DATABASE,
				argv,
			);
			expect(line("database.reachable").is).toBe("pass database_reachable");
			expect(line("database.schema").is).toBe("pass schema_matches");
			expect(line("database.role").is).toBe("pass session_is_runtime_role");
			expect(line("database.clock").is).toBe("pass clocks_agree");
			expect(report.summary.fail).toBe(0);
			expect(done.code).toBe(0);
			expect(done.stderr).toBe("");
			expect(done.all).not.toContain("doctor_fix_");
			expect(done.all).not.toContain(SENTINEL);
		}
		expect(await counts()).toBe(before);
	});

	test("a runtime role that lost INSERT and UPDATE on calls: fail, naming table and privilege", async () => {
		await asOwner(`revoke insert, update on calls from ${ROLE.runtime}`);
		try {
			const { done, line } = await preflight(ROLE.runtime);
			expect(line("database.role")).toEqual({
				is: "fail runtime_role_missing_privileges",
				details: {
					missing: ["calls.INSERT", "calls.UPDATE"],
					missing_total: 2,
				},
			});
			expect(line("database.schema").is).toBe("pass schema_matches");
			expect(done.code).toBe(1);
		} finally {
			await asOwner(`grant insert, update on calls to ${ROLE.runtime}`);
		}
		expect((await preflight(ROLE.runtime)).line("database.role").is).toBe(
			"pass session_is_runtime_role",
		);
	});

	test("a role with no grants at all: the role line fails, and the schema line names the grants (DR2-9)", async () => {
		const { done, line } = await preflight(ROLE.bare);
		expect(line("database.reachable").is).toBe("pass database_reachable");
		expect(line("database.role").is).toBe("fail runtime_role_has_no_grants");
		expect(line("database.schema").is).toBe("fail schema_not_visible");
		expect(done.code).toBe(1);
		expect(done.all).not.toContain("doctor_fix_");
	});

	test("a foreign-owned table the code does not declare changes nothing, and its name appears nowhere (DR2-15)", async () => {
		const before = await preflight(ROLE.runtime);
		// Made by the admin login, so the owner's default privileges do not cover it.
		const foreign = `doctor_fix_foreign_${SENTINEL}`;
		await run(urlFor(DATABASE), `create table public."${foreign}" (id int)`);
		try {
			for (const argv of [[], ["--for", "live"]]) {
				const { done, line } = await preflight(ROLE.runtime, DATABASE, argv);
				expect(line("database.role")).toEqual(before.line("database.role"));
				expect(line("database.role").is).toBe("pass session_is_runtime_role");
				expect(done.all).not.toContain(SENTINEL);
				expect(done.all).not.toContain("doctor_fix_foreign");
				expect(done.code).toBe(0);
			}
			const text = await harness({
				db: undefined,
				spoolDir: join(outer, "spool"),
				repoRoot: repo,
				env: {
					...completeEnv(join(outer, "spool")),
					DATABASE_URL: urlFor(DATABASE, ROLE.runtime),
				},
				over: { openDatabase: openPreflightDatabase },
			}).run();
			expect(text.all).not.toContain("doctor_fix_foreign");
			expect(text.all).not.toContain(SENTINEL);
		} finally {
			await run(urlFor(DATABASE), `drop table public."${foreign}"`);
		}
	});

	test("sequence privileges revoked: fail, naming table.column and privilege only (DR2-16)", async () => {
		// Every identity column the migrated database itself has, the two oldest among them.
		const columns = (
			await asOwner(
				"select table_name || '.' || column_name as name from information_schema.columns where table_schema = 'public' and is_identity = 'YES'",
			)
		)
			.map((row) => String(row.name))
			.sort();
		for (const name of ["audit_events.id", "negotiation_events.id"])
			expect(columns, "precondition").toContain(name);
		const both = columns.flatMap((c) => [`${c}.SELECT`, `${c}.USAGE`]);
		await asOwner(
			`revoke all on all sequences in schema public from ${ROLE.runtime}`,
		);
		try {
			const { done, line } = await preflight(ROLE.runtime);
			expect(line("database.role")).toEqual({
				is: "fail runtime_role_missing_privileges",
				details: {
					missing: both.slice(0, MAX_LISTED),
					missing_total: both.length,
				},
			});
			expect(done.code).toBe(1);
			expect(done.all).not.toContain("_seq");
			await asOwner(
				`grant select on all sequences in schema public to ${ROLE.runtime}`,
			);
			expect(
				(await preflight(ROLE.runtime)).line("database.role").details,
			).toEqual({
				missing: columns.map((c) => `${c}.USAGE`).slice(0, MAX_LISTED),
				missing_total: columns.length,
			});
		} finally {
			await asOwner(
				`grant usage, select on all sequences in schema public to ${ROLE.runtime}`,
			);
		}
		expect((await preflight(ROLE.runtime)).line("database.role").is).toBe(
			"pass session_is_runtime_role",
		);
	});

	test("the owner role: fail", async () => {
		const { done, line } = await preflight(ROLE.owner);
		expect(line("database.role").is).toBe("fail session_is_owner_role");
		expect(done.code).toBe(1);
	});

	test("a superuser that owns no table (the admin login): fail", async () => {
		const [who] = await admin(
			"select rolsuper from pg_roles where rolname = current_user",
		);
		expect(who?.rolsuper).toBe(true);
		const { done, line } = await preflight(undefined);
		expect(line("database.role").is).toBe("fail session_is_superuser");
		expect(done.code).toBe(1);
	});

	test("a member of the owner role: fail", async () => {
		const { done, line } = await preflight(ROLE.member);
		expect(line("database.role").is).toBe("fail session_is_member_of_owner");
		expect(done.code).toBe(1);
	});
});

describe("the other database lines on a real server", () => {
	test("a database name the server does not have: it answered and refused (DR2-8)", async () => {
		const { done, line } = await preflight(ROLE.runtime, name("absent"));
		expect(line("database.reachable").is).toBe(
			"fail database_refused_connection",
		);
		expect(line("database.schema").is).toBe("unknown database_unreachable");
		expect(done.code).toBe(1);
		expect(done.stderr).toBe("");
		expect(done.all).not.toContain("doctor_fix_");
	});

	test("a simulated call in the future is not looked at; a real one fails the clock line (DR2-5)", async () => {
		await asOwner(
			"insert into calls (direction, provider, provider_call_id, started_at, is_simulated) values ('inbound', 'test', 'doctor-fix-sim', '2099-01-01T00:00:00Z', true)",
		);
		try {
			expect((await preflight(ROLE.runtime)).line("database.clock").is).toBe(
				"pass clocks_agree",
			);
			await asOwner(
				"insert into calls (direction, provider, provider_call_id, started_at) values ('inbound', 'test', 'doctor-fix-real', '2099-01-01T00:00:00Z')",
			);
			expect((await preflight(ROLE.runtime)).line("database.clock").is).toBe(
				"fail stored_call_in_future",
			);
		} finally {
			await asOwner(
				"delete from calls where provider_call_id like 'doctor-fix-%'",
			);
		}
	});
});
