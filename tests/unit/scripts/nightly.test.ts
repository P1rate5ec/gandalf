// Failing proof for scripts/nightly.ts (`pnpm nightly <gate|evals>`). The module is
// absent on purpose: this file fails at import until it exists. The gate job runs the
// full suite under the machine lock; the evals job runs the real-model evals under a
// hard spend cap. Both skip (exit 3) when the Mac is overloaded. Plain inputs only:
// these tests never spawn a process, never read the real environment or os.loadavg.

import { afterEach, describe, expect, test, vi } from "vitest";
import {
	EVAL_USD_CEILING,
	NIGHTLY_LOCK,
	type NightlyInput,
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

function gateArgs(): string[] {
	return ["-k", NIGHTLY_LOCK, "pnpm", "ci:local", "--record"];
}

function evalArgs(usd: string): string[] {
	return [
		"-k",
		NIGHTLY_LOCK,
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
});

describe("planNightly: gate", () => {
	test("quiet machine runs the recorded local CI under lockf", () => {
		const plan = planNightly(input("gate", {}));
		expect(plan.run).toBe(true);
		if (!plan.run) throw new Error("expected a run plan");
		expect(plan.cmd).toBe("lockf");
		expect(plan.args).toEqual(gateArgs());
		expect(typeof plan.reason).toBe("string");
		expect(plan).not.toHaveProperty("exitCode");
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
