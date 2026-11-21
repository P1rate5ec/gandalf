// `pnpm doctor`, the read-only pre-call check: the command's main function against a migrated
// embedded database and a temporary spool directory in each state an operator can meet. The
// database is PGlite throughout: nothing here ran against a PostgreSQL server or a real brain.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import { CHECK_IDS } from "../../../src/services/doctor/report.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";
import {
	codeOf,
	completeEnv,
	FULL_BUSINESS,
	GATED_COMMIT,
	harness,
	loadDoctor,
	makeRepo,
	statusOf,
	writeBusiness,
} from "./doctor_support.js";

let t: TestDatabase;
let repo: string;
let spoolDir: string;

beforeAll(loadDoctor);
beforeEach(async () => {
	t = await createTestDatabase();
	repo = makeRepo();
	writeBusiness(repo, FULL_BUSINESS);
	spoolDir = join(mkdtempSync(join(tmpdir(), "nick-doctor-spool-")), "spool");
	mkdirSync(spoolDir, { mode: 0o700 });
});
afterEach(async () => {
	await t.close();
	rmSync(repo, { recursive: true, force: true });
	rmSync(join(spoolDir, ".."), { recursive: true, force: true });
});

const make = (
	over: Parameters<typeof harness>[0] extends infer O ? Partial<O> : never = {},
) => harness({ db: t.db, spoolDir, repoRoot: repo, ...over });

describe("a clean setup", () => {
	test("every line is there, in order, and nothing fails", async () => {
		const { run, report } = await make().json();
		expect(report.checks.map((check) => check.id)).toEqual([...CHECK_IDS]);
		// PGlite's one session owns the tables, so the role line fails here by design (below).
		const others = report.checks.filter(
			(check) => check.id !== "database.role",
		);
		expect(others.map((check) => [check.id, check.status])).toEqual(
			others.map((check) => [check.id, "pass"]),
		);
		expect(codeOf(report, "database.role")).toBe("session_is_owner_role");
		expect(run.code).toBe(1);
		expect(run.stderr).toBe("");
	});

	test("on the embedded driver the role line is unknown and the run is ok by default", async () => {
		const { run, report } = await make({ driver: "pglite" }).json();
		expect(statusOf(report, "database.role")).toBe("unknown");
		expect(report.summary).toEqual({
			pass: 14,
			warn: 0,
			fail: 0,
			unknown: 1,
			ok: true,
			exit_code: 0,
		});
		expect(run.code).toBe(0);
	});

	test("before a real call the same unknown line fails closed", async () => {
		const { run, report } = await make({ driver: "pglite" }).json([
			"--for",
			"live",
		]);
		expect(report.mode).toBe("live");
		expect(run.code).toBe(1);
	});

	test("the text form has one line per check and the summary", async () => {
		const run = await make({ driver: "pglite" }).run();
		const lines = run.stdout.trimEnd().split("\n");
		expect(lines).toHaveLength(CHECK_IDS.length + 2);
		expect(lines[0]).toBe("doctor: pre-call check, mode default");
		expect(lines.at(-1)).toBe(
			"doctor: 14 pass, 0 warn, 0 fail, 1 unknown: ok (exit 0)",
		);
		for (const [index, id] of CHECK_IDS.entries())
			expect(lines[index + 1]).toMatch(
				new RegExp(`^(pass|warn|fail|unknown) +${id.replace(".", "\\.")} `),
			);
	});
});

describe("usage", () => {
	test.each([
		[["--bogus"]],
		[["--for"]],
		[["--for", "production"]],
		[["extra"]],
		[["--json", "--json", "x"]],
	])("%j is a usage error: exit 2, one line, no check run", async (argv) => {
		let opened = false;
		const run = await make({
			over: {
				openDatabase: async () => {
					opened = true;
					return undefined;
				},
			},
		}).run(argv);
		expect(run.code).toBe(2);
		expect(run.stdout).toBe("");
		expect(run.stderr).toBe("usage: pnpm doctor [--for live] [--json]\n");
		expect(opened).toBe(false);
	});
});

describe("the environment", () => {
	test("missing variables are named and the run fails", async () => {
		const { run, report } = await make({ env: { SPOOL_DIR: spoolDir } }).json();
		const brain = report.checks.find((check) => check.id === "env.brain");
		expect(brain?.status).toBe("fail");
		expect(brain?.details?.variables).toEqual(["BRAIN_API_TOKEN"]);
		const model = report.checks.find((check) => check.id === "env.model");
		expect(model?.status).toBe("fail");
		expect(model?.details?.variables).toEqual(["LLM_PROVIDER"]);
		expect(run.code).toBe(1);
	});

	test("a provider without its key or model names both", async () => {
		const env = {
			...completeEnv(spoolDir),
			ANTHROPIC_API_KEY: "",
			LLM_MODEL: undefined,
		};
		const { report } = await make({ env }).json();
		expect(
			report.checks.find((check) => check.id === "env.model")?.details
				?.variables,
		).toEqual(["ANTHROPIC_API_KEY", "LLM_MODEL"]);
		expect(
			report.checks.find((check) => check.id === "env.brain")?.details
				?.variables,
		).toEqual(["ANTHROPIC_API_KEY"]);
	});
});

