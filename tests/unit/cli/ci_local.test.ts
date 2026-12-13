// `pnpm ci:local`: the local stand-in for the hosted CI workflow. Every test here uses an
// injected runner; nothing spawns the gate. The command list is derived from the real
// .github/workflows/ci.yml, so a change there that the stand-in has not accounted for
// fails the drift tests below.

import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import {
	type CiDeps,
	COMMAND_PROFILES,
	ciLocal,
	classifyStep,
	derivePlan,
	type ExecOptions,
	type ExecResult,
	exitCodeFor,
	HOSTED_ACTIONS,
	installParentGuards,
	isEntryPoint,
	jobVerdict,
	makeRedactor,
	NO_AUDIT_JOB,
	NO_PG_JOB,
	parseArgs,
	parseAuditCounts,
	parseGitleaksCounts,
	parseJestCounts,
	parseSimCounts,
	parseVitestCounts,
	realExec,
	runVerdict,
	SETUP_RULES,
	serialise,
	type Verdict,
} from "../../../src/cli/ci_local.js";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const WORKFLOW = readFileSync(
	join(ROOT, ".github", "workflows", "ci.yml"),
	"utf8",
);
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

/**
 * Invented credential-shaped test values are joined from parts at runtime, so no source
 * line pairs a secret-looking name with a literal (the secret scan, gitleaks, would flag it).
 */
const fake = (...parts: string[]): string => parts.join("");
/** A URL with userinfo, built from parts for the same reason. */
const fakeUrl = (scheme: string, userinfo: string, rest: string): string =>
	fake(scheme, "://", userinfo, "@", rest);

/** What the stand-in must make of the workflow as it is today. Change with ci.yml, on purpose. */
const EXPECTED_PLAN = [
	{
		id: "gate",
		commands: ["pnpm check", "pnpm sim:all"],
		skipped: [
			"0 uses actions/checkout",
			"1 uses actions/setup-node",
			"2 uses pnpm/action-setup",
			"3 rule dependency-install",
		],
		services: [],
	},
	{
		id: "secrets",
		commands: ["gitleaks detect --no-banner --redact"],
		skipped: ["0 uses actions/checkout", "1 rule hosted-tool-install"],
		services: [],
	},
	{
		id: "audit",
		commands: ["pnpm audit --prod", "pnpm audit --audit-level high"],
		skipped: [
			"0 uses actions/checkout",
			"1 uses actions/setup-node",
			"2 uses pnpm/action-setup",
		],
		services: [],
	},
	{
		id: "mobile",
		commands: [
			"npm --prefix mobile run typecheck",
			"npm --prefix mobile test",
			"npm --prefix mobile run config:check",
		],
		skipped: [
			"0 uses actions/checkout",
			"1 uses actions/setup-node",
			"2 rule dependency-install",
		],
		services: [],
	},
	{
		id: "postgres",
		commands: ["pnpm test:pg"],
		skipped: [
			"0 uses actions/checkout",
			"1 uses actions/setup-node",
			"2 uses pnpm/action-setup",
			"3 rule dependency-install",
		],
		services: ["postgres"],
	},
];

function summarise(text: string) {
	return derivePlan(text).map((job) => ({
		id: job.id,
		commands: job.commands.map((c) => c.line),
		skipped: job.skipped.map((s) => `${s.step} ${s.rule}`),
		services: job.services,
	}));
}

describe("the phone app's jest counts", () => {
	test("suites and tests, as jest prints them", () => {
		expect(
			parseJestCounts(
				"Test Suites: 1 failed, 4 passed, 5 total\nTests:       2 failed, 121 passed, 123 total\nSnapshots:   0 total\n",
			),
		).toEqual({
			testFiles: { failed: 1, passed: 4, total: 5 },
			tests: { failed: 2, passed: 121, total: 123 },
		});
		expect(parseJestCounts("nothing ran")).toEqual({});
	});
	test("the mobile install is skipped as a dependency install; only that exact form", () => {
		const rule = SETUP_RULES.find((r) => r.id === "dependency-install");
		expect(rule?.claims(["npm ci --prefix mobile --ignore-scripts"])).toBe(
			true,
		);
		expect(
			rule?.forms.some((f) =>
				f.test("npm ci --prefix mobile --ignore-scripts"),
			),
		).toBe(true);
		expect(rule?.forms.some((f) => f.test("npm ci --prefix mobile"))).toBe(
			false,
		);
		// Any other npm install is not a setup step: it has no command profile, so it is refused.
		expect(rule?.claims(["npm install left-pad"])).toBe(false);
	});
});

describe("derivation from .github/workflows/ci.yml", () => {
	test("the real workflow yields exactly the expected jobs, commands and skipped steps", () => {
		expect(summarise(WORKFLOW)).toEqual(EXPECTED_PLAN);
	});

	test("every step of every job is either run or skipped with a reason (none falls through)", () => {
		for (const job of derivePlan(WORKFLOW)) {
			const used = new Set([
				...job.commands.map((c) => c.step),
				...job.skipped.map((s) => s.step),
			]);
			expect([...used].sort(), job.id).toEqual(
				Array.from({ length: job.stepCount }, (_, i) => i),
			);
			for (const skipped of job.skipped) {
				expect(
					skipped.reason.length,
					`${job.id} ${skipped.step}`,
				).toBeGreaterThan(20);
			}
		}
	});

	test("every derived command has a profile (a new command needs one, on purpose)", () => {
		for (const job of derivePlan(WORKFLOW)) {
			for (const command of job.commands) {
				expect(Object.keys(COMMAND_PROFILES), command.line).toContain(
					command.line,
				);
			}
		}
		const derived = derivePlan(WORKFLOW).flatMap((j) =>
			j.commands.map((c) => c.line),
		);
		expect(Object.keys(COMMAND_PROFILES).sort()).toEqual([...derived].sort());
	});

	test("every setup rule and every hosted action is used by the real workflow (no dead rule)", () => {
		const skipped = derivePlan(WORKFLOW).flatMap((j) => j.skipped);
		for (const rule of SETUP_RULES) {
			expect(
				skipped.some((s) => s.rule === `rule ${rule.id}`),
				rule.id,
			).toBe(true);
		}
		for (const action of Object.keys(HOSTED_ACTIONS)) {
			expect(
				skipped.some((s) => s.rule === `uses ${action}`),
				action,
			).toBe(true);
		}
	});

	test("the --no-pg and --no-audit jobs exist in the workflow", () => {
		const ids = derivePlan(WORKFLOW).map((j) => j.id);
		expect(ids).toContain(NO_PG_JOB);
		expect(ids).toContain(NO_AUDIT_JOB);
	});

	test("the workflow's step env is recorded by name only and not applied", () => {
		const pg = derivePlan(WORKFLOW).find((j) => j.id === "postgres");
		expect(pg?.commands[0]?.workflowEnvNames).toEqual(["PG_TEST_ADMIN_URL"]);
		expect(JSON.stringify(pg)).not.toContain("127.0.0.1");
	});

	test("a new job is caught: its command has no profile, so derivation refuses (N1)", () => {
		const extra = `${WORKFLOW}\n  lint-docs:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm docs:lint\n`;
		expect(() => derivePlan(extra)).toThrow(
			/job lint-docs step 0: run line "pnpm docs:lint" has no command profile/,
		);
	});

	test("a new job whose commands all have profiles is derived (and so differs from the expected plan)", () => {
		const extra = `${WORKFLOW}\n  again:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm sim:all\n`;
		const plan = summarise(extra);
		expect(plan).not.toEqual(EXPECTED_PLAN);
		expect(plan.at(-1)).toEqual({
			id: "again",
			commands: ["pnpm sim:all"],
			skipped: [],
			services: [],
		});
	});

	test("a new run step in an existing job is caught: no profile, derivation refuses (N1)", () => {
		const extra = WORKFLOW.replace(
			"      - run: pnpm sim:all\n",
			"      - run: pnpm sim:all\n      - run: npm ci\n",
		);
		expect(extra).not.toBe(WORKFLOW);
		expect(() => derivePlan(extra)).toThrow(
			/job gate step 6: run line "npm ci" has no command profile/,
		);
	});

	test("an unknown action step cannot be run or skipped: derivation refuses", () => {
		const extra = WORKFLOW.replace(
			"      - run: pnpm sim:all\n",
			"      - run: pnpm sim:all\n      - uses: actions/cache@0000000000000000000000000000000000000000\n",
		);
		expect(() => derivePlan(extra)).toThrow(/actions\/cache/);
	});

	test("a run line that is not one plain command is refused, not passed to a shell", () => {
		for (const line of [
			"pnpm check && pnpm sim:all",
			"pnpm check; rm -rf x",
			'echo "$HOME"',
			"pnpm check | tee x",
			"pnpm $(whoami)",
		]) {
			const yaml = `jobs:\n  j:\n    steps:\n      - run: ${JSON.stringify(line)}\n`;
			expect(() => derivePlan(yaml), line).toThrow(/plain command/);
		}
	});

	test("a step with neither run nor uses, and a job with no steps, are refused", () => {
		expect(() =>
			derivePlan("jobs:\n  j:\n    steps:\n      - name: nothing\n"),
		).toThrow(/neither run nor uses/);
		expect(() => derivePlan("jobs:\n  j:\n    runs-on: x\n")).toThrow(
			/no steps/,
		);
		expect(() => derivePlan("name: x\n")).toThrow(/jobs/);
	});

	test("a multi-line run step becomes one command per line, in order; comments are dropped", () => {
		const yaml =
			"jobs:\n  j:\n    steps:\n      - run: |\n          # a comment\n          pnpm sim:all\n          pnpm check\n";
		expect(summarise(yaml)[0]?.commands).toEqual([
			"pnpm sim:all",
			"pnpm check",
		]);
	});
});

