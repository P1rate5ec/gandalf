// `pnpm preflight`, fix round 1: the pins the review asked for (DR2-2, DR2-11, DR2-12). Each
// names the mutation it kills. In-process cases use the harness (timers never fire); the two
// child-process cases run the real command with an explicit environment and no .env file.
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { gitRunner, readGateGit } from "../../../src/cli/preflight_git.js";
import { openPreflightDatabase } from "../../../src/cli/preflight_probes.js";
import {
	CHECK_IDS,
	preflightCrashSchema,
	preflightReportSchema,
} from "../../../src/services/preflight/report.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";
import {
	completeEnv,
	FULL_BUSINESS,
	GATED_COMMIT,
	harness,
	loadPreflight,
	makeRepo,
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
	outer = mkdtempSync(join(tmpdir(), `nick-preflight-${SENTINEL}-`));
	spoolDir = join(outer, "spool");
	mkdirSync(spoolDir, { mode: 0o700 });
});
afterEach(async () => {
	await t.close();
	rmSync(repo, { recursive: true, force: true });
	rmSync(outer, { recursive: true, force: true });
});

const make = (
	over: Parameters<typeof harness>[0] extends infer O ? Partial<O> : never = {},
) => harness({ db: t.db, driver: "pglite", spoolDir, repoRoot: repo, ...over });

describe("a model id the code does not know (DR2-2)", () => {
	const env = () => ({
		...completeEnv(spoolDir),
		LLM_MODEL: `model-${SENTINEL}`,
		REPLY_JUDGE_MODEL: `judge-${SENTINEL}`,
	});

	test.each([[[] as string[]], [["--json"]]])(
		"is a warning naming the variable, and the id is never printed (%j)",
		async (argv) => {
			const run = await make({ env: env() }).run(argv);
			expect(run.stderr).toBe("");
			expect(run.all).not.toContain(SENTINEL);
			expect(run.stdout).toMatch(
				/model_not_in_capability_table|not in the code's capability table/,
			);
			expect(run.stdout).toContain("LLM_MODEL");
			expect(run.stdout).toContain("REPLY_JUDGE_MODEL");
		},
	);

	test("nothing is written to the console while the checks run (no client is built)", async () => {
		const seen: unknown[] = [];
		const original = { log: console.log, warn: console.warn };
		console.log = console.warn = (...args) => {
			seen.push(args);
		};
		try {
			const { report } = await make({ env: env() }).json();
			expect(statusOf(report, "env.model")).toBe("warn");
		} finally {
			Object.assign(console, original);
		}
		expect(seen).toEqual([]);
	});
});

describe("the business file's failure (M32)", () => {
	test("is reported as its class, and no absolute path is printed", async () => {
		writeBusiness(repo, "business: { nmae: oops }\n");
		for (const argv of [[], ["--json"]]) {
			const run = await make().run(argv);
			expect(run.all).not.toContain(repo);
			expect(run.all).not.toContain(tmpdir());
			expect(run.all).not.toContain("nmae");
		}
		const { report } = await make().json();
		const line = report.checks.find((check) => check.id === "config.business");
		expect(line?.details).toEqual({ error: "ConfigError" });
	});
});

describe("the database handle (M33)", () => {
	test("is closed exactly once after a run that read it", async () => {
		let closed = 0;
		const run = await make({
			over: {
				openDatabase: async () => ({
					driver: "pglite",
					db: t.db,
					close: async () => {
						closed++;
					},
				}),
			},
		}).run(["--json"]);
		expect(run.code).toBe(0);
		expect(closed).toBe(1);
	});
});

