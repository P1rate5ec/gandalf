import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import { openPreflightDatabase } from "../../../src/cli/preflight_probes.js";
import { preflightReportSchema } from "../../../src/services/preflight/report.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";
import {
	completeEnv,
	exitedPid,
	FULL_BUSINESS,
	harness,
	listing,
	loadPreflight,
	makeRepo,
	rowCounts,
	SENTINEL,
	spoolRecord,
	statusOf,
	writeBusiness,
	writeLock,
} from "./preflight_support.js";
import { STACK_LINE } from "./run_cli.js";

let t: TestDatabase;
let repo: string;
let outer: string;
let spoolDir: string;

beforeAll(loadPreflight);
beforeEach(async () => {
	t = await createTestDatabase();
	repo = makeRepo();
	writeBusiness(repo, FULL_BUSINESS);
	// The directory's own name carries the sentinel: a printed absolute path would show it.
	outer = mkdtempSync(join(tmpdir(), `nick-preflight-${SENTINEL}-`));
	spoolDir = join(outer, "spool");
	mkdirSync(spoolDir, { mode: 0o700 });
});
afterEach(async () => {
	await t.close();
	rmSync(repo, { recursive: true, force: true });
	rmSync(outer, { recursive: true, force: true });
});

/** A spool directory in a busy state: unimported records, an unclean lock, a breaker file. */
async function busySpool(): Promise<void> {
	const spool = new FileLeadSpool(spoolDir);
	await spool.append(spoolRecord());
	await spool.append(spoolRecord());
	writeLock(spoolDir, exitedPid());
}

