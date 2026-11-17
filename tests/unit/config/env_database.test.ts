import { describe, expect, test } from "vitest";
import * as envModule from "../../../src/config/env.js";
import { EnvError, loadEnv } from "../../../src/config/env.js";

/**
 * DB-7 (D-031, RE-2): the database settings are parsed strictly. A duration is plain
 * digits; surrounding whitespace is refused; unset takes a documented default; zero and
 * absurd values are refused at start-up; every name carries its unit.
 */

const DURATIONS = [
	"DATABASE_CONNECT_TIMEOUT_MS",
	"DATABASE_STATEMENT_TIMEOUT_MS",
	"DATABASE_LOCK_TIMEOUT_MS",
	"DATABASE_READ_DEADLINE_MS",
	"DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS",
	"DATABASE_MAINTENANCE_TIMEOUT_MS",
] as const;

const DEFAULTS: Record<(typeof DURATIONS)[number], number> = {
	DATABASE_CONNECT_TIMEOUT_MS: 2_000,
	DATABASE_STATEMENT_TIMEOUT_MS: 3_000,
	DATABASE_LOCK_TIMEOUT_MS: 1_000,
	DATABASE_READ_DEADLINE_MS: 4_000,
	DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: 5_000,
	DATABASE_MAINTENANCE_TIMEOUT_MS: 300_000,
};

type LimitsLoader = (
	source: Record<string, string | undefined>,
) => Record<string, number>;
const loadDatabaseLimits = (
	envModule as unknown as { loadDatabaseLimits?: LimitsLoader }
).loadDatabaseLimits;

function problemsOf(source: Record<string, string | undefined>): string[] {
	try {
		loadEnv(source);
	} catch (error) {
		expect(error).toBeInstanceOf(EnvError);
		return [...(error as EnvError).problems];
	}
	return [];
}

describe("DB-7 database settings", () => {
	test("DB-7 unset and empty take the documented defaults", () => {
		const env = loadEnv({}) as unknown as Record<string, unknown>;
		const empty = loadEnv(
			Object.fromEntries(DURATIONS.map((n) => [n, ""])),
		) as unknown as Record<string, unknown>;
		for (const name of DURATIONS) {
			expect(env[name], name).toBe(DEFAULTS[name]);
			expect(empty[name], name).toBe(DEFAULTS[name]);
		}
	});

	test("DB-7 plain digits are accepted", () => {
		const env = loadEnv({
			DATABASE_CONNECT_TIMEOUT_MS: "1500",
			DATABASE_STATEMENT_TIMEOUT_MS: "2500",
			DATABASE_READ_DEADLINE_MS: "3500",
			DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: "8000",
			DATABASE_MAINTENANCE_TIMEOUT_MS: "600000",
		}) as unknown as Record<string, unknown>;
		expect(env.DATABASE_CONNECT_TIMEOUT_MS).toBe(1500);
		expect(env.DATABASE_STATEMENT_TIMEOUT_MS).toBe(2500);
		expect(env.DATABASE_READ_DEADLINE_MS).toBe(3500);
		expect(env.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS).toBe(8000);
		expect(env.DATABASE_MAINTENANCE_TIMEOUT_MS).toBe(600000);
	});

	const REFUSED = [
		"-1",
		"+100",
		"100ms",
		"1s",
		"1.5",
		"1000.0",
		"1e3",
		"0x10",
		"0b11",
		" 1000",
		"1000 ",
		"\t1000",
		"1000\n",
		"   ",
		"1_000",
		"1,000",
		"１０００",
		"0",
		"00",
		"Infinity",
		"NaN",
		"99999999999999999999",
		"1000000000",
	];

	test.each(DURATIONS)(
		"DB-7 %s refuses anything but sane plain digits",
		(name) => {
			for (const value of REFUSED) {
				const problems = problemsOf({ [name]: value });
				expect(problems.length, `${name}=${JSON.stringify(value)}`).toBe(1);
				expect(problems[0]).toContain(name);
				if (value.trim() !== "")
					expect(problems[0]).not.toContain(value.trim());
			}
		},
	);

	test("DB-7 each duration has an upper bound well short of absurd", () => {
		expect(problemsOf({ DATABASE_CONNECT_TIMEOUT_MS: "60001" })).toHaveLength(
			1,
		);
		expect(problemsOf({ DATABASE_STATEMENT_TIMEOUT_MS: "60001" })).toHaveLength(
			1,
		);
		expect(
			problemsOf({
				DATABASE_STATEMENT_TIMEOUT_MS: "3000",
				DATABASE_READ_DEADLINE_MS: "120001",
			}),
		).toHaveLength(1);
		expect(
			problemsOf({ DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: "600001" }),
		).toHaveLength(1);
		expect(
			problemsOf({ DATABASE_MAINTENANCE_TIMEOUT_MS: "3600001" }),
		).toHaveLength(1);
	});

	test("DB-7 the read deadline must exceed the statement timeout", () => {
		const problems = problemsOf({
			DATABASE_STATEMENT_TIMEOUT_MS: "4000",
			DATABASE_READ_DEADLINE_MS: "4000",
		});
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain("DATABASE_READ_DEADLINE_MS");
	});

	test("DB-7 (DB-8) the maintenance timeout must exceed the per-turn statement timeout", () => {
		const problems = problemsOf({
			DATABASE_STATEMENT_TIMEOUT_MS: "3000",
			DATABASE_MAINTENANCE_TIMEOUT_MS: "3000",
		});
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain("DATABASE_MAINTENANCE_TIMEOUT_MS");
	});

	test("DB-7 a DATABASE_URL with surrounding whitespace is refused, value never echoed", () => {
		for (const url of [
			" postgres://u:Pw-Space@h/db",
			"postgres://u:Pw-Space@h/db ",
			"postgres://u:Pw-Space@h/db\n",
		]) {
			const problems = problemsOf({ DATABASE_URL: url });
			expect(problems).toHaveLength(1);
			expect(problems[0]).toContain("DATABASE_URL");
			expect(problems.join("\n")).not.toContain("Pw-Space");
		}
		expect(loadEnv({ DATABASE_URL: "postgres://u:p@h/db" }).DATABASE_URL).toBe(
			"postgres://u:p@h/db",
		);
	});

	test("DB-7 every database duration name carries its unit", () => {
		const names = (
			envModule as unknown as { DATABASE_LIMIT_VARIABLES?: object }
		).DATABASE_LIMIT_VARIABLES;
		expect(names).toBeDefined();
		const variables = Object.values(names ?? {}) as string[];
		expect([...variables].sort()).toEqual([...DURATIONS].sort());
		for (const name of variables) expect(name).toMatch(/^DATABASE_[A-Z_]+_MS$/);
	});

	test("DB-7 loadDatabaseLimits reads only the database settings", () => {
		expect(loadDatabaseLimits).toBeTypeOf("function");
		// An unrelated bad variable does not stop the database settings from loading.
		const limits = loadDatabaseLimits?.({
			LLM_PROVIDER: "anthropic",
			DATABASE_STATEMENT_TIMEOUT_MS: "2500",
		});
		expect(limits).toEqual({
			connectTimeoutMs: 2_000,
			statementTimeoutMs: 2_500,
			lockTimeoutMs: 1_000,
			readDeadlineMs: 4_000,
			idleInTransactionTimeoutMs: 5_000,
			maintenanceTimeoutMs: 300_000,
		});
		expect(() =>
			loadDatabaseLimits?.({ DATABASE_CONNECT_TIMEOUT_MS: "1e3" }),
		).toThrow(EnvError);
	});
});

