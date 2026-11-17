// D-030 CAP-6 (configuration half): the withheld-caller-ID bucket is a limit like the others.
// `limits.max_withheld_calls_per_day` has the placeholder default 50 and is validated by the
// configuration schema; a value that is present but empty, or cannot be parsed, fails closed at
// load (ConfigError naming the path), so the gate refuses to start (CLAUDE.md invariant 7).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	ConfigError,
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { withheldLimitOf } from "../receptionist/w2_r3_caps_support.js";

const KEY = "max_withheld_calls_per_day";
const PATH = `limits.${KEY}`;

/** The error thrown by `run`, or a failure if nothing was thrown. */
function thrownBy(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	throw new Error("expected a ConfigError, nothing was thrown");
}

let dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	dirs = [];
});

function yamlFile(text: string): string {
	const dir = mkdtempSync(join(tmpdir(), "w2-r3-caps-config-"));
	dirs.push(dir);
	const path = join(dir, "business.yaml");
	writeFileSync(path, text, "utf8");
	return path;
}

describe("limits.max_withheld_calls_per_day (D-030 CAP-6, configuration)", () => {
	test("CAP-6 the default is the placeholder 50, and the shared and per-number defaults are unchanged", () => {
		const config = parseBusinessConfig({});
		expect(withheldLimitOf(config)).toBe(50);
		expect(config.limits.max_calls_per_day).toBe(500);
		expect(config.limits.max_calls_per_number_per_day).toBe(20);
	});

	test("CAP-6 it can be set on its own, down to 1, without touching the shared cap", () => {
		const one = parseBusinessConfig({ limits: { [KEY]: 1 } });
		expect(withheldLimitOf(one)).toBe(1);
		expect(one.limits.max_calls_per_day).toBe(500);
		const both = parseBusinessConfig({
			limits: { [KEY]: 7, max_calls_per_day: 3 },
		});
		expect(withheldLimitOf(both)).toBe(7);
		expect(both.limits.max_calls_per_day).toBe(3);
	});

	test.each([
		["zero", 0],
		["negative", -1],
		["fraction", 1.5],
		["numeric string", "10"],
		["word", "fifty"],
		["null (present but empty)", null],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["boolean", true],
		["object", { value: 5 }],
	])(
		"CAP-6 a value that cannot be parsed (%s) fails closed with a ConfigError naming the path",
		(_label, bad) => {
			const error = thrownBy(() =>
				parseBusinessConfig({ limits: { [KEY]: bad } }),
			);
			expect(error).toBeInstanceOf(ConfigError);
			expect((error as Error).message).toContain(PATH);
		},
	);

	test.each([
		["null", null],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
	])(
		"CAP-6 regression pin: the shared and per-number caps also refuse %s",
		(_label, bad) => {
			for (const key of ["max_calls_per_day", "max_calls_per_number_per_day"]) {
				const error = thrownBy(() =>
					parseBusinessConfig({ limits: { [key]: bad } }),
				);
				expect(error, key).toBeInstanceOf(ConfigError);
				expect((error as Error).message, key).toContain(`limits.${key}`);
			}
		},
	);

	test("CAP-6 the shipped business.yaml loads, and its withheld cap is a positive integer", () => {
		const config = loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH);
		const value = withheldLimitOf(config);
		expect(Number.isSafeInteger(value)).toBe(true);
		expect(value as number).toBeGreaterThan(0);
	});

	test("CAP-6 a YAML file with the key present but empty fails at load, naming the path", () => {
		const path = yamlFile(`limits:\n  ${KEY}:\n`);
		const error = thrownBy(() => loadBusinessConfig(path));
		expect(error).toBeInstanceOf(ConfigError);
		expect((error as Error).message).toContain(PATH);
	});

	test("CAP-6 a YAML file with an unparseable value fails at load, naming the path", () => {
		const path = yamlFile(`limits:\n  ${KEY}: fifty\n`);
		const error = thrownBy(() => loadBusinessConfig(path));
		expect(error).toBeInstanceOf(ConfigError);
		expect((error as Error).message).toContain(PATH);
	});

	test("CAP-6 a YAML file that sets the key loads with that value", () => {
		const path = yamlFile(`limits:\n  ${KEY}: 12\n`);
		expect(withheldLimitOf(loadBusinessConfig(path))).toBe(12);
	});
});