describe("no value is ever printed", () => {
	test.each([
		[[] as string[]],
		[["--json"]],
		[["--for", "live"]],
		[["--for", "live", "--json"]],
	])(
		"a valid setup whose every secret, path and record carries the sentinel (%j)",
		async (argv) => {
			await busySpool();
			const env = {
				...completeEnv(spoolDir),
				PGLITE_DATA_DIR: join(outer, "pglite"),
				REPLY_JUDGE_MODEL: "claude-haiku-5-5",
				BRAIN_HOST: `host-${SENTINEL}.example`,
				ADMIN_HOST: `host-${SENTINEL}.example`,
				ADMIN_LOGIN_FILE: join(outer, "login.json"),
			};
			const run = await harness({
				db: t.db,
				spoolDir,
				repoRoot: repo,
				env,
			}).run(argv);
			expect(run.stdout).not.toBe("");
			expect(run.all).not.toContain(SENTINEL);
			expect(run.all).not.toContain("+1555");
			expect(run.all).not.toMatch(/postgres:\/\//);
			expect(run.all).not.toMatch(STACK_LINE);
		},
	);

	test("every variable of the schema set to the sentinel itself (all invalid)", async () => {
		const names = [
			"DATABASE_URL",
			"DATABASE_MIGRATE",
			"DATABASE_CONNECT_TIMEOUT_MS",
			"DATABASE_STATEMENT_TIMEOUT_MS",
			"DATABASE_LOCK_TIMEOUT_MS",
			"DATABASE_READ_DEADLINE_MS",
			"DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS",
			"DATABASE_MAINTENANCE_TIMEOUT_MS",
			"BRAIN_API_TOKEN",
			"ADMIN_LOGIN_FILE",
			"ADMIN_HOST",
			"ADMIN_PORT",
			"BRAIN_HOST",
			"BRAIN_PORT",
			"LLM_PROVIDER",
			"ANTHROPIC_API_KEY",
			"LLM_MODEL",
			"LLM_TIMEOUT_MS",
			"LLM_EFFORT",
			"REPLY_JUDGE_MODEL",
			"REPLY_JUDGE_TIMEOUT_MS",
			"REPLY_JUDGE_EFFORT",
			"LLM_REFUSAL_FALLBACKS",
			"EVAL_CALLER_PROVIDER",
			"EVAL_CALLER_MODEL",
			"EVAL_CALLER_TIMEOUT_MS",
			"EVAL_JUDGE_PROVIDER",
			"EVAL_JUDGE_MODEL",
			"EVAL_JUDGE_TIMEOUT_MS",
			"LOG_LEVEL",
			"NODE_ENV",
			"PGLITE_DATA_DIR",
			"SPOOL_DIR",
		];
		const env = Object.fromEntries(
			names.map((name) => [name, `${SENTINEL}/${name.toLowerCase()}`]),
		);
		for (const argv of [[], ["--json"]]) {
			const run = await harness({
				db: t.db,
				spoolDir,
				repoRoot: repo,
				env,
			}).run(argv);
			expect(run.code).toBe(1);
			expect(run.all).not.toContain(SENTINEL);
			expect(run.all).toContain("BRAIN_PORT");
		}
		expect(existsSync(join(repo, SENTINEL))).toBe(false);
	});

	test("an error that carries the connection string in its message", async () => {
		const run = await harness({
			db: t.db,
			spoolDir,
			repoRoot: repo,
			over: {
				openDatabase: async () => {
					throw new Error(`connect failed for postgres://u:${SENTINEL}@h/db`);
				},
				git: async () => {
					throw new Error(`${SENTINEL} in a git error`);
				},
			},
		}).run(["--json"]);
		const report = preflightReportSchema.parse(JSON.parse(run.stdout));
		expect(statusOf(report, "database.reachable")).toBe("fail");
		expect(run.all).not.toContain(SENTINEL);
	});

	test("the real opener against a server that is not there: fail, and no host or password", async () => {
		const env = {
			...completeEnv(spoolDir),
			DATABASE_URL: `postgres://runtime:${SENTINEL}@127.0.0.1:1/nick${SENTINEL}`,
		};
		const run = await harness({
			db: t.db,
			spoolDir,
			repoRoot: repo,
			env,
			over: { openDatabase: openPreflightDatabase },
		}).run(["--json"]);
		const report = preflightReportSchema.parse(JSON.parse(run.stdout));
		expect(statusOf(report, "database.reachable")).toBe("fail");
		for (const id of ["database.schema", "database.role", "database.clock"])
			expect(statusOf(report, id)).toBe("unknown");
		expect(run.code).toBe(1);
		expect(run.all).not.toContain(SENTINEL);
		expect(run.all).not.toContain("127.0.0.1");
	});
});

describe("nothing is written", () => {
	test("row counts and the spool directory's listing are the same before and after", async () => {
		await busySpool();
		const counts = await rowCounts(t.db);
		const files = listing(outer);
		const repoFiles = listing(repo);
		expect(files.some((line) => line.includes("brain.lock"))).toBe(true);
		const h = harness({ db: t.db, spoolDir, repoRoot: repo });
		for (const argv of [[], ["--json"], ["--for", "live"]]) await h.run(argv);
		expect(await rowCounts(t.db)).toEqual(counts);
		expect(listing(outer)).toEqual(files);
		expect(listing(repo)).toEqual(repoFiles);
	});

	test("no lock is taken and no file appears in a clean spool directory", async () => {
		const files = listing(outer);
		await harness({ db: t.db, spoolDir, repoRoot: repo }).run();
		expect(listing(outer)).toEqual(files);
		expect(existsSync(join(spoolDir, "brain.lock"))).toBe(false);
	});

	test("a missing spool directory is not created", async () => {
		const missing = join(outer, "not-there");
		const env = { ...completeEnv(spoolDir), SPOOL_DIR: missing };
		await harness({ db: t.db, spoolDir, repoRoot: repo, env }).run();
		expect(existsSync(missing)).toBe(false);
	});

	test("the real opener never opens or creates the embedded database", async () => {
		const dataDir = join(outer, "pglite");
		expect(
			await openPreflightDatabase({ PGLITE_DATA_DIR: dataDir }),
		).toBeUndefined();
		expect(
			await openPreflightDatabase({
				PGLITE_DATA_DIR: dataDir,
				DATABASE_URL: "",
			}),
		).toBeUndefined();
		expect(existsSync(dataDir)).toBe(false);
	});
});