describe("the opener (M38)", () => {
	test("asks for one connection, the per-turn profile, and a logger that prints nothing", async () => {
		const asked: Record<string, unknown>[] = [];
		const closes: number[] = [];
		const env = { DATABASE_URL: "postgres://x@127.0.0.1:1/y" };
		const opened = await openPreflightDatabase(env, (async (
			options: Record<string, unknown>,
		) => {
			asked.push(options);
			return {
				driver: "postgres",
				db: t.db,
				close: async () => {
					closes.push(1);
				},
			};
		}) as never);
		expect(asked).toHaveLength(1);
		const [options] = asked;
		expect(options?.connectionString).toBe(env.DATABASE_URL);
		expect(options?.poolMax).toBe(1);
		expect(options?.profile).toBe("turn");
		expect(options?.migrate).toBeUndefined();
		const logger = options?.logger as { warn(...args: unknown[]): unknown };
		const seen: unknown[] = [];
		const original = {
			log: console.log,
			warn: console.warn,
			error: console.error,
		};
		console.log =
			console.warn =
			console.error =
				(...args) => {
					seen.push(args);
				};
		try {
			expect(logger.warn({ host: "h" }, "connection error")).toBeUndefined();
		} finally {
			Object.assign(console, original);
		}
		expect(seen).toEqual([]);
		await opened?.close();
		expect(closes).toEqual([1]);
	});
});

describe("git (M41)", () => {
	test("runs with GIT_OPTIONAL_LOCKS=0, PATH alone, and no GIT_DIR or GIT_WORK_TREE", async () => {
		// A stand-in `git` first on PATH: it records its arguments and environment, then answers.
		const bin = join(outer, "bin");
		mkdirSync(bin);
		const log = join(outer, "git-calls.log");
		writeFileSync(
			join(bin, "git"),
			`#!/bin/sh
{ echo "ARGS $*"; /usr/bin/env; echo END; } >> "${log}"
case "$1 $2" in
  "rev-parse --show-toplevel") pwd -P ;;
  "rev-parse --verify") echo ${GATED_COMMIT} ;;
esac
exit 0
`,
		);
		chmodSync(join(bin, "git"), 0o755);
		const git = gitRunner({
			PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
			GIT_DIR: join(outer, "elsewhere.git"),
			GIT_WORK_TREE: join(outer, "elsewhere"),
			GIT_INDEX_FILE: join(outer, "elsewhere.index"),
			HOME: outer,
		});
		const saved = { ...process.env };
		process.env.GIT_DIR = join(outer, "elsewhere.git");
		process.env.GIT_WORK_TREE = join(outer, "elsewhere");
		let facts: Awaited<ReturnType<typeof readGateGit>>;
		try {
			facts = await readGateGit(
				git,
				repo,
				GATED_COMMIT,
				new AbortController().signal,
			);
		} finally {
			process.env.GIT_DIR = saved.GIT_DIR;
			process.env.GIT_WORK_TREE = saved.GIT_WORK_TREE;
			if (saved.GIT_DIR === undefined) delete process.env.GIT_DIR;
			if (saved.GIT_WORK_TREE === undefined) delete process.env.GIT_WORK_TREE;
		}
		expect(facts).toEqual({
			is_this_repository: true,
			head: GATED_COMMIT,
			uncommitted_paths: [],
		});
		const calls = readFileSync(log, "utf8").split("END\n").filter(Boolean);
		expect(calls).toHaveLength(3);
		for (const call of calls) {
			const names = call
				.split("\n")
				.filter((line) => line.includes("=") && !line.startsWith("ARGS"))
				.map((line) => line.slice(0, line.indexOf("=")))
				// The shell's own bookkeeping, set by /bin/sh, not passed by the command.
				.filter((name) => !["PWD", "SHLVL", "_", "OLDPWD"].includes(name));
			expect(names.sort()).toEqual(["GIT_OPTIONAL_LOCKS", "PATH"]);
			expect(call).toContain("GIT_OPTIONAL_LOCKS=0\n");
			expect(call).not.toContain("GIT_DIR");
			expect(call).not.toContain("GIT_WORK_TREE");
		}
	});
});

