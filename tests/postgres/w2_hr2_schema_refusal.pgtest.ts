// HR-2 on a real PostgreSQL server (run only through `pnpm test:pg`): a database behind the code
// (here: `contacts.phone_raw_verified_at` of migration 0006 dropped again, as a database at 0005
// lacks it), opened by a real command with DATABASE_MIGRATE=off as the runtime role. The one line
// printed names the missing column and says to run `pnpm db:migrate` as the owner role, and holds
// nothing about the database: not the connection string, the user, the host, the port, the
// database name or a role name. Today the line names nothing.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runCli } from "../integration/cli/run_cli.js";
import { createScratchPg, type ScratchPg } from "./support.js";
import { grantRuntime } from "./w2_r3b_pg_support.js";

// Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let scratch: ScratchPg;
let dir: string;

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	await grantRuntime(scratch);
	await scratch.admin("alter table contacts drop column phone_raw_verified_at");
	dir = mkdtempSync(join(tmpdir(), "nick-hr2-pg-"));
});

afterAll(async () => {
	rmSync(dir, { recursive: true, force: true });
	await scratch?.drop();
});

/** The admin URL on the scratch database, taking the runtime role. */
function runtimeUrl(): string {
	const url = new URL(ADMIN);
	url.pathname = `/${scratch.database}`;
	url.searchParams.set("options", `-c role=${scratch.runtime_role}`);
	return url.toString();
}

test("HR-2d (PostgreSQL) a database lacking contacts.phone_raw_verified_at, migrations off, as the runtime role: the one printed line names it, says to run pnpm db:migrate as the owner role, and holds nothing about the database", () => {
	const url = runtimeUrl();
	const r = runCli("src/cli/retention_purge.ts", {
		DATABASE_URL: url,
		DATABASE_MIGRATE: "off",
		SPOOL_DIR: join(dir, "spool"),
	});
	expect(r.signal, "it ended by itself").toBeNull();
	expect(r.status).toBe(1);
	const lines = r.stderr.split("\n").filter((line) => line !== "");
	expect(lines, "one line").toHaveLength(1);
	const [line = ""] = lines;
	expect(line).toContain("run pnpm db:migrate as the owner role");
	expect(line).toContain("contacts.phone_raw_verified_at");
	const parsed = new URL(url);
	const secretish = [
		url,
		ADMIN,
		parsed.host,
		parsed.hostname,
		parsed.port,
		decodeURIComponent(parsed.username),
		scratch.database,
		scratch.runtime_role,
		scratch.owner_role,
	].filter((value) => value.length > 0);
	for (const value of secretish)
		expect(
			`${r.stdout}\n${r.stderr}`.includes(value),
			"a database detail was printed",
		).toBe(false);
});
