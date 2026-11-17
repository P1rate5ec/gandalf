import { describe, expect, test } from "vitest";
import { LONG_EFFORT_MIN_TIMEOUT_MS } from "../../../src/adapters/llm/port.js";
import { EnvError, loadEnv } from "../../../src/config/env.js";

/**
 * RE-2 / D-031 (fix round 2): the model and judge timeouts are parsed as strictly as the
 * database settings. Plain ASCII digits only (no sign, unit, decimal point, exponent,
 * separator or surrounding whitespace); unset or empty takes the existing default; a value
 * outside the range is refused at start-up; the problem names the variable, never the value.
 */

const TIMEOUTS = {
	LLM_TIMEOUT_MS: { default: 8_000, min: 100, max: 3_600_000 },
	REPLY_JUDGE_TIMEOUT_MS: { default: 1_500, min: 100, max: 60_000 },
	EVAL_CALLER_TIMEOUT_MS: { default: 30_000, min: 1_000, max: 3_600_000 },
	EVAL_JUDGE_TIMEOUT_MS: { default: 600_000, min: 1_000, max: 3_600_000 },
} as const;
type Name = keyof typeof TIMEOUTS;
const NAMES = Object.keys(TIMEOUTS) as Name[];

/** Values `z.coerce.number()` accepted and the strict parser refuses (plus plain bad ones). */
const REFUSED = [
	" 2000",
	"2000 ",
	"\t2000",
	"2000\n",
	"+2000",
	"2e3",
	"0x7d0",
	"0b11111010000",
	"2000.0",
	"2000.5",
	"2_000",
	"2,000",
	"２０００",
	"2000ms",
	"2s",
	"-1",
	"0",
	"Infinity",
	"NaN",
	"   ",
	"99999999999999999999",
];

function problemsOf(source: Record<string, string>): string[] {
	try {
		loadEnv(source);
	} catch (error) {
		expect(error).toBeInstanceOf(EnvError);
		return [...(error as EnvError).problems];
	}
	return [];
}

describe("RE-2 the model and judge timeouts are strict", () => {
	test("RE-2 unset and empty keep the existing defaults", () => {
		const unset = loadEnv({}) as unknown as Record<Name, number>;
		const empty = loadEnv(
			Object.fromEntries(NAMES.map((n) => [n, ""])),
		) as unknown as Record<Name, number>;
		for (const name of NAMES) {
			expect(unset[name], name).toBe(TIMEOUTS[name].default);
			expect(empty[name], name).toBe(TIMEOUTS[name].default);
		}
	});

	test.each(NAMES)(
		"RE-2 %s refuses anything but plain digits, naming it and not the value",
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

	test.each(NAMES)("RE-2 %s has a range, its ends included", (name) => {
		const { min, max } = TIMEOUTS[name];
		expect(
			(loadEnv({ [name]: String(min) }) as unknown as Record<Name, number>)[
				name
			],
		).toBe(min);
		expect(
			(loadEnv({ [name]: String(max) }) as unknown as Record<Name, number>)[
				name
			],
		).toBe(max);
		expect(problemsOf({ [name]: String(min - 1) })).toHaveLength(1);
		expect(problemsOf({ [name]: String(max + 1) })).toHaveLength(1);
	});

	test("RE-2 the long-effort rule still holds: max needs LLM_TIMEOUT_MS of at least the minimum", () => {
		expect(LONG_EFFORT_MIN_TIMEOUT_MS).toBe(1_800_000);
		const ok = loadEnv({
			LLM_EFFORT: "max",
			LLM_TIMEOUT_MS: String(LONG_EFFORT_MIN_TIMEOUT_MS),
		});
		expect(ok.LLM_TIMEOUT_MS).toBe(LONG_EFFORT_MIN_TIMEOUT_MS);
		const short = problemsOf({
			LLM_EFFORT: "max",
			LLM_TIMEOUT_MS: String(LONG_EFFORT_MIN_TIMEOUT_MS - 1),
		});
		expect(short).toHaveLength(1);
		expect(short[0]).toContain("LLM_EFFORT");
		// A malformed timeout is reported once, under its own name, not also as the effort rule.
		const malformed = problemsOf({
			LLM_EFFORT: "max",
			LLM_TIMEOUT_MS: "1.8e6",
		});
		expect(malformed).toHaveLength(1);
		expect(malformed[0]).toContain("LLM_TIMEOUT_MS");
	});
});