describe("the command could not run (DR2-12)", () => {
	test("with --json a consumer still gets one small valid document, exit 3", async () => {
		const h = make();
		const { runPreflight } = await import("../../../src/cli/preflight.js");
		const out: string[] = [];
		const err: string[] = [];
		let first = true;
		const code = await runPreflight(["--json"], {
			...h.ctx,
			stdout: (text) => {
				if (first) {
					first = false;
					throw new TypeError(`${SENTINEL} EPIPE`);
				}
				out.push(text);
			},
			stderr: (text) => {
				err.push(text);
			},
		});
		expect(code).toBe(3);
		expect(err.join("")).toBe("preflight: could not run: TypeError\n");
		expect(preflightCrashSchema.parse(JSON.parse(out.join("")))).toEqual({
			version: 2,
			error: "could_not_run",
			class: "TypeError",
		});
	});

	test("without --json nothing is added to stdout", async () => {
		const h = make();
		const { runPreflight } = await import("../../../src/cli/preflight.js");
		const out: string[] = [];
		let first = true;
		const code = await runPreflight([], {
			...h.ctx,
			stdout: (text) => {
				if (first) {
					first = false;
					throw new Error("EPIPE");
				}
				out.push(text);
			},
			stderr: () => undefined,
		});
		expect(code).toBe(3);
		expect(out).toEqual([]);
	});

	test.each([
		[
			"a clock that throws",
			() => {
				throw new RangeError("no clock");
			},
		],
		["a clock that gives an invalid date", () => new Date(Number.NaN)],
	])(
		"%s costs the timestamp and the clock line, never the finished lines",
		async (_name, now) => {
			const clock = new ManualClock(new Date());
			clock.now = now as never;
			const run = await make({ over: { clock } }).run(["--json"]);
			const report = preflightReportSchema.parse(JSON.parse(run.stdout));
			expect(report.generated_at).toBeNull();
			expect(report.checks.map((check) => check.id)).toEqual([...CHECK_IDS]);
			expect(statusOf(report, "database.clock")).toBe("unknown");
			expect(statusOf(report, "spool.directory")).toBe("pass");
			expect(statusOf(report, "gate.last_run")).toBe("pass");
			expect(run.code).toBe(1);
			expect(run.stderr).toBe("");
		},
	);
});

describe("the real command as a child process", () => {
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
				timeout: 300_000, // a hang guard only
			},
		);

	test("M39 and DR2-2: a server that is not there and an unknown model id: stderr empty, stdout one JSON document", () => {
		const done = runWith(["--json"], {
			...completeEnv(join(outer, "child-spool")),
			DATABASE_URL: `postgres://runtime:${SENTINEL}@127.0.0.1:1/nick${SENTINEL}`,
			LLM_MODEL: `model-${SENTINEL}`,
			REPLY_JUDGE_MODEL: `judge-${SENTINEL}`,
		});
		expect(done.signal).toBeNull();
		expect(done.stderr).toBe("");
		const report = preflightReportSchema.parse(JSON.parse(done.stdout));
		expect(statusOf(report, "database.reachable")).toBe("fail");
		const model = report.checks.find((check) => check.id === "env.model");
		expect(model?.status).toBe("warn");
		expect(model?.details).toEqual({
			variables: ["LLM_MODEL", "REPLY_JUDGE_MODEL"],
		});
		expect(done.status).toBe(1);
		expect(done.stdout).not.toContain(SENTINEL);
		expect(done.stdout).not.toContain("127.0.0.1");
		expect(done.stdout).not.toMatch(STACK_LINE);
	});

	test("the same in text form: one line per check, nothing on stderr, no id", () => {
		const done = runWith([], {
			...completeEnv(join(outer, "child-spool")),
			DATABASE_URL: `postgres://runtime:${SENTINEL}@127.0.0.1:1/nick${SENTINEL}`,
			LLM_MODEL: `model-${SENTINEL}`,
		});
		expect(done.stderr).toBe("");
		expect(done.stdout.trimEnd().split("\n")).toHaveLength(
			CHECK_IDS.length + 2,
		);
		expect(done.stdout).not.toContain(SENTINEL);
	});
});
