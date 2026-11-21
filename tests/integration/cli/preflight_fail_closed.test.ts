// `pnpm preflight` fails closed: a check that throws or does not answer is `fail` or `unknown`,
// never pass, and the run still ends with every line. The bounds are fired by the test, so no
// case depends on this machine's speed. Then the command itself, as a child process.
import { spawn, spawnSync } from "node:child_process";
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
import {
	CHECK_IDS,
	preflightReportSchema,
} from "../../../src/services/preflight/report.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";
import {
	FULL_BUSINESS,
	harness,
	loadPreflight,
	makeRepo,
	manualTimers,
	SENTINEL,
	statusOf,
	writeBusiness,
} from "./preflight_support.js";
import { REPO_ROOT, STACK_LINE } from "./run_cli.js";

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

describe("it fails closed", () => {
	test("a database that never answers: the lines are reported at their bound and the run ends", async () => {
		const manual = manualTimers();
		const run = await harness({
			db: t.db,
			spoolDir,
			repoRoot: repo,
			over: {
				timers: manual.timers,
				// The timers fire only here, once the open is under way: no real time is involved.
				openDatabase: () => {
					setImmediate(manual.fire);
					return new Promise(() => undefined);
				},
			},
		}).run(["--json"]);
		const report = preflightReportSchema.parse(JSON.parse(run.stdout));
		expect(report.checks.map((check) => check.id)).toEqual([...CHECK_IDS]);
		const reachable = report.checks.find(
			(check) => check.id === "database.reachable",
		);
		expect(reachable?.status).toBe("fail");
		expect(reachable?.code).toBe("timed_out");
		for (const id of ["database.schema", "database.role", "database.clock"])
			expect(statusOf(report, id)).toBe("unknown");
		// Every other line ran as usual after it.
		expect(statusOf(report, "spool.directory")).toBe("pass");
		expect(statusOf(report, "gate.last_run")).toBe("pass");
		expect(run.code).toBe(1);
	});

	test("a database that opens after the bound passed is closed, not leaked", async () => {
		const manual = manualTimers();
		let closed = 0;
		let open: (handle: {
			driver: "pglite";
			db: typeof t.db;
			close(): Promise<void>;
		}) => void = () => undefined;
		const run = await harness({
			db: t.db,
			spoolDir,
			repoRoot: repo,
			over: {
				timers: manual.timers,
				openDatabase: () => {
					setImmediate(manual.fire);
					return new Promise((resolve) => {
						open = resolve;
					});
				},
			},
		}).run(["--json"]);
		expect(run.code).toBe(1);
		open({
			driver: "pglite",
			db: t.db,
			close: async () => {
				closed++;
			},
		});
		await new Promise((resolve) => setImmediate(resolve));
		expect(closed).toBe(1);
	});

	test("a database handle whose every read throws: fail and unknown lines, never pass", async () => {
		const broken = new Proxy(
			{},
			{ get: () => () => Promise.reject(new Error(`${SENTINEL} broken`)) },
		);
		const run = await harness({
			db: broken as never,
			spoolDir,
			repoRoot: repo,
		}).run(["--json"]);
		const report = preflightReportSchema.parse(JSON.parse(run.stdout));
		expect(statusOf(report, "database.reachable")).toBe("fail");
		for (const id of ["database.schema", "database.role", "database.clock"])
			expect(statusOf(report, id)).toBe("unknown");
		expect(run.all).not.toContain(SENTINEL);
	});

	test("a close that throws or hangs does not change the result or hang the run", async () => {
		const manual = manualTimers();
		const closes = [
			() => Promise.reject(new Error("x")),
			() => {
				// Only the close's own bound is pending now; it fires and the run goes on.
				setImmediate(manual.fire);
				return new Promise<void>(() => undefined);
			},
		];
		for (const close of closes) {
			const run = await harness({
				db: t.db,
				spoolDir,
				repoRoot: repo,
				over: {
					timers: manual.timers,
					openDatabase: async () => ({ driver: "pglite", db: t.db, close }),
				},
			}).run(["--json"]);
			const report = preflightReportSchema.parse(JSON.parse(run.stdout));
			expect(statusOf(report, "database.reachable")).toBe("pass");
			expect(statusOf(report, "gate.last_run")).toBe("pass");
			expect(run.code).toBe(0);
		}
	});

	test("an output stream that throws is exit 3, not a crash", async () => {
		const h = harness({ db: t.db, spoolDir, repoRoot: repo });
		const { runPreflight } = await import("../../../src/cli/preflight.js");
		const err: string[] = [];
		const code = await runPreflight([], {
			...h.ctx,
			stdout: () => {
				throw new Error(`${SENTINEL} EPIPE`);
			},
			stderr: (text) => {
				err.push(text);
			},
		});
		expect(code).toBe(3);
		expect(err.join("")).toBe("preflight: could not run: Error\n");
	});
});

