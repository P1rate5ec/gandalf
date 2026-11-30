// Failing proof for scripts/nightly.ts (`pnpm nightly <gate|evals>`). The gate job runs
// the local CI under the machine lock WITHOUT --record (a recorded run appends to the
// tracked docs/status/gate_runs.jsonl and refuses a dirty tree, so the second night would
// fail with the checkout left dirty); its result line goes under the ignored var/ folder.
// The evals job runs the real-model evals under a hard spend cap. Both skip (exit 3) when
// the Mac is overloaded, and both wait a bounded time for the lock (lockf -t). Plain
// inputs only: these tests never spawn a process, never read the real environment or
// os.loadavg; the result-line test writes only inside a fresh temporary folder.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	appendGateResult,
	EVAL_USD_CEILING,
	NIGHTLY_GATE_RESULTS,
	NIGHTLY_LOCK,
	NIGHTLY_LOCK_WAIT_SECONDS,
	type NightlyInput,
	nightlyExit,
	parseArgs,
	planNightly,
} from "../../../scripts/nightly.js";

const FAKE_SECRETS = {
	ANTHROPIC_API_KEY: "sk-test-not-real",
	DATABASE_URL: "postgres://fake-user:fake-pass-not-real@db.invalid/x",
	OPENAI_API_KEY: "sk-other-fake-not-real",
} as const;

const QUIET = { load1: 4, cpus: 10, maxLoadPerCpu: 1.5 } as const;
// 25 / 10 = 2.5 per cpu, above 1.5.
const BUSY = { load1: 25, cpus: 10, maxLoadPerCpu: 1.5 } as const;

function input(
	job: "gate" | "evals",
	env: Readonly<Record<string, string | undefined>>,
	machine: { load1: number; cpus: number; maxLoadPerCpu: number } = QUIET,
): NightlyInput {
	return { job, env, ...machine };
}

/** lockf waits at most this long for the lock, then gives up (EX_TEMPFAIL, 75). */
function lockArgs(): string[] {
	return ["-k", "-t", String(NIGHTLY_LOCK_WAIT_SECONDS), NIGHTLY_LOCK];
}

function gateArgs(): string[] {
	return [...lockArgs(), "pnpm", "ci:local"];
}

function evalArgs(usd: string): string[] {
	return [
		...lockArgs(),
		"pnpm",
		"eval:callers",
		"--live",
		"--max-usd",
		usd,
		"--repeats",
		"5",
	];
}

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("constants", () => {
	test("NIGHTLY_LOCK is the shared machine gate lock", () => {
		expect(NIGHTLY_LOCK).toBe("/tmp/agent-team-gate.lock");
	});

	test("EVAL_USD_CEILING is 10", () => {
		expect(EVAL_USD_CEILING).toBe(10);
	});

	test("NIGHTLY_LOCK_WAIT_SECONDS is a positive whole number of at most six hours", () => {
		expect(Number.isInteger(NIGHTLY_LOCK_WAIT_SECONDS)).toBe(true);
		expect(NIGHTLY_LOCK_WAIT_SECONDS).toBeGreaterThan(0);
		expect(NIGHTLY_LOCK_WAIT_SECONDS).toBeLessThanOrEqual(6 * 3600);
	});

	test("NIGHTLY_GATE_RESULTS is var/nightly/gate_runs.jsonl, under the git-ignored var/", () => {
		expect(NIGHTLY_GATE_RESULTS).toBe("var/nightly/gate_runs.jsonl");
		const gitignore = readFileSync(
			fileURLToPath(new URL("../../../.gitignore", import.meta.url)),
			"utf8",
		);
		expect(gitignore.split("\n").map((line) => line.trim())).toContain("var/");
	});
});