/** DR-6 (fix round 1, D-031): the lock wait on runtime connections, below the statement timeout. */
describe("DR-6 DATABASE_LOCK_TIMEOUT_MS", () => {
	test("DR-6 plain digits within its range are accepted and reach loadDatabaseLimits", () => {
		const env = loadEnv({
			DATABASE_LOCK_TIMEOUT_MS: "750",
		}) as unknown as Record<string, unknown>;
		expect(env.DATABASE_LOCK_TIMEOUT_MS).toBe(750);
		expect(
			loadDatabaseLimits?.({ DATABASE_LOCK_TIMEOUT_MS: "50" }),
		).toMatchObject({ lockTimeoutMs: 50 });
	});

	test("DR-6 its range is 50 to 60000", () => {
		expect(problemsOf({ DATABASE_LOCK_TIMEOUT_MS: "49" })).toHaveLength(1);
		expect(problemsOf({ DATABASE_LOCK_TIMEOUT_MS: "60001" })).toHaveLength(1);
		expect(
			loadDatabaseLimits?.({
				DATABASE_STATEMENT_TIMEOUT_MS: "60000",
				DATABASE_READ_DEADLINE_MS: "60001",
				DATABASE_MAINTENANCE_TIMEOUT_MS: "60001",
				DATABASE_LOCK_TIMEOUT_MS: "59999",
			}),
		).toMatchObject({ lockTimeoutMs: 59_999 });
	});

	test("DR-6 it must be below the statement timeout, the default included", () => {
		for (const [statement, lock] of [
			["3000", "3000"],
			["3000", "3001"],
			["800", undefined],
		] as const) {
			const problems = problemsOf({
				DATABASE_STATEMENT_TIMEOUT_MS: statement,
				...(lock !== undefined ? { DATABASE_LOCK_TIMEOUT_MS: lock } : {}),
			});
			expect(problems, `${statement}/${lock}`).toHaveLength(1);
			expect(problems[0]).toContain("DATABASE_LOCK_TIMEOUT_MS");
			expect(problems[0]).toContain("DATABASE_STATEMENT_TIMEOUT_MS");
			if (lock !== undefined) expect(problems[0]).not.toContain(lock);
		}
		expect(() =>
			loadDatabaseLimits?.({ DATABASE_STATEMENT_TIMEOUT_MS: "800" }),
		).toThrow(EnvError);
	});
});