describe("the command itself (a child process, an explicit environment, never a .env file)", () => {
	/** As run_cli.ts runs a command, with arguments. */
	const runWith = (args: string[], env: Record<string, string>) =>
		spawnSync(
			process.execPath,
			[
				"--import",
				import.meta.resolve("tsx"),
				join(REPO_ROOT, "src/cli/preflight.ts"),
				...args,
			],
			{
				cwd: REPO_ROOT,
				env: {
					PATH: process.env.PATH ?? "",
					HOME: process.env.HOME ?? "",
					...env,
				},
				encoding: "utf8",
				timeout: 300_000, // a hang guard only, as in run_cli.ts
			},
		);

	test("exit 2 and the usage line on a usage error", () => {
		const done = runWith(["--for", "tomorrow"], {});
		expect(done.signal).toBeNull();
		expect(done.status).toBe(2);
		expect(done.stdout).toBe("");
		expect(done.stderr).toBe(
			"usage: pnpm preflight [--for live] [--expect-brain stopped|running] [--json]\n",
		);
	});

	test("a bare environment: the JSON document validates, names the missing variable, exit 1, nothing created", () => {
		const scratch = join(outer, "cwd-spool");
		const embedded = join(outer, "pglite");
		const done = runWith(["--json"], {
			SPOOL_DIR: scratch,
			PGLITE_DATA_DIR: embedded,
		});
		expect(done.signal).toBeNull();
		expect(done.stderr).toBe("");
		expect(done.status).toBe(1);
		const report = preflightReportSchema.parse(JSON.parse(done.stdout));
		expect(report.checks.map((check) => check.id)).toEqual([...CHECK_IDS]);
		expect(
			report.checks.find((check) => check.id === "env.brain")?.details
				?.variables,
		).toEqual(["BRAIN_API_TOKEN"]);
		expect(
			report.checks.find((check) => check.id === "database.target")?.code,
		).toBe("embedded_database");
		expect(statusOf(report, "database.reachable")).toBe("skipped");
		expect(statusOf(report, "config.business")).toBe("pass");
		expect(done.stdout).not.toContain(SENTINEL);
		expect(done.stdout).not.toMatch(STACK_LINE);
		expect(existsSync(scratch)).toBe(false);
		expect(existsSync(embedded)).toBe(false);
	});

	test("DR2-19: a reader that closed the pipe (`| true`): exit 3, nothing on stderr, no stack", async () => {
		const child = spawn(
			process.execPath,
			[
				"--import",
				import.meta.resolve("tsx"),
				join(REPO_ROOT, "src/cli/preflight.ts"),
			],
			{
				cwd: REPO_ROOT,
				env: {
					PATH: process.env.PATH ?? "",
					HOME: process.env.HOME ?? "",
					SPOOL_DIR: join(outer, "cwd-spool"),
					PGLITE_DATA_DIR: join(outer, "pglite"),
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		// The read end is closed before the command has started: its first write meets EPIPE.
		child.stdout.destroy();
		let stderr = "";
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			stderr += text;
		});
		const [code, signal] = await new Promise<
			[number | null, NodeJS.Signals | null]
		>((resolve) => child.on("close", (c, s) => resolve([c, s])));
		expect(signal).toBeNull();
		expect(stderr).not.toMatch(STACK_LINE);
		expect(stderr).not.toContain("EPIPE");
		expect(stderr).toBe("");
		expect(code).toBe(3);
	});
});