describe("planNightly: gate", () => {
	test("quiet machine runs the local CI under lockf, without --record", () => {
		const plan = planNightly(input("gate", {}));
		expect(plan.run).toBe(true);
		if (!plan.run) throw new Error("expected a run plan");
		expect(plan.cmd).toBe("lockf");
		expect(plan.args).toEqual(gateArgs());
		expect(typeof plan.reason).toBe("string");
		expect(plan).not.toHaveProperty("exitCode");
	});

	test("the gate never records into the tracked tree", () => {
		const plan = planNightly(input("gate", {}));
		if (!plan.run) throw new Error("expected a run plan");
		expect(plan.args).not.toContain("--record");
		expect(JSON.stringify(plan)).not.toContain("docs/status");
	});

	test("both jobs wait a bounded time for the lock", () => {
		for (const job of ["gate", "evals"] as const) {
			const plan = planNightly(input(job, { NIGHTLY_EVAL_MAX_USD: "5" }));
			if (!plan.run) throw new Error("expected a run plan");
			const t = plan.args.indexOf("-t");
			expect(t, job).toBeGreaterThanOrEqual(0);
			expect(t, job).toBeLessThan(plan.args.indexOf(NIGHTLY_LOCK));
			expect(plan.args[t + 1], job).toBe(String(NIGHTLY_LOCK_WAIT_SECONDS));
		}
	});

	test("ignores NIGHTLY_EVAL_MAX_USD entirely (valid, invalid, absent)", () => {
		const without = planNightly(input("gate", {}));
		const valid = planNightly(input("gate", { NIGHTLY_EVAL_MAX_USD: "5" }));
		const invalid = planNightly(input("gate", { NIGHTLY_EVAL_MAX_USD: "abc" }));
		const overCap = planNightly(input("gate", { NIGHTLY_EVAL_MAX_USD: "11" }));
		expect(valid).toEqual(without);
		expect(invalid).toEqual(without);
		expect(overCap).toEqual(without);
	});

	test("ignores NIGHTLY_EVAL_MAX_USD when overloaded too", () => {
		const without = planNightly(input("gate", {}, BUSY));
		const withIt = planNightly(
			input("gate", { NIGHTLY_EVAL_MAX_USD: "5" }, BUSY),
		);
		expect(withIt).toEqual(without);
	});
});

describe("planNightly: load guard", () => {
	for (const job of ["gate", "evals"] as const) {
		const env = { NIGHTLY_EVAL_MAX_USD: "5" };

		test(`${job}: load per cpu above the limit is blocked with exit 3`, () => {
			const plan = planNightly(input(job, env, BUSY));
			expect(plan.run).toBe(false);
			if (plan.run) throw new Error("expected a blocked plan");
			expect(plan.exitCode).toBe(3);
			expect(plan.reason).toMatch(/load/i);
			expect(plan.reason).toContain("2.5");
			expect(plan).not.toHaveProperty("cmd");
			expect(plan).not.toHaveProperty("args");
		});

		test(`${job}: just above the limit is blocked`, () => {
			// 15.01 / 10 = 1.501 > 1.5
			const plan = planNightly(
				input(job, env, { load1: 15.01, cpus: 10, maxLoadPerCpu: 1.5 }),
			);
			expect(plan.run).toBe(false);
			if (plan.run) throw new Error("expected a blocked plan");
			expect(plan.exitCode).toBe(3);
		});

		test(`${job}: load per cpu exactly equal to the limit runs`, () => {
			// 15 / 10 = 1.5, not strictly greater
			const plan = planNightly(
				input(job, env, { load1: 15, cpus: 10, maxLoadPerCpu: 1.5 }),
			);
			expect(plan.run).toBe(true);
			if (!plan.run) throw new Error("expected a run plan");
			expect(plan.cmd).toBe("lockf");
			expect(plan.args).toEqual(job === "gate" ? gateArgs() : evalArgs("5"));
		});

		test(`${job}: cpus 0 fails closed`, () => {
			const plan = planNightly(
				input(job, env, { load1: 0, cpus: 0, maxLoadPerCpu: 1.5 }),
			);
			expect(plan.run).toBe(false);
			if (plan.run) throw new Error("expected a blocked plan");
			expect(plan.exitCode).toBe(3);
		});

		test(`${job}: a NaN load fails closed`, () => {
			const plan = planNightly(
				input(job, env, { load1: Number.NaN, cpus: 10, maxLoadPerCpu: 1.5 }),
			);
			expect(plan.run).toBe(false);
			if (plan.run) throw new Error("expected a blocked plan");
			expect(plan.exitCode).toBe(3);
		});

		test(`${job}: a negative load fails closed`, () => {
			const plan = planNightly(
				input(job, env, { load1: -1, cpus: 10, maxLoadPerCpu: 1.5 }),
			);
			expect(plan.run).toBe(false);
			if (plan.run) throw new Error("expected a blocked plan");
			expect(plan.exitCode).toBe(3);
		});
	}
});

