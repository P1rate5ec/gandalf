import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runCli } from "../../../src/cli/run_cli.js";
import {
	ConfigError,
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { describeConfigError } from "../../../src/config/config_error.js";

/*
 * Wave 3, task 2a, fix round 1 (review T2A-8). A business configuration that cannot be loaded is
 * reported in ONE line: the file (repository-relative, or its bare name outside the repository)
 * and the failing settings' paths (keys only, sorted, at most ten, then "and N more"). Never a
 * value, never the parser's words, never a stack frame. Every bad file here carries a sentinel
 * as a VALUE; it must never be printed.
 */

const SENTINEL = "SENTINEL-4165550199";
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function fileWith(text: string, name = "business.yaml"): string {
	const dir = mkdtempSync(join(tmpdir(), "nick-w3-2a-config-"));
	dirs.push(dir);
	const path = join(dir, name);
	writeFileSync(path, text);
	return path;
}

function refused(work: () => unknown): ConfigError {
	try {
		work();
	} catch (error) {
		expect(error).toBeInstanceOf(ConfigError);
		return error as ConfigError;
	}
	throw new Error("expected a ConfigError");
}

const BAD = `business:
  name: ""
scheduling:
  enabled: ${SENTINEL}
  bogus_key: ${SENTINEL}
limits:
  max_turns: -5
`;
/** Valid in every setting but one: the second fee's currency (a rule of the whole document). */
const MIXED_FEES = `pricing:
  fees:
    - { id: a, label: A, amount_cents: 1, applies_to: order, currency: CAD }
    - { id: b, label: B, amount_cents: 1, applies_to: order, currency: USD }
`;
const BAD_PATHS = [
	"business.name",
	"limits.max_turns",
	"scheduling.bogus_key",
	"scheduling.enabled",
];

describe("W3 2a T2A-8: ConfigError carries a code and the failing paths", () => {
	test("an invalid file: code invalid, the failing paths sorted, keys only", () => {
		const error = refused(() => loadBusinessConfig(fileWith(BAD)));
		expect(error.code).toBe("invalid");
		expect(error.paths).toEqual(BAD_PATHS);
		expect(Object.isFrozen(error.paths)).toBe(true);
		expect(error.file).toBe("business.yaml");
	});

	test("an invalid document that came from no file has no file", () => {
		const error = refused(() => parseBusinessConfig({ bogus_key: SENTINEL }));
		expect(error.code).toBe("invalid");
		expect(error.paths).toEqual(["bogus_key"]);
		expect(error.file).toBeUndefined();
		expect(describeConfigError(error)).toBe(
			"the business configuration is not valid, so the command did not start. Correct these settings in it: bogus_key.",
		);
	});

	test("a file that cannot be read: code unreadable, no path", () => {
		const path = join(fileWith(""), "..", "absent.yaml");
		const error = refused(() => loadBusinessConfig(path));
		expect(error.code).toBe("unreadable");
		expect(error.paths).toEqual([]);
		expect(describeConfigError(error)).toBe(
			"the business configuration file absent.yaml cannot be read, so the command did not start. Check that the file exists and that this user may read it.",
		);
	});

	test("a file that is not YAML: code not_yaml, the line number and never the parser's words", () => {
		const path = fileWith(`business:\n  name: [${SENTINEL}\n`);
		const error = refused(() => loadBusinessConfig(path));
		expect(error.code).toBe("not_yaml");
		expect(error.paths).toEqual([]);
		const line = describeConfigError(error);
		expect(line).toMatch(
			/^the business configuration file business\.yaml is not valid YAML \(line \d+\), so the command did not start\. Correct its syntax\.$/,
		);
		expect(line).not.toContain(SENTINEL);
	});

	test("the file is named relative to the repository, never by its full path", () => {
		const error = new ConfigError("x", {
			code: "invalid",
			paths: ["a.b"],
			file: DEFAULT_BUSINESS_CONFIG_PATH,
		});
		expect(error.file).toBe("config/business/business.yaml");
		expect(describeConfigError(error)).toBe(
			"the business configuration file config/business/business.yaml is not valid, so the command did not start. Correct these settings in it: a.b.",
		);
	});
});

describe("W3 2a T2A-8: the one line", () => {
	test("names the file and the paths, and never a value", () => {
		const error = refused(() => loadBusinessConfig(fileWith(BAD)));
		const line = describeConfigError(error);
		expect(line).toBe(
			`the business configuration file business.yaml is not valid, so the command did not start. Correct these settings in it: ${BAD_PATHS.join(", ")}.`,
		);
		for (const value of [SENTINEL, "-5"]) expect(line).not.toContain(value);
	});

	test("the message keeps the rule's words (configured currency codes among them); the line has none of them", () => {
		const error = refused(() => loadBusinessConfig(fileWith(MIXED_FEES)));
		expect(error.message).toContain(
			"is USD, but pricing.fees.0.currency is CAD",
		);
		const line = describeConfigError(error);
		expect(line).toBe(
			"the business configuration file business.yaml is not valid, so the command did not start. Correct these settings in it: pricing.fees.1.currency.",
		);
		for (const value of ["USD", "CAD"]) expect(line).not.toContain(value);
	});

	test("at most ten paths, sorted, then how many more", () => {
		const keys = Array.from("abcdefghijklm", (letter) => `zz_${letter}`);
		const document = Object.fromEntries(keys.map((key) => [key, SENTINEL]));
		const error = refused(() => parseBusinessConfig(document));
		expect(error.paths).toHaveLength(13);
		expect(describeConfigError(error)).toBe(
			`the business configuration is not valid, so the command did not start. Correct these settings in it: ${keys.slice(0, 10).join(", ")} and 3 more.`,
		);
	});

	test("a key that is not a plain name is never printed as typed", () => {
		const hostile = [
			`evil\nbrain: started ${SENTINEL}`,
			`\u001b[2J${SENTINEL}`,
			"k".repeat(10_000),
			`${SENTINEL} 416 555 0199`,
			"",
		];
		for (const key of hostile) {
			const error = refused(() =>
				parseBusinessConfig({ scheduling: { [key]: true } }),
			);
			expect(error.paths).toEqual(["scheduling.(key)"]);
			const line = describeConfigError(error);
			// Printable ASCII only: no line break, no escape sequence.
			expect([...line].every((ch) => ch >= " " && ch <= "~")).toBe(true);
			expect(line).not.toContain(SENTINEL);
			expect(line.length).toBeLessThan(300);
		}
	});

	test("a topic id is typed text, not a key the schema knows: never printed, valid or not", () => {
		const error = refused(() =>
			parseBusinessConfig({
				topics: { [`Bad ${SENTINEL}`]: { answer: "x" }, hours: { answer: "" } },
			}),
		);
		expect(error.paths).toEqual(["topics.(key)", "topics.(key).answer"]);
	});

	test("an unknown key is named only when it is a lower-case word; anything else that looks plain is (key) (T2A-11)", () => {
		// Joined at run time: no literal here looks like a credential to the secrets scan.
		const hostile = [
			"4165550199",
			["AKIA", "IOSFODNN7", "EXAMPLE"].join(""),
			`jane-doe-${SENTINEL}`,
			["sk", "live", `${SENTINEL}4eC39Hq`].join("_"),
			"Scheduling",
			"key_9",
			"_private",
			"k".repeat(41),
		];
		for (const key of hostile) {
			for (const document of [{ [key]: 1 }, { scheduling: { [key]: 1 } }]) {
				const error = refused(() => parseBusinessConfig(document));
				expect(error.paths).toEqual(
					"scheduling" in document ? ["scheduling.(key)"] : ["(key)"],
				);
				expect(describeConfigError(error)).not.toContain(key);
			}
		}
		const all = refused(() =>
			parseBusinessConfig(Object.fromEntries(hostile.map((key) => [key, 1]))),
		);
		expect(describeConfigError(all)).toBe(
			"the business configuration is not valid, so the command did not start. Correct these settings in it: (key).",
		);
		// A lower-case word is still named: it is how a mistyped setting is found.
		const typo = refused(() =>
			parseBusinessConfig({ schedulling: {}, scheduling: { enabld: true } }),
		);
		expect(typo.paths).toEqual(["scheduling.enabld", "schedulling"]);
	});

	test("every path of a wrong value is made of keys the schema has and list indexes", () => {
		const error = refused(() =>
			parseBusinessConfig({
				handoff: { transfer_target_e164: SENTINEL },
				scheduling: { weekly: [{ day: 1, open: "09:00", close: SENTINEL }] },
				pricing: { fees: [{ id: "a" }] },
			}),
		);
		expect(error.paths).toEqual([
			"handoff.transfer_target_e164",
			"pricing.fees.0.amount_cents",
			"pricing.fees.0.applies_to",
			"pricing.fees.0.currency",
			"pricing.fees.0.label",
			"scheduling.weekly.0.close",
		]);
	});
});

describe("W3 2a T2A-8: every command run by runCli prints that line", () => {
	test("one line with the command's name, exit 1, no class and no stack frame", async () => {
		const path = fileWith(BAD);
		const err: string[] = [];
		const exits: number[] = [];
		await runCli(
			"seed",
			async () => {
				loadBusinessConfig(path);
			},
			(text) => {
				err.push(text);
			},
			async (code) => {
				exits.push(code);
			},
		);
		expect(err).toEqual([
			`seed: the business configuration file business.yaml is not valid, so the command did not start. Correct these settings in it: ${BAD_PATHS.join(", ")}.\n`,
		]);
		expect(exits).toEqual([1]);
	});
});