describe("the database target (SEC-9)", () => {
	const embeddedEnv = () => {
		const {
			DATABASE_URL: _url,
			DATABASE_MIGRATE: _migrate,
			...rest
		} = completeEnv(spoolDir);
		return rest;
	};

	test("DATABASE_URL unset: said plainly, a warning, and the database lines are unknown", async () => {
		const { run, report } = await make({
			db: undefined,
			env: embeddedEnv(),
		}).json();
		expect(statusOf(report, "database.target")).toBe("warn");
		expect(codeOf(report, "database.target")).toBe("embedded_database");
		for (const id of [
			"database.reachable",
			"database.schema",
			"database.role",
			"database.clock",
		]) {
			expect(statusOf(report, id)).toBe("unknown");
			expect(codeOf(report, id)).toBe("embedded_database_not_opened");
		}
		expect(run.code).toBe(0);
	});

	test("DATABASE_URL unset before a real call: fail", async () => {
		const { run, report } = await make({
			db: undefined,
			env: embeddedEnv(),
		}).json(["--for", "live"]);
		expect(statusOf(report, "database.target")).toBe("fail");
		expect(run.code).toBe(1);
	});
});

describe("the database", () => {
	test("a schema behind the code is named and fails", async () => {
		await t.db.execute(sql`alter table calls drop column summary`);
		const { run, report } = await make({ driver: "pglite" }).json();
		const schema = report.checks.find(
			(check) => check.id === "database.schema",
		);
		expect(schema?.status).toBe("fail");
		expect(schema?.details).toEqual({
			missing: ["calls.summary"],
			missing_total: 1,
		});
		expect(statusOf(report, "database.reachable")).toBe("pass");
		expect(run.code).toBe(1);
	});

	test("a stored call in the future fails the clock line", async () => {
		await t.db.execute(
			sql`insert into calls (direction, provider, provider_call_id, started_at) values ('inbound', 'test', 'future', '2099-01-01T00:00:00Z')`,
		);
		const { report } = await make({ driver: "pglite" }).json();
		expect(codeOf(report, "database.clock")).toBe("stored_call_in_future");
	});
});

describe("the business configuration", () => {
	test("the shipped empty file: facts unknown is a warning, booking not configured", async () => {
		writeBusiness(repo, "# nothing configured\n");
		const { run, report } = await make({ driver: "pglite" }).json();
		expect(statusOf(report, "config.business")).toBe("pass");
		expect(statusOf(report, "config.facts")).toBe("warn");
		expect(statusOf(report, "config.appointments")).toBe("warn");
		expect(run.code).toBe(0);
	});

	test("before a real call the gating facts fail", async () => {
		writeBusiness(repo, "{}\n");
		const { run, report } = await make({ driver: "pglite" }).json([
			"--for",
			"live",
		]);
		expect(statusOf(report, "config.facts")).toBe("fail");
		expect(run.code).toBe(1);
	});

	test("a file that does not validate fails, and its two dependent lines are unknown", async () => {
		writeBusiness(repo, "business: { nmae: oops }\n");
		const { run, report } = await make({ driver: "pglite" }).json();
		expect(codeOf(report, "config.business")).toBe(
			"business_configuration_invalid",
		);
		expect(statusOf(report, "config.facts")).toBe("unknown");
		expect(statusOf(report, "config.appointments")).toBe("unknown");
		expect(run.code).toBe(1);
	});

	test("a missing file fails the same way", async () => {
		rmSync(join(repo, "business.yaml"));
		const { report } = await make({ driver: "pglite" }).json();
		expect(statusOf(report, "config.business")).toBe("fail");
	});
});

describe("the last recorded gate", () => {
	const gate = async (over: Parameters<typeof make>[0] = {}) => {
		const { run, report } = await make({ driver: "pglite", ...over }).json();
		const line = report.checks.find((check) => check.id === "gate.last_run");
		return { run, line };
	};

	test("HEAD is the gated commit: pass, with commit, verdict and date", async () => {
		const { line } = await gate();
		expect(line?.status).toBe("pass");
		expect(line?.details).toEqual({
			commit: GATED_COMMIT.slice(0, 12),
			verdict: "passed",
			complete: true,
			date: "2026-11-19T13:12:52.597Z",
			head_is_gated_commit: true,
		});
	});

	test("HEAD is another commit: a warning", async () => {
		const { run, line } = await gate({
			over: { gitHead: async () => `${"d".repeat(40)}\n` },
		});
		expect(line?.status).toBe("warn");
		expect(line?.code).toBe("head_differs_from_gated_commit");
		expect(run.code).toBe(0);
	});

	test("git is unavailable: unknown", async () => {
		const { line } = await gate({ over: { gitHead: async () => undefined } });
		expect(line?.status).toBe("unknown");
		expect(line?.code).toBe("git_head_not_readable");
	});

	test("git throws: unknown, never a crash", async () => {
		const { line } = await gate({
			over: {
				gitHead: async () => {
					throw new Error("spawn git ENOENT");
				},
			},
		});
		expect(line?.status).toBe("unknown");
	});

	test("the last run failed: fail", async () => {
		rmSync(repo, { recursive: true, force: true });
		repo = makeRepo({
			date: "2026-11-19T13:12:52.597Z",
			commit: GATED_COMMIT,
			complete: true,
			verdict: "failed",
		});
		writeBusiness(repo, FULL_BUSINESS);
		const { run, line } = await gate();
		expect(line?.status).toBe("fail");
		expect(run.code).toBe(1);
	});

	test("no record file: unknown", async () => {
		rmSync(join(repo, "docs/status/gate_runs.jsonl"));
		const { line } = await gate();
		expect(line?.status).toBe("unknown");
		expect(line?.code).toBe("gate_record_not_readable");
	});
});