describe("planNightly: evals", () => {
	test("budget 5 runs the live evals under lockf with --max-usd 5 --repeats 5", () => {
		const plan = planNightly(input("evals", { NIGHTLY_EVAL_MAX_USD: "5" }));
		expect(plan.run).toBe(true);
		if (!plan.run) throw new Error("expected a run plan");
		expect(plan.cmd).toBe("lockf");
		expect(plan.args).toEqual(evalArgs("5"));
		expect(plan).not.toHaveProperty("exitCode");
	});

	test("budget exactly at the ceiling (10) is accepted", () => {
		const plan = planNightly(input("evals", { NIGHTLY_EVAL_MAX_USD: "10" }));
		expect(plan.run).toBe(true);
		if (!plan.run) throw new Error("expected a run plan");
		expect(plan.args).toEqual(evalArgs("10"));
	});

	test("budget 0.50 is accepted and passed through unchanged", () => {
		const plan = planNightly(input("evals", { NIGHTLY_EVAL_MAX_USD: "0.50" }));
		expect(plan.run).toBe(true);
		if (!plan.run) throw new Error("expected a run plan");
		expect(plan.args).toEqual(evalArgs("0.50"));
	});

	test("reads the budget from input.env only, never the real environment", () => {
		vi.stubEnv("NIGHTLY_EVAL_MAX_USD", "5");
		const plan = planNightly(input("evals", {}));
		expect(plan.run).toBe(false);
		if (plan.run) throw new Error("expected a blocked plan");
		expect(plan.exitCode).toBe(3);
		expect(plan.reason).toContain("NIGHTLY_EVAL_MAX_USD");
	});

	const badBudgets: ReadonlyArray<{
		label: string;
		env: Readonly<Record<string, string | undefined>>;
	}> = [
		{ label: "missing", env: {} },
		{ label: "undefined value", env: { NIGHTLY_EVAL_MAX_USD: undefined } },
		{ label: "empty", env: { NIGHTLY_EVAL_MAX_USD: "" } },
		{ label: '"0"', env: { NIGHTLY_EVAL_MAX_USD: "0" } },
		{ label: '"-1"', env: { NIGHTLY_EVAL_MAX_USD: "-1" } },
		{ label: '"abc"', env: { NIGHTLY_EVAL_MAX_USD: "abc" } },
		{ label: '"5.5.5"', env: { NIGHTLY_EVAL_MAX_USD: "5.5.5" } },
		{ label: '"1e3"', env: { NIGHTLY_EVAL_MAX_USD: "1e3" } },
		{ label: '" 5"', env: { NIGHTLY_EVAL_MAX_USD: " 5" } },
		{
			label: '"10.01" (above ceiling)',
			env: { NIGHTLY_EVAL_MAX_USD: "10.01" },
		},
		{ label: '"11" (above ceiling)', env: { NIGHTLY_EVAL_MAX_USD: "11" } },
	];

	test.each(badBudgets)("budget $label fails closed with exit 3", ({ env }) => {
		const plan = planNightly(input("evals", env));
		expect(plan.run).toBe(false);
		if (plan.run) throw new Error("expected a blocked plan");
		expect(plan.exitCode).toBe(3);
		expect(plan.reason).toContain("NIGHTLY_EVAL_MAX_USD");
		expect(plan).not.toHaveProperty("cmd");
		expect(plan).not.toHaveProperty("args");
	});
});

describe("planNightly: no other env value leaks into a plan", () => {
	const cases: ReadonlyArray<{ label: string; value: NightlyInput }> = [
		{ label: "gate quiet", value: input("gate", { ...FAKE_SECRETS }) },
		{ label: "gate busy", value: input("gate", { ...FAKE_SECRETS }, BUSY) },
		{
			label: "gate cpus 0",
			value: input(
				"gate",
				{ ...FAKE_SECRETS },
				{ load1: 1, cpus: 0, maxLoadPerCpu: 1.5 },
			),
		},
		{
			label: "evals run",
			value: input("evals", { ...FAKE_SECRETS, NIGHTLY_EVAL_MAX_USD: "5" }),
		},
		{
			label: "evals busy",
			value: input(
				"evals",
				{ ...FAKE_SECRETS, NIGHTLY_EVAL_MAX_USD: "5" },
				BUSY,
			),
		},
		{
			label: "evals missing budget",
			value: input("evals", { ...FAKE_SECRETS }),
		},
		{
			label: "evals bad budget",
			value: input("evals", { ...FAKE_SECRETS, NIGHTLY_EVAL_MAX_USD: "abc" }),
		},
		{
			label: "evals over ceiling",
			value: input("evals", { ...FAKE_SECRETS, NIGHTLY_EVAL_MAX_USD: "11" }),
		},
	];

	test.each(cases)("$label", ({ value }) => {
		const serialized = JSON.stringify(planNightly(value));
		for (const secret of Object.values(FAKE_SECRETS)) {
			expect(serialized).not.toContain(secret);
		}
		expect(serialized).not.toContain("not-real");
	});
});