describe("the skip rule (by content, never by position)", () => {
	test("dependency install is skipped wherever it appears", () => {
		const result = classifyStep({ run: "pnpm install --frozen-lockfile" });
		expect(result.kind).toBe("skip");
		if (result.kind === "skip")
			expect(result.rule).toBe("rule dependency-install");
	});

	test("an install with other flags, or as part of a larger step, is refused, never skipped silently or run", () => {
		expect(() => classifyStep({ run: "pnpm install" })).toThrow(
			/dependency-install/,
		);
		expect(() =>
			classifyStep({ run: "pnpm install --frozen-lockfile\npnpm check\n" }),
		).toThrow(/pnpm check/);
	});

	test("a step that installs a tool onto the hosted runner's PATH is skipped", () => {
		const step = derivePlan(WORKFLOW)
			.find((j) => j.id === "secrets")
			?.skipped.find((s) => s.rule === "rule hosted-tool-install");
		expect(step?.step).toBe(1);
		expect(
			classifyStep({
				run: 'mkdir -p "$RUNNER_TEMP/x"\necho "$RUNNER_TEMP/x" >> "$GITHUB_PATH"\n',
			}).kind,
		).toBe("skip");
	});

	test("the first step is not skipped just because it is first", () => {
		const plan = summarise(
			"jobs:\n  j:\n    steps:\n      - run: pnpm check\n",
		);
		expect(plan[0]?.commands).toEqual(["pnpm check"]);
	});

	test("hosted actions are skipped by action name, with the pinned ref ignored", () => {
		const result = classifyStep({ uses: "actions/checkout@abc" });
		expect(result).toMatchObject({
			kind: "skip",
			rule: "uses actions/checkout",
		});
	});
});

describe("verdicts and exit codes", () => {
	test.each<[Verdict[], Verdict]>([
		[["passed", "passed"], "passed"],
		[["failed", "skipped"], "failed"],
		[["passed", "failed"], "failed"],
		[["blocked", "skipped"], "blocked"],
		[["passed", "blocked"], "blocked"],
		[["skipped", "skipped"], "skipped"],
		[["skipped"], "skipped"],
	])("job of %j is %s", (commands, verdict) => {
		expect(jobVerdict(commands)).toBe(verdict);
	});

	test.each<[Verdict[], number]>([
		[["passed", "passed", "passed", "passed"], 0],
		[["passed", "skipped", "skipped", "passed"], 0],
		[["skipped", "skipped", "skipped", "skipped"], 0],
		[["failed", "passed", "passed", "passed"], 1],
		[["failed", "blocked", "passed", "passed"], 1],
		[["failed", "skipped", "blocked", "failed"], 1],
		[["blocked", "passed", "passed", "passed"], 3],
		[["blocked", "skipped", "passed", "blocked"], 3],
	])("jobs %j exit %i", (jobs, code) => {
		expect(exitCodeFor(jobs)).toBe(code);
	});
});