describe("appendGateResult", () => {
	const roots: string[] = [];
	afterEach(() => {
		for (const root of roots.splice(0))
			rmSync(root, { recursive: true, force: true });
	});

	test("two nights append two lines under var/ and touch nothing else", () => {
		const root = mkdtempSync(join(tmpdir(), "nightly-gate-"));
		roots.push(root);
		const first = {
			startedAt: "2026-11-29T02:00:00.000Z",
			finishedAt: "2026-11-29T02:20:00.000Z",
			exitCode: 0,
			reason: "load per cpu 0.40 within 1.5; running the local CI",
		};
		const second = {
			startedAt: "2026-11-30T02:00:00.000Z",
			finishedAt: "2026-11-30T02:21:00.000Z",
			exitCode: 1,
			reason: "load per cpu 0.50 within 1.5; running the local CI",
		};
		const written = appendGateResult(root, first);
		appendGateResult(root, second);
		expect(written).toBe(join(root, NIGHTLY_GATE_RESULTS));
		expect(readdirSync(root)).toEqual(["var"]);
		const lines = readFileSync(join(root, NIGHTLY_GATE_RESULTS), "utf8")
			.split("\n")
			.filter((line) => line !== "");
		expect(lines).toHaveLength(2);
		expect(JSON.parse(lines[0] ?? "")).toMatchObject(first);
		expect(JSON.parse(lines[1] ?? "")).toMatchObject(second);
	});
});

describe("nightlyExit", () => {
	test("a lock wait that timed out (lockf EX_TEMPFAIL, 75) exits non-zero with a clear line", () => {
		for (const job of ["gate", "evals"] as const) {
			const out = nightlyExit(job, 75);
			expect(out.exitCode, job).not.toBe(0);
			expect(out.line, job).toMatch(/timed out/i);
			expect(out.line, job).toContain(NIGHTLY_LOCK);
			expect(out.line, job).toContain(`${NIGHTLY_LOCK_WAIT_SECONDS}`);
			expect(out.line, job).toContain(job);
			expect(out.line.includes("\n"), job).toBe(false);
		}
	});

	test("a passing run exits 0 and a failing run keeps its code, neither says timed out", () => {
		const pass = nightlyExit("gate", 0);
		expect(pass.exitCode).toBe(0);
		expect(pass.line).not.toMatch(/timed out/i);
		const fail = nightlyExit("gate", 1);
		expect(fail.exitCode).toBe(1);
		expect(fail.line).not.toMatch(/timed out/i);
	});

	test("a run killed by a signal (no status) exits non-zero", () => {
		expect(nightlyExit("gate", null).exitCode).not.toBe(0);
	});
});

describe("parseArgs", () => {
	test('["gate"] defaults maxLoadPerCpu to 1.5', () => {
		expect(parseArgs(["gate"])).toEqual({ job: "gate", maxLoadPerCpu: 1.5 });
	});

	test('["evals"] defaults maxLoadPerCpu to 1.5', () => {
		expect(parseArgs(["evals"])).toEqual({ job: "evals", maxLoadPerCpu: 1.5 });
	});

	test('["evals", "--max-load-per-cpu", "2"] sets the limit', () => {
		expect(parseArgs(["evals", "--max-load-per-cpu", "2"])).toEqual({
			job: "evals",
			maxLoadPerCpu: 2,
		});
	});

	test("[] throws (no job)", () => {
		expect(() => parseArgs([])).toThrow();
	});

	test('["deploy"] throws (unknown job)', () => {
		expect(() => parseArgs(["deploy"])).toThrow();
	});

	test('["gate", "--max-load-per-cpu"] throws (missing value)', () => {
		expect(() => parseArgs(["gate", "--max-load-per-cpu"])).toThrow();
	});

	test('["gate", "--max-load-per-cpu", "0"] throws (not positive)', () => {
		expect(() => parseArgs(["gate", "--max-load-per-cpu", "0"])).toThrow();
	});

	test('["gate", "--bogus"] throws (unknown flag)', () => {
		expect(() => parseArgs(["gate", "--bogus"])).toThrow();
	});

	test('["gate", "evals"] throws (two jobs)', () => {
		expect(() => parseArgs(["gate", "evals"])).toThrow();
	});
});