describe("arguments", () => {
	test("flags parse; unknown flags and unknown jobs are usage errors", () => {
		expect(parseArgs([])).toEqual({
			ok: true,
			job: undefined,
			noPg: false,
			noAudit: false,
			record: false,
		});
		expect(parseArgs(["--job", "secrets", "--record"])).toMatchObject({
			ok: true,
			job: "secrets",
			record: true,
		});
		expect(parseArgs(["--no-pg", "--no-audit"])).toMatchObject({
			noPg: true,
			noAudit: true,
		});
		expect(parseArgs(["--job"]).ok).toBe(false);
		expect(parseArgs(["--bogus"]).ok).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// The whole command with an injected runner.
// ---------------------------------------------------------------------------

type Script = Record<
	string,
	{
		code?: number | null;
		out?: string;
		spawnError?: string;
		timedOut?: boolean;
	}
>;

const VITEST_OK =
	" Test Files  120 passed (120)\n      Tests  1500 passed | 2 skipped (1502)\n";
const SIM_OK = "fixtures: 40 passed, 0 failed\n";
const JEST_OK =
	"Test Suites: 5 passed, 5 total\nTests:       123 passed, 123 total\n";
const GITLEAKS_OK =
	"\u001b[90m11:47PM\u001b[0m \u001b[32mINF\u001b[0m \u001b[1m198 commits scanned.\u001b[0m\n11:47PM INF no leaks found\n";

const ALL_PASS: Script = {
	"pnpm check": { out: VITEST_OK },
	"pnpm sim:all": { out: SIM_OK },
	"gitleaks detect --no-banner --redact": { out: GITLEAKS_OK },
	"pnpm audit --prod": { out: "No known vulnerabilities found\n" },
	"pnpm audit --audit-level high": { out: "No known vulnerabilities found\n" },
	"pnpm test:pg": { out: VITEST_OK },
	"npm --prefix mobile run typecheck": { out: "> tsc --noEmit\n" },
	"npm --prefix mobile test": { out: JEST_OK },
	"npm --prefix mobile run config:check": {
		out: "config production: ok (app.gandalf.owner, app.gandalf.owner, 1.2.0 build 1/1)\n",
	},
};

interface Harness {
	deps: CiDeps;
	files: Map<string, string>;
	printed: () => string;
	ran: string[];
}

function harness(
	script: Script,
	options: {
		env?: Record<string, string | undefined>;
		status?: string | string[];
		gitleaks?: boolean;
		workflow?: string;
		head?: string[];
	} = {},
): Harness {
	const heads = [...(options.head ?? [COMMIT])];
	const files = new Map<string, string>();
	const out: string[] = [];
	const ran: string[] = [];
	const statuses = Array.isArray(options.status)
		? [...options.status]
		: [options.status ?? ""];
	let clock = Date.UTC(2026, 10, 15, 12, 0, 0);
	const exec = async (
		argv: readonly string[],
		opts: ExecOptions,
	): Promise<ExecResult> => {
		const line = argv.join(" ");
		if (line === "git rev-parse HEAD") {
			const head = heads.length > 1 ? heads.shift() : heads[0];
			return ok(`${head}\n`);
		}
		if (line === "git --no-optional-locks status --porcelain") {
			const status = statuses.length > 1 ? statuses.shift() : statuses[0];
			return ok(status ?? "");
		}
		if (line === "pnpm --version") return ok("10.33.4\n");
		if (line === "gitleaks version") return ok("8.30.1\n");
		ran.push(line);
		clock += 2500;
		const entry = script[line];
		if (entry === undefined) throw new Error(`unexpected command ${line}`);
		const text = entry.out ?? "";
		opts.onOutput?.("stdout", text);
		return {
			code: entry.code === undefined ? 0 : entry.code,
			output: text,
			timedOut: entry.timedOut ?? false,
			...(entry.spawnError === undefined
				? {}
				: { spawnError: entry.spawnError }),
		};
	};
	const deps: CiDeps = {
		root: "/repo",
		env: options.env ?? { PATH: "/usr/bin" },
		workflowText: options.workflow ?? WORKFLOW,
		packageManager: "pnpm@10.33.4",
		nodeVersion: "v26.8.2",
		now: () => clock,
		exec,
		hasExecutable: (name) => name !== "gitleaks" || options.gitleaks !== false,
		mkdir: () => undefined,
		writeFile: (path, text) => {
			files.set(path, text);
		},
		rename: (from, to) => {
			const text = files.get(from);
			if (text === undefined) throw new Error(`rename: no ${from}`);
			files.delete(from);
			files.set(to, text);
		},
		appendFile: (path, text) => {
			files.set(path, (files.get(path) ?? "") + text);
		},
		stdout: (text) => {
			out.push(text);
		},
		stderr: (text) => {
			out.push(text);
		},
	};
	return { deps, files, printed: () => out.join(""), ran };
}

function ok(output: string): ExecResult {
	return { code: 0, output, timedOut: false };
}

function record(h: Harness, dirty = false): Record<string, unknown> {
	const name = dirty ? `${COMMIT}-dirty.json` : `${COMMIT}.json`;
	const text = h.files.get(join("/repo", "var", "ci", name));
	if (text === undefined) throw new Error(`no record ${name}`);
	return JSON.parse(text) as Record<string, unknown>;
}

interface JobRecord {
	id: string;
	verdict: Verdict;
	reason?: string;
	commands: {
		command: string;
		verdict: Verdict;
		reason?: string;
		exitCode: number | null;
		durationMs: number;
		counts: Record<string, unknown>;
	}[];
}

function jobsOf(h: Harness, dirty = false): Record<string, JobRecord> {
	const jobs = record(h, dirty).jobs as JobRecord[];
	return Object.fromEntries(jobs.map((j) => [j.id, j]));
}

const JSONL = join("/repo", "docs", "status", "gate_runs.jsonl");

describe("ciLocal with an injected runner", () => {
	test("all pass: exit 0, every command run in workflow order, record written", async () => {
		const h = harness(ALL_PASS);
		expect(await ciLocal([], h.deps)).toBe(0);
		expect(h.ran).toEqual([
			"pnpm check",
			"pnpm sim:all",
			"gitleaks detect --no-banner --redact",
			"pnpm audit --prod",
			"pnpm audit --audit-level high",
			"npm --prefix mobile run typecheck",
			"npm --prefix mobile test",
			"npm --prefix mobile run config:check",
			"pnpm test:pg",
		]);
		const jobs = jobsOf(h);
		expect(Object.values(jobs).map((j) => j.verdict)).toEqual([
			"passed",
			"passed",
			"passed",
			"passed",
			"passed",
		]);
		expect(jobs.mobile?.commands[1]?.counts).toEqual({
			testFiles: { passed: 5, total: 5 },
			tests: { passed: 123, total: 123 },
		});
		expect(jobs.gate?.commands[0]?.counts).toEqual({
			testFiles: { passed: 120, total: 120 },
			tests: { passed: 1500, skipped: 2, total: 1502 },
		});
		expect(jobs.gate?.commands[1]?.counts).toEqual({
			fixtures: { passed: 40, failed: 0 },
		});
		expect(jobs.secrets?.commands[0]?.counts).toEqual({
			commitsScanned: 198,
			leaks: 0,
		});
		expect(jobs.gate?.commands[0]?.durationMs).toBe(2500);
		expect(h.files.has(JSONL)).toBe(false);
	});

	test("the record's shape", async () => {
		const h = harness(ALL_PASS, { env: { PATH: "/usr/bin" } });
		await ciLocal(["--job", "gate"], h.deps);
		const r = record(h);
		expect(Object.keys(r).sort()).toEqual(
			[
				"args",
				"changedDuringRun",
				"changedPaths",
				"commit",
				"complete",
				"dirty",
				"durationMs",
				"env",
				"exitCode",
				"finishedAt",
				"jobs",
				"log",
				"note",
				"schema",
				"startedAt",
				"tool",
				"verdict",
				"versions",
				"workflow",
			].sort(),
		);
		expect(r).toMatchObject({
			schema: 1,
			tool: "ci:local",
			commit: COMMIT,
			dirty: false,
			changedDuringRun: false,
			complete: false,
			verdict: "incomplete",
			changedPaths: [],
			args: ["--job", "gate"],
			exitCode: 0,
			log: `var/ci/${COMMIT}.log`,
			startedAt: "2026-11-15T12:00:00.000Z",
			versions: {
				node: "v26.8.2",
				pnpm: "10.33.4",
				packageManager: "pnpm@10.33.4",
				gitleaks: "8.30.1",
			},
			env: { set: [], missing: ["PG_TEST_ADMIN_URL"] },
		});
		expect(String(r.note)).toMatch(/not a hosted CI run/);
		expect((r.workflow as { sha256: string }).sha256).toMatch(/^[0-9a-f]{64}$/);
		const command = jobsOf(h).gate?.commands[0];
		expect(Object.keys(command ?? {}).sort()).toEqual(
			[
				"command",
				"counts",
				"durationMs",
				"exitCode",
				"startedAt",
				"verdict",
				"workflowEnvNames",
			].sort(),
		);
		expect(h.files.get(join("/repo", "var", "ci", `${COMMIT}.log`))).toContain(
			"Test Files  120 passed (120)",
		);
	});

	test("a failed command fails its job, the rest of that job is skipped, other jobs still run: exit 1", async () => {
		const h = harness({
			...ALL_PASS,
			"pnpm check": { code: 1, out: "boom\n" },
		});
		expect(await ciLocal([], h.deps)).toBe(1);
		expect(h.ran).not.toContain("pnpm sim:all");
		expect(h.ran).toContain("pnpm test:pg");
		const gate = jobsOf(h).gate;
		expect(gate?.verdict).toBe("failed");
		expect(gate?.commands.map((c) => c.verdict)).toEqual(["failed", "skipped"]);
		expect(gate?.commands[1]?.reason).toMatch(/earlier command/);
		expect(gate?.commands[1]?.exitCode).toBeNull();
	});

	test("gitleaks not installed: secrets BLOCKED without running it, exit 3", async () => {
		const h = harness(ALL_PASS, { gitleaks: false });
		expect(await ciLocal([], h.deps)).toBe(3);
		expect(h.ran).not.toContain("gitleaks detect --no-banner --redact");
		const secrets = jobsOf(h).secrets;
		expect(secrets?.verdict).toBe("blocked");
		expect(secrets?.commands[0]?.reason).toMatch(/gitleaks is not installed/);
		expect(record(h).versions).toMatchObject({ gitleaks: null });
	});

	test("test:pg exit 3 (no PostgreSQL) is passed through as BLOCKED, exit 3", async () => {
		const h = harness({
			...ALL_PASS,
			"pnpm test:pg": {
				code: 3,
				out: "test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.\n",
			},
		});
		expect(await ciLocal([], h.deps)).toBe(3);
		const pg = jobsOf(h).postgres;
		expect(pg?.verdict).toBe("blocked");
		expect(pg?.commands[0]?.exitCode).toBe(3);
		expect(pg?.commands[0]?.reason).toMatch(/PG_TEST_ADMIN_URL is not set/);
	});

	test("exit 3 from any other command is a failure, not a block", async () => {
		const h = harness({ ...ALL_PASS, "pnpm sim:all": { code: 3 } });
		expect(await ciLocal([], h.deps)).toBe(1);
		expect(jobsOf(h).gate?.verdict).toBe("failed");
	});

	test("no network for the audit: BLOCKED, exit 3", async () => {
		const h = harness({
			...ALL_PASS,
			"pnpm audit --prod": {
				code: 1,
				out: "ERR_PNPM_AUDIT_BAD_RESPONSE request to https://registry.npmjs.org failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org\n",
			},
		});
		expect(await ciLocal([], h.deps)).toBe(3);
		const audit = jobsOf(h).audit;
		expect(audit?.verdict).toBe("blocked");
		expect(audit?.commands[0]?.reason).toMatch(/ENOTFOUND/);
		expect(audit?.commands[1]?.verdict).toBe("skipped");
	});

	test("an audit that finds advisories fails, with counts", async () => {
		const h = harness({
			...ALL_PASS,
			"pnpm audit --prod": {
				code: 1,
				out: "3 vulnerabilities found\nSeverity: 1 low | 2 high\n",
			},
		});
		expect(await ciLocal([], h.deps)).toBe(1);
		const command = jobsOf(h).audit?.commands[0];
		expect(command?.verdict).toBe("failed");
		expect(command?.counts).toEqual({ vulnerabilities: 3 });
	});

	test("failed and blocked together: exit 1", async () => {
		const h = harness(
			{
				...ALL_PASS,
				"pnpm sim:all": { code: 1, out: "fixtures: 39 passed, 1 failed\n" },
			},
			{ gitleaks: false },
		);
		expect(await ciLocal([], h.deps)).toBe(1);
		expect(jobsOf(h).gate?.commands[1]?.counts).toEqual({
			fixtures: { passed: 39, failed: 1 },
		});
	});

	test("a command that cannot be started is BLOCKED; a timed-out command FAILED", async () => {
		const missing = harness({
			...ALL_PASS,
			"pnpm check": { code: null, spawnError: "ENOENT" },
		});
		expect(await ciLocal(["--job", "gate"], missing.deps)).toBe(3);
		expect(jobsOf(missing).gate?.commands[0]?.reason).toMatch(/ENOENT/);
		const slow = harness({
			...ALL_PASS,
			"pnpm check": { code: null, timedOut: true },
		});
		expect(await ciLocal(["--job", "gate"], slow.deps)).toBe(1);
		expect(jobsOf(slow).gate?.commands[0]?.reason).toMatch(/timeout-minutes/);
	});

	test("--no-pg and --no-audit skip with a recorded reason; exit 0 when the rest pass", async () => {
		const h = harness(ALL_PASS);
		expect(await ciLocal(["--no-pg", "--no-audit"], h.deps)).toBe(0);
		expect(h.ran).not.toContain("pnpm test:pg");
		expect(h.ran).not.toContain("pnpm audit --prod");
		const jobs = jobsOf(h);
		expect(jobs.postgres?.verdict).toBe("skipped");
		expect(jobs.postgres?.reason).toMatch(/--no-pg/);
		expect(jobs.audit?.verdict).toBe("skipped");
		expect(jobs.audit?.reason).toMatch(/--no-audit/);
		expect(jobs.audit?.commands.map((c) => c.verdict)).toEqual([
			"skipped",
			"skipped",
		]);
	});

	test("--job runs one job; the others are skipped as not selected", async () => {
		const h = harness(ALL_PASS);
		expect(await ciLocal(["--job", "secrets"], h.deps)).toBe(0);
		expect(h.ran).toEqual(["gitleaks detect --no-banner --redact"]);
		const jobs = jobsOf(h);
		expect(jobs.gate?.verdict).toBe("skipped");
		expect(jobs.gate?.reason).toMatch(/--job secrets/);
	});

	test("usage errors exit 2 and run nothing", async () => {
		for (const args of [
			["--job", "nope"],
			["--bogus"],
			["--job", "audit", "--no-audit"],
		]) {
			const h = harness(ALL_PASS);
			expect(await ciLocal(args, h.deps), args.join(" ")).toBe(2);
			expect(h.ran).toEqual([]);
			expect(h.files.size).toBe(0);
		}
	});
});

describe("the dirty tree and --record", () => {
	test("a dirty run is recorded as dirty with its changed paths, under a -dirty name", async () => {
		const h = harness(ALL_PASS, { status: " M src/a.ts\n?? src/new/\n" });
		await ciLocal(["--job", "secrets"], h.deps);
		const r = record(h, true);
		expect(r.dirty).toBe(true);
		expect(r.changedPaths).toEqual(["src/a.ts", "src/new/"]);
		expect(h.files.has(join("/repo", "var", "ci", `${COMMIT}.json`))).toBe(
			false,
		);
		expect(h.printed()).toMatch(/dirty/);
	});

	test("--record on a clean tree appends exactly one compact line", async () => {
		const h = harness(ALL_PASS);
		expect(await ciLocal(["--record"], h.deps)).toBe(0);
		const text = h.files.get(JSONL) ?? "";
		const lines = text.split("\n").filter((l) => l !== "");
		expect(lines.length).toBe(1);
		expect(text.endsWith("\n")).toBe(true);
		const line = JSON.parse(lines[0] ?? "") as Record<string, unknown>;
		expect(line).toMatchObject({
			date: "2026-11-15T12:00:00.000Z",
			commit: COMMIT,
			source: "ci:local",
			exitCode: 0,
			jobs: {
				gate: {
					verdict: "passed",
					counts: {
						"pnpm check": {
							testFiles: { passed: 120, total: 120 },
						},
						"pnpm sim:all": { fixtures: { passed: 40, failed: 0 } },
					},
				},
				secrets: { verdict: "passed" },
				audit: { verdict: "passed" },
				postgres: { verdict: "passed" },
			},
		});
		expect(lines[0]).not.toMatch(/\n| {2}/);
		// A second run appends; nothing is rewritten.
		await ciLocal(["--record"], h.deps);
		expect((h.files.get(JSONL) ?? "").startsWith(text)).toBe(true);
		expect((h.files.get(JSONL) ?? "").split("\n").filter(Boolean).length).toBe(
			2,
		);
	});

	test("--record on a dirty tree refuses before running anything (exit 2)", async () => {
		const h = harness(ALL_PASS, { status: " M src/a.ts\n" });
		expect(await ciLocal(["--record"], h.deps)).toBe(2);
		expect(h.ran).toEqual([]);
		expect(h.files.has(JSONL)).toBe(false);
		expect(h.printed()).toMatch(/working tree is not clean/);
	});

	test("--record when the tree changed during the run: no line, exit 3", async () => {
		// The status is read once before the run (clean) and once after (changed).
		const h = harness(ALL_PASS, { status: ["", " M src/a.ts\n"] });
		expect(await ciLocal(["--record"], h.deps)).toBe(3);
		expect(h.files.has(JSONL)).toBe(false);
		expect(h.printed()).toMatch(/not recorded/);
	});

	test("without --record a clean run never touches the committed file", async () => {
		const h = harness(ALL_PASS);
		await ciLocal([], h.deps);
		expect(h.files.has(JSONL)).toBe(false);
	});
});

describe("environment values never leave the process", () => {
	const PASSWORD_PART = fake("hunter2", "-not-real");
	const URL_VALUE = fakeUrl(
		"postgres",
		fake("w1", ":", PASSWORD_PART),
		"db.internal.example:5432/x",
	);
	const KEY_VALUE = fake("sk-test", "-0000-not-a-real-key");

	test("names are logged, values are not, even when a child prints one", async () => {
		const leaky = `connecting to ${URL_VALUE}\nkey ${KEY_VALUE}\n${VITEST_OK}`;
		const h = harness(
			{ ...ALL_PASS, "pnpm test:pg": { out: leaky } },
			{
				env: {
					PATH: "/usr/bin",
					PG_TEST_ADMIN_URL: URL_VALUE,
					ANTHROPIC_API_KEY: KEY_VALUE,
				},
			},
		);
		expect(await ciLocal([], h.deps)).toBe(0);
		const everything = [h.printed(), ...h.files.values()].join("\n");
		for (const secret of [
			URL_VALUE,
			KEY_VALUE,
			PASSWORD_PART,
			"db.internal.example",
		]) {
			expect(everything).not.toContain(secret);
		}
		expect(record(h).env).toEqual({ set: ["PG_TEST_ADMIN_URL"], missing: [] });
		expect(h.printed()).toContain("PG_TEST_ADMIN_URL");
		expect(jobsOf(h).postgres?.commands[0]?.counts).toEqual({
			testFiles: { passed: 120, total: 120 },
			tests: { passed: 1500, skipped: 2, total: 1502 },
		});
	});

	test("the redactor replaces sensitive values across a streamed chunk boundary", () => {
		const redactor = makeRedactor({
			DATABASE_URL: URL_VALUE,
			HOME: "/Users/x",
		});
		const emitted: string[] = [];
		const stream = redactor.stream((text) => emitted.push(text));
		stream.write(`a ${URL_VALUE.slice(0, 20)}`);
		stream.write(`${URL_VALUE.slice(20)} b\nc`);
		stream.end();
		expect(emitted.join("")).toBe("a [redacted:DATABASE_URL] b\nc");
		expect(redactor.text("/Users/x")).toBe("/Users/x");
	});

	test("package.json script text that pnpm exports is not redacted; npm_config auth still is", () => {
		// Found on the first real run: pnpm sets npm_package_scripts_secrets to the
		// committed `secrets` script, which had blanked the command line in the record.
		const npmToken = fake("npm-token", "-not-real-0000");
		const redactor = makeRedactor({
			npm_package_scripts_secrets: "gitleaks detect --no-banner --redact",
			[fake("npm_config_//registry.example/:_auth", "Token")]: npmToken,
		});
		expect(redactor.text("gitleaks detect --no-banner --redact")).toBe(
			"gitleaks detect --no-banner --redact",
		);
		expect(redactor.text(`t ${npmToken}`)).not.toContain(npmToken);
	});

	test("the command line in a real-shaped run survives pnpm's exported script variables", async () => {
		const h = harness(ALL_PASS, {
			env: {
				PATH: "/usr/bin",
				npm_package_scripts_secrets: "gitleaks detect --no-banner --redact",
			},
		});
		await ciLocal(["--job", "secrets"], h.deps);
		expect(jobsOf(h).secrets?.commands[0]?.command).toBe(
			"gitleaks detect --no-banner --redact",
		);
	});
});

describe("count parsing from sample outputs", () => {
	test("vitest summary (passed, failed, skipped; with colour codes)", () => {
		expect(
			parseVitestCounts(
				"\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[31m2 failed\u001b[39m\u001b[22m\u001b[2m | \u001b[22m\u001b[1m\u001b[32m118 passed\u001b[39m\u001b[22m (120)\n      Tests  3 failed | 1490 passed | 4 skipped | 1 todo (1498)\n",
			),
		).toEqual({
			testFiles: { failed: 2, passed: 118, total: 120 },
			tests: { failed: 3, passed: 1490, skipped: 4, todo: 1, total: 1498 },
		});
		expect(parseVitestCounts("biome: 3 errors\n")).toEqual({});
	});

	test("the last vitest summary wins when output holds more than one", () => {
		expect(
			parseVitestCounts(
				" Test Files  1 passed (1)\n Test Files  7 passed (7)\n      Tests  9 passed (9)\n",
			),
		).toEqual({
			testFiles: { passed: 7, total: 7 },
			tests: { passed: 9, total: 9 },
		});
	});

	test("sim:all, gitleaks and audit", () => {
		expect(parseSimCounts("x\nfixtures: 38 passed, 2 failed\n")).toEqual({
			fixtures: { passed: 38, failed: 2 },
		});
		expect(parseSimCounts("nothing")).toEqual({});
		expect(parseGitleaksCounts(GITLEAKS_OK)).toEqual({
			commitsScanned: 198,
			leaks: 0,
		});
		expect(
			parseGitleaksCounts("INF 5 commits scanned.\nWRN leaks found: 2\n"),
		).toEqual({ commitsScanned: 5, leaks: 2 });
		expect(parseAuditCounts("No known vulnerabilities found\n")).toEqual({
			vulnerabilities: 0,
		});
		expect(parseAuditCounts("1 vulnerability found\n")).toEqual({
			vulnerabilities: 1,
		});
		expect(parseAuditCounts("")).toEqual({});
	});
});

describe("the real runner (a tiny node child, never the gate)", () => {
	test("streams and captures output, returns the exit code, from the given directory", async () => {
		const seen: string[] = [];
		const result = await realExec(
			[
				process.execPath,
				"-e",
				"process.stdout.write(process.cwd()); process.stderr.write('E'); process.exit(4)",
			],
			{
				cwd: ROOT,
				env: { PATH: process.env.PATH },
				onOutput: (_s, chunk) => seen.push(chunk),
			},
		);
		expect(result.code).toBe(4);
		expect(result.timedOut).toBe(false);
		expect(result.output).toContain(ROOT);
		expect(result.output).toContain("E");
		expect(seen.join("")).toContain(ROOT);
	});

	test("a missing executable reports its spawn error; a slow child is stopped at its timeout", async () => {
		const missing = await realExec(["definitely-not-a-command-xyz"], {
			cwd: ROOT,
			env: { PATH: "/nonexistent" },
		});
		expect(missing.code).toBeNull();
		expect(missing.spawnError).toBe("ENOENT");
		const slow = await realExec(
			[process.execPath, "-e", "setTimeout(() => {}, 10000)"],
			{
				cwd: ROOT,
				env: {},
				timeoutMs: 200,
			},
		);
		expect(slow.timedOut).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// Review fix round 1 (F1-F11, I1-I2). Each test reproduces the reviewer's finding.
// ---------------------------------------------------------------------------

const INSTALL_LAST = `echo "$RUNNER_TEMP/gitleaks" >> "$GITHUB_PATH"`;
const SCAN_STEP = `${INSTALL_LAST}\n      - name: Scan (same command as pnpm secrets; uses .gitleaks.toml)\n        run: gitleaks`;

function mutate(from: string, to: string): string {
	const result = WORKFLOW.replace(from, to);
	if (result === WORKFLOW) throw new Error(`mutation not applied: ${from}`);
	return result;
}

describe("F1: the tool-install skip rule accounts for every line of its step", () => {
	test("a gate command appended to the install step is refused, not silently skipped", () => {
		const extra = mutate(
			INSTALL_LAST,
			`${INSTALL_LAST}\n          gitleaks detect --no-banner --redact --log-opts=--all`,
		);
		expect(() => derivePlan(extra)).toThrow(
			/hosted-tool-install.*gitleaks detect --no-banner --redact --log-opts=--all/,
		);
	});

	test("the scan merged into the install step is refused", () => {
		const merged = mutate(
			SCAN_STEP,
			`${INSTALL_LAST}\n          "$RUNNER_TEMP/gitleaks/gitleaks"`,
		);
		expect(() => derivePlan(merged)).toThrow(/hosted-tool-install/);
	});

	test("command substitution inside an install-only form is not accepted", () => {
		expect(() =>
			classifyStep({
				run: 'mkdir -p "$RUNNER_TEMP/$(rm -rf x)"\necho "$RUNNER_TEMP/x" >> "$GITHUB_PATH"\n',
			}),
		).toThrow(/hosted-tool-install/);
	});
});

describe("F2: a job with nothing the stand-in can run is refused, never green", () => {
	test("a job of only hosted-runner setup stops the derivation", () => {
		const yaml =
			"jobs:\n  j:\n    steps:\n      - uses: actions/checkout@x\n      - run: pnpm install --frozen-lockfile\n";
		expect(() => derivePlan(yaml)).toThrow(/job j has no command/);
	});

	test("ciLocal exits 1 (not 0) on such a workflow, and runs nothing", async () => {
		const extra = `${WORKFLOW}\n  setup-only:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@x\n`;
		const h = harness(ALL_PASS, { workflow: extra });
		expect(await ciLocal([], h.deps)).toBe(1);
		expect(h.ran).toEqual([]);
	});
});

describe("F3: keys outside the real workflow's own are refused", () => {
	const cases: [string, string, string][] = [
		[
			"step working-directory",
			"      - run: pnpm check\n",
			"      - run: pnpm check\n        working-directory: packages/x\n",
		],
		[
			"step continue-on-error",
			"      - run: pnpm sim:all\n",
			"      - run: pnpm sim:all\n        continue-on-error: true\n",
		],
		[
			"step if",
			"      - run: pnpm sim:all\n",
			"      - run: pnpm sim:all\n        if: github.event_name == 'push'\n",
		],
		[
			"job env",
			"    timeout-minutes: 90\n",
			"    timeout-minutes: 90\n    env:\n      SIM_STRICT: '1'\n",
		],
		[
			"job strategy",
			"    timeout-minutes: 90\n",
			"    timeout-minutes: 90\n    strategy:\n      matrix:\n        node: [22, 24]\n",
		],
		[
			"job continue-on-error",
			"    timeout-minutes: 90\n",
			"    timeout-minutes: 90\n    continue-on-error: true\n",
		],
		[
			"job if",
			"    timeout-minutes: 90\n",
			"    timeout-minutes: 90\n    if: false\n",
		],
		["top-level env", "permissions:\n", "env:\n  X: '1'\npermissions:\n"],
		[
			"defaults working-directory",
			"    shell: bash\n",
			"    shell: bash\n    working-directory: x\n",
		],
		[
			"with on a run step",
			"      - run: pnpm sim:all\n",
			"      - run: pnpm sim:all\n        with:\n          a: b\n",
		],
		[
			"an env name no profile declares",
			"      - run: pnpm sim:all\n",
			"      - run: pnpm sim:all\n        env:\n          SIM_STRICT: '1'\n",
		],
	];
	test.each(cases)("%s is refused", (_label, from, to) => {
		expect(() => derivePlan(mutate(from, to))).toThrow(
			/not allowed|declares no|defaults/,
		);
	});

	test("an environment assignment before a command is refused", () => {
		expect(() =>
			derivePlan(
				mutate(
					"      - run: pnpm sim:all\n",
					"      - run: SIM_STRICT=1 pnpm sim:all\n",
				),
			),
		).toThrow(/job gate step 5: .*plain command/);
	});

	test("the real workflow passes the allowlist (keys and defaults)", () => {
		expect(() => derivePlan(WORKFLOW)).not.toThrow();
	});
});

describe("F4: --record and partial runs", () => {
	test("--record with --job is refused before anything runs (exit 2)", async () => {
		const h = harness(ALL_PASS);
		expect(await ciLocal(["--job", "secrets", "--record"], h.deps)).toBe(2);
		expect(h.ran).toEqual([]);
		expect(h.files.size).toBe(0);
	});

	test("a full run's line carries its args, complete: true and verdict passed", async () => {
		const h = harness(ALL_PASS);
		expect(await ciLocal(["--record"], h.deps)).toBe(0);
		const line = JSON.parse(h.files.get(JSONL) ?? "") as Record<
			string,
			unknown
		>;
		expect(line).toMatchObject({
			args: ["--record"],
			complete: true,
			verdict: "passed",
		});
	});

	test("a --no-pg line is recorded but incomplete, never passed", async () => {
		const h = harness(ALL_PASS);
		expect(await ciLocal(["--no-pg", "--record"], h.deps)).toBe(0);
		const line = JSON.parse(h.files.get(JSONL) ?? "") as Record<
			string,
			unknown
		>;
		expect(line).toMatchObject({
			args: ["--no-pg", "--record"],
			complete: false,
			verdict: "incomplete",
		});
	});

	test.each<[Verdict[], string]>([
		[["passed", "passed", "passed", "passed"], "passed"],
		[["passed", "skipped", "passed", "passed"], "incomplete"],
		[["passed", "blocked", "skipped", "passed"], "blocked"],
		[["failed", "blocked", "passed", "passed"], "failed"],
		[["skipped", "skipped", "skipped", "skipped"], "incomplete"],
	])("run verdict of %j is %s", (jobs, verdict) => {
		expect(runVerdict(jobs)).toBe(verdict);
	});
});

describe("F5: a network warning does not mask a real audit result", () => {
	test("retry warning then advisories, exit 1: FAILED with the count, not blocked", async () => {
		const h = harness({
			...ALL_PASS,
			"pnpm audit --prod": {
				code: 1,
				out: " WARN  GET https://registry.npmjs.org/-/npm/v1/security/audits error (ECONNRESET). Will retry in 10 seconds. 2 retries left.\n12 vulnerabilities found\nSeverity: 12 critical\n",
			},
		});
		expect(await ciLocal(["--job", "audit"], h.deps)).toBe(1);
		const command = jobsOf(h).audit?.commands[0];
		expect(command?.verdict).toBe("failed");
		expect(command?.counts).toEqual({ vulnerabilities: 12 });
	});
});

describe("F6: a timeout ends the whole process group, and a grandchild cannot hang the run", () => {
	const alive = (pid: number): boolean => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	const gone = async (pid: number): Promise<boolean> => {
		for (let i = 0; i < 40; i++) {
			if (!alive(pid)) return true;
			await new Promise((r) => setTimeout(r, 50));
		}
		return false;
	};
	const grandchildPid = (output: string): number =>
		Number(/GC=(\d+)/.exec(output)?.[1]);

	test("timed out: resolves promptly and the grandchild holding the pipes is killed", async () => {
		const started = Date.now();
		const result = await realExec(
			[
				process.execPath,
				"-e",
				"const c=require('child_process').spawn('sleep',['30'],{stdio:'inherit'}); console.log('GC='+c.pid); setInterval(()=>{},1000)",
			],
			{ cwd: ROOT, env: { PATH: process.env.PATH }, timeoutMs: 500 },
		);
		expect(Date.now() - started).toBeLessThan(5000);
		expect(result.timedOut).toBe(true);
		const pid = grandchildPid(result.output);
		expect(pid).toBeGreaterThan(0);
		expect(await gone(pid)).toBe(true);
	});

	test("the leader exits while a grandchild still holds the pipes: resolves after a short drain", async () => {
		const started = Date.now();
		const result = await realExec(
			[
				process.execPath,
				"-e",
				"const c=require('child_process').spawn('sleep',['30'],{stdio:'inherit'}); console.log('GC='+c.pid); c.unref()",
			],
			{ cwd: ROOT, env: { PATH: process.env.PATH } },
		);
		expect(Date.now() - started).toBeLessThan(5000);
		expect(result.code).toBe(0);
		expect(result.timedOut).toBe(false);
		expect(await gone(grandchildPid(result.output))).toBe(true);
	});
});

describe("F7: the redactor", () => {
	test("a credential in a URL under a name that does not look sensitive", () => {
		const password = fake("long", "password1");
		const conn = fakeUrl("postgres", fake("u:", password), "h/db");
		const r = makeRedactor({ DB_CONN: conn });
		expect(r.text(`x ${conn} y`)).toBe("x [redacted:DB_CONN] y");
		expect(r.text(`pw ${password}`)).toBe("pw [redacted:DB_CONN]");
	});

	test("a short (4 to 7 character) value under a PASSWORD, SECRET, TOKEN or KEY name", () => {
		const values = [fake("hunt", "er2"), fake("ab", "cd"), fake("k3", "y9")];
		const r = makeRedactor({
			PGPASSWORD: values[0],
			MY_SECRET: values[1],
			API_KEY: values[2],
		});
		expect(r.text(values.join(" "))).toBe(
			"[redacted:PGPASSWORD] [redacted:MY_SECRET] [redacted:API_KEY]",
		);
	});

	test("a token in the username part of a URL, printed alone", () => {
		const user = fake("ghp_", "abcdefghijklmnop");
		const r = makeRedactor({ MY_URL: fakeUrl("https", user, "github.com/x") });
		expect(r.text(`user ${user}`)).toBe("user [redacted:MY_URL]");
	});

	test("a short plain username is not treated as a credential (no rewrite of every 'postgres')", () => {
		const adminUrl = fakeUrl("postgres", "postgres", "127.0.0.1:5432/postgres");
		const r = makeRedactor({ PG_TEST_ADMIN_URL: adminUrl });
		expect(r.text("tests/postgres ok")).toBe("tests/postgres ok");
		expect(r.text(adminUrl)).toBe("[redacted:PG_TEST_ADMIN_URL]");
	});

	test("a multi-line value split across two buffered writes", () => {
		const r = makeRedactor({
			SSH_KEY: fake("-----BEGIN-----\n", "AAAAsecretline", "\n-----END-----"),
		});
		const emitted: string[] = [];
		const stream = r.stream((t) => emitted.push(t));
		stream.write("x -----BEGIN-----\n");
		stream.write("AAAAsecretline\n-----END----- y\n");
		stream.end();
		expect(emitted.join("")).toBe("x [redacted:SSH_KEY] y\n");
	});

	test("the stream still emits promptly: only a value-length tail is held back", () => {
		const r = makeRedactor({ API_TOKEN: fake("tok", "-12345678") });
		const emitted: string[] = [];
		const stream = r.stream((t) => emitted.push(t));
		stream.write("a long line of ordinary output with no newline yet");
		expect(emitted.join("").length).toBeGreaterThan(30);
		stream.end();
		expect(emitted.join("")).toBe(
			"a long line of ordinary output with no newline yet",
		);
	});

	test("empty, very short or blank values never turn the redactor into replace-everything", () => {
		const r = makeRedactor({
			SECRET_X: fake(),
			TOKEN_Y: fake("a", "b"),
			PASSWORD: fake("  ", "  "),
			KEY: fake("a"),
			HOST_URL: fake("http://", "h"),
		});
		expect(r.text("hello world, a b ab")).toBe("hello world, a b ab");
	});
});

describe("F8: exit 3 from test:pg without its BLOCKED marker is a failure", () => {
	test("FAILED, exit 1", async () => {
		const h = harness({
			...ALL_PASS,
			"pnpm test:pg": { code: 3, out: " Test Files  2 failed (9)\n" },
		});
		expect(await ciLocal(["--job", "postgres"], h.deps)).toBe(1);
		expect(jobsOf(h).postgres?.commands[0]?.verdict).toBe("failed");
	});
});

describe("F9: the tree is always read again after the run", () => {
	test("without --record, a change during the run is recorded and the record is named dirty", async () => {
		const h = harness(ALL_PASS, { status: ["", " M src/a.ts\n"] });
		expect(await ciLocal(["--job", "secrets"], h.deps)).toBe(0);
		const r = record(h, true);
		expect(r).toMatchObject({ dirty: true, changedDuringRun: true });
		expect(h.files.has(join("/repo", "var", "ci", `${COMMIT}.json`))).toBe(
			false,
		);
		expect(h.files.has(join("/repo", "var", "ci", `${COMMIT}.log`))).toBe(
			false,
		);
		expect(r.log).toBe(`var/ci/${COMMIT}-dirty.log`);
		expect(h.files.has(join("/repo", "var", "ci", `${COMMIT}-dirty.log`))).toBe(
			true,
		);
	});

	test("a new commit during the run counts as a change", async () => {
		const other = "f".repeat(40);
		const h = harness(ALL_PASS, { head: [COMMIT, other] });
		await ciLocal(["--job", "secrets"], h.deps);
		expect(record(h, true)).toMatchObject({ changedDuringRun: true });
	});

	test("a clean record was clean before and after", async () => {
		const h = harness(ALL_PASS);
		await ciLocal(["--job", "secrets"], h.deps);
		expect(record(h)).toMatchObject({ dirty: false, changedDuringRun: false });
	});
});

describe("F10: timeouts and spawn errors", () => {
	test("timedOut is checked before a spawn error", async () => {
		const h = harness({
			...ALL_PASS,
			"pnpm check": { code: null, timedOut: true, spawnError: "ENOENT" },
		});
		expect(await ciLocal(["--job", "gate"], h.deps)).toBe(1);
		expect(jobsOf(h).gate?.commands[0]?.reason).toMatch(/timeout-minutes/);
	});

	test("only ENOENT is blocked; any other spawn error fails", async () => {
		const h = harness({
			...ALL_PASS,
			"pnpm check": { code: null, spawnError: "EACCES" },
		});
		expect(await ciLocal(["--job", "gate"], h.deps)).toBe(1);
		expect(jobsOf(h).gate?.commands[0]).toMatchObject({
			verdict: "failed",
			reason: expect.stringMatching(/EACCES/),
		});
	});

	test("exit code null without a timeout (ended by a signal) fails", async () => {
		const h = harness({ ...ALL_PASS, "pnpm check": { code: null } });
		expect(await ciLocal(["--job", "gate"], h.deps)).toBe(1);
		expect(jobsOf(h).gate?.commands[0]?.reason).toMatch(/signal/);
	});
});

describe("F11: the entry-point check", () => {
	test("a path with #, ? or a symlink still counts as the entry point", () => {
		const dir = mkdtempSync(join(tmpdir(), "ci local #?x "));
		try {
			const real = join(dir, "real #?.ts");
			writeFileSync(real, "");
			const link = join(dir, "link.ts");
			symlinkSync(real, link);
			const url = pathToFileURL(real).href;
			expect(isEntryPoint(real, url)).toBe(true);
			expect(isEntryPoint(link, url)).toBe(true);
			expect(isEntryPoint(join(dir, "missing.ts"), url)).toBe(false);
			expect(isEntryPoint(undefined, url)).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("I2: redaction happens before JSON serialisation", () => {
	test("a value with a quote and a backslash is redacted, not left in its escaped form", () => {
		const value = fake('ab"cd', "\\", "efgh123");
		const r = makeRedactor({ X_TOKEN: value });
		const text = serialise(r, { reason: `printed ${value} here` });
		expect(text).not.toContain("efgh123");
		expect(JSON.parse(text)).toEqual({
			reason: "printed [redacted:X_TOKEN] here",
		});
	});
});

// ---------------------------------------------------------------------------
// Review fix round 2 (N1-N6).
// ---------------------------------------------------------------------------

const pidAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const pidGone = async (pid: number): Promise<boolean> => {
	for (let i = 0; i < 60; i++) {
		if (!pidAlive(pid)) return true;
		await new Promise((r) => setTimeout(r, 50));
	}
	return false;
};
const GC_PID = (output: string): number => Number(/GC=(\d+)/.exec(output)?.[1]);

describe("N1: a run line with no command profile is refused", () => {
	test("npm ci added to the gate job: refused, naming job, step and line; nothing runs", async () => {
		const extra = mutate(
			"      - run: pnpm sim:all\n",
			"      - run: pnpm sim:all\n      - run: npm ci\n",
		);
		expect(() => derivePlan(extra)).toThrow(
			/job gate step 6: run line "npm ci" has no command profile/,
		);
		const h = harness(ALL_PASS, { workflow: extra });
		expect(await ciLocal([], h.deps)).toBe(1);
		expect(h.ran).toEqual([]);
	});
});

describe("N2: a URL with any username is redacted whole", () => {
	test("an oddly named variable with a 9-character username token and no password", () => {
		const user = fake("abc123", "def");
		const remote = fakeUrl("https", user, "example.test/x.git");
		const r = makeRedactor({ GIT_REMOTE: remote });
		expect(r.text(`remote ${remote} ok`)).toBe(
			"remote [redacted:GIT_REMOTE] ok",
		);
		// The 12-character minimum still applies to a username printed on its own.
		expect(r.text(`user ${user}`)).toBe(`user ${user}`);
	});
});

describe("N3 and N4: the parent's signal and exit guards", () => {
	function fakeProcess() {
		const target = new EventEmitter();
		const ended: string[] = [];
		const exits: number[] = [];
		const pending: (() => void)[] = [];
		installParentGuards(target, {
			end: (signal) => ended.push(signal),
			exit: (code) => exits.push(code),
			later: (_ms, fn) => pending.push(fn),
		});
		return { target, ended, exits, pending };
	}

	test.each([
		["SIGINT", 130],
		["SIGTERM", 143],
		["SIGHUP", 129],
	] as const)(
		"%s: groups get SIGTERM, then SIGKILL after a short wait, then exit %i",
		(signal, code) => {
			const p = fakeProcess();
			p.target.emit(signal);
			expect(p.ended).toEqual(["SIGTERM"]);
			expect(p.exits).toEqual([]);
			for (const fn of p.pending) fn();
			expect(p.ended).toEqual(["SIGTERM", "SIGKILL"]);
			expect(p.exits).toEqual([code]);
		},
	);

	test("process exit (uncaught exception, EPIPE, any death) SIGKILLs the active groups", () => {
		const p = fakeProcess();
		p.target.emit("exit", 1);
		expect(p.ended).toEqual(["SIGKILL"]);
	});

	test("a real parent that dies of an uncaught exception takes its grandchild with it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "ci-local-guard-"));
		try {
			const script = join(dir, "parent.mts");
			const moduleUrl = pathToFileURL(
				join(ROOT, "src", "cli", "ci_local.ts"),
			).href;
			const leader =
				"const c=require('child_process').spawn('sleep',['30'],{stdio:'inherit'}); console.log('GC='+c.pid); setInterval(()=>{},1000)";
			writeFileSync(
				script,
				[
					`import { guardThisProcess, realExec } from ${JSON.stringify(moduleUrl)};`,
					"guardThisProcess();",
					`void realExec([process.execPath, "-e", ${JSON.stringify(leader)}], { cwd: ${JSON.stringify(dir)}, env: { PATH: process.env.PATH }, onOutput: (_s, c) => process.stdout.write(c) });`,
					'setTimeout(() => { throw new Error("boom"); }, 1500);',
				].join("\n"),
			);
			const result = spawnSync(
				join(ROOT, "node_modules", ".bin", "tsx"),
				[script],
				{
					encoding: "utf8",
					timeout: 20_000,
				},
			);
			expect(result.error).toBeUndefined();
			expect(result.stderr).toContain("boom");
			const pid = GC_PID(result.stdout);
			expect(pid).toBeGreaterThan(0);
			expect(await pidGone(pid)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("after a timeout, a grandchild that ignores SIGTERM is SIGKILLed", async () => {
		const grandchild =
			'process.on("SIGTERM",()=>{}); console.log("READY"); setInterval(()=>{},1000)';
		const leader = `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:'inherit'}); console.log('GC='+c.pid); setInterval(()=>{},1000)`;
		const started = Date.now();
		const result = await realExec([process.execPath, "-e", leader], {
			cwd: ROOT,
			env: { PATH: process.env.PATH },
			timeoutMs: 1500,
		});
		expect(Date.now() - started).toBeLessThan(6000);
		expect(result.timedOut).toBe(true);
		expect(result.output).toContain("READY");
		expect(await pidGone(GC_PID(result.output))).toBe(true);
	});
});

describe("N6: the log is written under a temporary name and renamed once at the end", () => {
	const at = (name: string) => join("/repo", "var", "ci", name);

	test("a run that turns dirty mid-run leaves an earlier clean run's log untouched", async () => {
		const h = harness(ALL_PASS, { status: ["", " M src/a.ts\n"] });
		h.files.set(at(`${COMMIT}.log`), "OLD CLEAN LOG\n");
		await ciLocal(["--job", "secrets"], h.deps);
		expect(h.files.get(at(`${COMMIT}.log`))).toBe("OLD CLEAN LOG\n");
		expect(h.files.get(at(`${COMMIT}-dirty.log`))).toContain("gitleaks detect");
		expect(record(h, true).log).toBe(`var/ci/${COMMIT}-dirty.log`);
		expect([...h.files.keys()].filter((k) => k.includes("running"))).toEqual(
			[],
		);
	});

	test("a clean run ends with only the final log name", async () => {
		const h = harness(ALL_PASS);
		await ciLocal(["--job", "secrets"], h.deps);
		expect(h.files.get(at(`${COMMIT}.log`))).toContain("gitleaks detect");
		expect([...h.files.keys()].filter((k) => k.includes("running"))).toEqual(
			[],
		);
	});
});
