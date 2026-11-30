import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { stringify } from "yaml";

/**
 * Model lifecycle check (part 6, P6a): CI fails before a model the product depends on is retired
 * by the provider, unless a passing regression run on its successor has been recorded. Keyless:
 * the check never calls a model; a regression run is Bobby's keyed run, recorded in a committed
 * file. Module under test (new): src/ops/model_lifecycle.ts. Tests pass file text; the CLI that
 * reads config/models/*.yaml comes later.
 *
 * Pinned file shapes (strict: an unknown key, a missing key, or a bad value throws):
 *   config/models/lifecycle.yaml
 *     taken: YYYY-MM-DD          the date these provider facts were copied
 *     source: text               where from (house style of evals/model_prices.yaml)
 *     models:
 *       <id>:
 *         use: pinned | fallback
 *         roles: [receptionist | owner | owner_cheap | reply_judge | eval_caller | eval_judge]
 *         retires_on: YYYY-MM-DD | null   (null: not announced; the key is required)
 *         successor: <id> | null           (the key is required)
 *   config/models/regression_runs.yaml
 *     runs: [ { model: <id>, release_unit: <16 lower-case hex>, passed: true | false,
 *               run_on: YYYY-MM-DD, report_sha256: <64 lower-case hex> } ]
 * Dates are calendar dates (a real day, zero-padded). Day arithmetic is in UTC calendar days:
 * the time of day of `now` never matters.
 *
 * Findings: { model, level: "fail" | "warn", reason }, where reason starts with a fixed code and
 * a colon ("retired: ..."), sorted by model id, then reason. File-level findings use model "*".
 *   retired                      fail  now is on or past retires_on (pinned or fallback)
 *   no_successor_run             fail  retires_on is 1 to 60 days away and no passing run of its
 *                                      successor dated on or before today
 *   successor_not_in_lifecycle   fail  successor names an id lifecycle.yaml does not hold
 *   missing_from_lifecycle       fail  an id the code knows is not in lifecycle.yaml
 *   unknown_to_code              warn  an id in lifecycle.yaml the code does not know
 *   retirement_not_announced     warn  a pinned model's retires_on is null
 *   facts_stale                  warn  taken is more than 90 days before today (model "*")
 * ok is false exactly when some finding is a fail.
 */

const load = () => import("../../../src/ops/model_lifecycle.js");

interface Finding {
	model: string;
	level: "fail" | "warn";
	reason: string;
}

interface Result {
	ok: boolean;
	findings: Finding[];
}

interface Entry {
	use: string;
	roles: string[];
	retires_on: string | null;
	successor: string | null;
}

const SONNET = "claude-sonnet-5-5";
const HAIKU = "claude-haiku-5-5";
const OPUS5 = "claude-opus-5";
const NEXT = "claude-sonnet-6";

const FAR = "2030-06-01";

const baseModels = (): Record<string, Entry> => ({
	[SONNET]: {
		use: "pinned",
		roles: ["receptionist", "owner", "reply_judge"],
		retires_on: FAR,
		successor: null,
	},
	[HAIKU]: {
		use: "pinned",
		roles: ["owner_cheap", "eval_caller"],
		retires_on: FAR,
		successor: null,
	},
	[OPUS5]: {
		use: "fallback",
		roles: ["eval_judge"],
		retires_on: FAR,
		successor: null,
	},
});

const KNOWN = [SONNET, HAIKU, OPUS5];

function lifecycleText(
	models: Record<string, unknown> = baseModels(),
	taken = "2026-12-15",
	source = "provider model deprecations page, copied by hand",
): string {
	return stringify({ taken, source, models });
}

const RELEASE = "0123456789abcdef";
const SHA = "a".repeat(64);

function run(over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		model: NEXT,
		release_unit: RELEASE,
		passed: true,
		run_on: "2026-12-20",
		report_sha256: SHA,
		...over,
	};
}

const runsText = (runs: unknown[]): string => stringify({ runs });

/** 2027-01-01, midday UTC. */
const NOW = new Date("2027-01-01T12:00:00.000Z");

const code = (f: Finding): string => f.reason.split(":")[0] ?? "";
const summary = (r: Result) =>
	r.findings.map((f) => [f.model, f.level, code(f)]);

async function check(
	models: Record<string, unknown>,
	opts: {
		runs?: unknown[];
		known?: readonly string[];
		now?: Date;
		taken?: string;
	} = {},
): Promise<Result> {
	const { parseLifecycle, parseRegressionRuns, checkLifecycle } = await load();
	return checkLifecycle(
		parseLifecycle(lifecycleText(models, opts.taken)),
		parseRegressionRuns(runsText(opts.runs ?? [])),
		opts.known ?? KNOWN,
		opts.now ?? NOW,
	);
}

/** The base models, with one entry changed and the successor model added. */
function withRetiring(
	id: string,
	retires_on: string | null,
	successor: string | null = NEXT,
	use = "pinned",
): Record<string, unknown> {
	const models: Record<string, unknown> = baseModels();
	models[id] = {
		...(models[id] as Entry),
		use,
		retires_on,
		successor,
	};
	models[NEXT] = {
		use: "pinned",
		roles: ["receptionist"],
		retires_on: FAR,
		successor: null,
	};
	return models;
}
const KNOWN_WITH_NEXT = [...KNOWN, NEXT];

describe("a clean lifecycle", () => {
	test("every known model listed, nothing retiring soon, recent facts: ok with no findings", async () => {
		const result = await check(baseModels());
		expect(result).toEqual({ ok: true, findings: [] });
	});

	test("the parsed lifecycle keeps taken, source and each entry as written", async () => {
		const { parseLifecycle } = await load();
		const lifecycle = parseLifecycle(lifecycleText());
		expect(lifecycle.taken).toBe("2026-12-15");
		expect(lifecycle.source).toBe(
			"provider model deprecations page, copied by hand",
		);
		expect(lifecycle.models[SONNET]).toEqual(baseModels()[SONNET]);
		expect(lifecycle.models[OPUS5]).toEqual(baseModels()[OPUS5]);
	});

	test("the parsed runs keep each run as written; an empty list is no runs", async () => {
		const { parseRegressionRuns } = await load();
		expect(parseRegressionRuns(runsText([run()]))).toEqual([run()]);
		expect(parseRegressionRuns(runsText([]))).toEqual([]);
	});
});

describe("1. a retired model fails", () => {
	test.each([
		["the retirement day itself, midday", "2027-01-01", NOW],
		[
			"the retirement day, one minute before midnight UTC",
			"2027-01-01",
			new Date("2027-01-01T23:59:00.000Z"),
		],
		["a year after", "2026-01-01", NOW],
	])("%s: retired", async (_label, retires_on, now) => {
		const result = await check(withRetiring(SONNET, retires_on), {
			known: KNOWN_WITH_NEXT,
			now,
		});
		expect(result.ok).toBe(false);
		expect(summary(result)).toContainEqual([SONNET, "fail", "retired"]);
	});

	test("a fallback model is retired the same way", async () => {
		const result = await check(
			withRetiring(OPUS5, "2026-12-31", NEXT, "fallback"),
			{
				known: KNOWN_WITH_NEXT,
			},
		);
		expect(result.ok).toBe(false);
		expect(summary(result)).toContainEqual([OPUS5, "fail", "retired"]);
	});

	test("a passing successor run does not excuse a model already retired", async () => {
		const result = await check(withRetiring(SONNET, "2027-01-01"), {
			known: KNOWN_WITH_NEXT,
			runs: [run()],
		});
		expect(result.ok).toBe(false);
		expect(summary(result)).toContainEqual([SONNET, "fail", "retired"]);
	});

	test("the day before retirement, one millisecond before midnight UTC, is not retired yet", async () => {
		const result = await check(withRetiring(SONNET, "2027-01-02"), {
			known: KNOWN_WITH_NEXT,
			now: new Date("2027-01-01T23:59:59.999Z"),
			runs: [run()],
		});
		expect(summary(result)).not.toContainEqual([SONNET, "fail", "retired"]);
		expect(result).toEqual({ ok: true, findings: [] });
	});
});

describe("2. retiring within 60 days needs a passing run on the successor", () => {
	// 2027-01-01 + 60 calendar days = 2027-03-02; + 61 = 2027-03-03.
	const AT_60 = "2027-03-02";
	const AT_61 = "2027-03-03";

	test("exactly 60 days away with no run: fail", async () => {
		const result = await check(withRetiring(SONNET, AT_60), {
			known: KNOWN_WITH_NEXT,
		});
		expect(result.ok).toBe(false);
		expect(summary(result)).toEqual([[SONNET, "fail", "no_successor_run"]]);
	});

	test("61 days away with no run: no finding", async () => {
		const result = await check(withRetiring(SONNET, AT_61), {
			known: KNOWN_WITH_NEXT,
		});
		expect(result).toEqual({ ok: true, findings: [] });
	});

	test("61 calendar days away late in the day is still 61 (UTC calendar days, not elapsed hours)", async () => {
		const result = await check(withRetiring(SONNET, AT_61), {
			known: KNOWN_WITH_NEXT,
			now: new Date("2027-01-01T23:59:00.000Z"),
		});
		expect(result).toEqual({ ok: true, findings: [] });
	});

	test("60 calendar days away early in the day is still 60", async () => {
		const result = await check(withRetiring(SONNET, AT_60), {
			known: KNOWN_WITH_NEXT,
			now: new Date("2027-01-01T00:00:00.000Z"),
		});
		expect(summary(result)).toEqual([[SONNET, "fail", "no_successor_run"]]);
	});

	test("one day away with no run: fail (not yet retired)", async () => {
		const result = await check(withRetiring(SONNET, "2027-01-02"), {
			known: KNOWN_WITH_NEXT,
		});
		expect(summary(result)).toEqual([[SONNET, "fail", "no_successor_run"]]);
	});

	test("a passing successor run dated before today clears it", async () => {
		const result = await check(withRetiring(SONNET, AT_60), {
			known: KNOWN_WITH_NEXT,
			runs: [run({ run_on: "2026-12-20" })],
		});
		expect(result).toEqual({ ok: true, findings: [] });
	});

	test("a passing successor run dated today clears it", async () => {
		const result = await check(withRetiring(SONNET, AT_60), {
			known: KNOWN_WITH_NEXT,
			runs: [run({ run_on: "2027-01-01" })],
		});
		expect(result).toEqual({ ok: true, findings: [] });
	});

	test.each([
		["a failing run of the successor", [run({ passed: false })]],
		["a passing run of another model", [run({ model: HAIKU })]],
		["a passing run of the retiring model itself", [run({ model: SONNET })]],
		["a passing successor run dated tomorrow", [run({ run_on: "2027-01-02" })]],
		["no runs at all", []],
	])("%s does not count", async (_label, runs) => {
		const result = await check(withRetiring(SONNET, AT_60), {
			known: KNOWN_WITH_NEXT,
			runs,
		});
		expect(result.ok).toBe(false);
		expect(summary(result)).toEqual([[SONNET, "fail", "no_successor_run"]]);
	});

	test("a failing run and a later passing run: the passing one counts", async () => {
		const result = await check(withRetiring(SONNET, AT_60), {
			known: KNOWN_WITH_NEXT,
			runs: [
				run({ passed: false, run_on: "2026-12-10" }),
				run({ passed: true, run_on: "2026-12-28" }),
			],
		});
		expect(result.ok).toBe(true);
	});

	test("a successor of null within 60 days: fail, whatever runs exist", async () => {
		const result = await check(withRetiring(SONNET, AT_60, null), {
			known: KNOWN_WITH_NEXT,
			runs: [run(), run({ model: SONNET })],
		});
		expect(result.ok).toBe(false);
		expect(summary(result)).toEqual([[SONNET, "fail", "no_successor_run"]]);
	});

	test("a fallback model retiring within 60 days needs a successor run too", async () => {
		const result = await check(withRetiring(OPUS5, AT_60, NEXT, "fallback"), {
			known: KNOWN_WITH_NEXT,
		});
		expect(summary(result)).toEqual([[OPUS5, "fail", "no_successor_run"]]);
	});
});

describe("3. honest unknowns and stale facts warn, never fail", () => {
	test("a pinned model with retires_on null warns; ok stays true", async () => {
		const result = await check(withRetiring(SONNET, null, null), {
			known: KNOWN_WITH_NEXT,
		});
		expect(result.ok).toBe(true);
		expect(summary(result)).toEqual([
			[SONNET, "warn", "retirement_not_announced"],
		]);
	});

	test("a fallback model with retires_on null has no finding", async () => {
		const result = await check(withRetiring(OPUS5, null, null, "fallback"), {
			known: KNOWN_WITH_NEXT,
		});
		expect(result).toEqual({ ok: true, findings: [] });
	});

	test("taken exactly 90 days before today: no warning", async () => {
		// 2026-10-03 + 90 days = 2027-01-01.
		const result = await check(baseModels(), { taken: "2026-10-03" });
		expect(result).toEqual({ ok: true, findings: [] });
	});

	test("taken 91 days before today: a file-level warning, ok stays true", async () => {
		const result = await check(baseModels(), { taken: "2026-10-02" });
		expect(result.ok).toBe(true);
		expect(summary(result)).toEqual([["*", "warn", "facts_stale"]]);
	});
});

describe("4. fail closed", () => {
	test("a model the code knows but lifecycle.yaml does not list fails", async () => {
		const models = baseModels();
		delete models[HAIKU];
		const result = await check(models);
		expect(result.ok).toBe(false);
		expect(summary(result)).toEqual([
			[HAIKU, "fail", "missing_from_lifecycle"],
		]);
	});

	test("a lifecycle entry the code does not know warns", async () => {
		const result = await check(withRetiring(SONNET, FAR, null), {
			known: KNOWN,
		});
		expect(result.ok).toBe(true);
		expect(summary(result)).toEqual([[NEXT, "warn", "unknown_to_code"]]);
	});

	test("a successor that lifecycle.yaml does not list fails, even far from retirement", async () => {
		const models = baseModels();
		models[SONNET] = { ...(models[SONNET] as Entry), successor: "claude-x-9" };
		const result = await check(models);
		expect(result.ok).toBe(false);
		expect(summary(result)).toEqual([
			[SONNET, "fail", "successor_not_in_lifecycle"],
		]);
	});

	test("an invalid now throws", async () => {
		const { parseLifecycle, parseRegressionRuns, checkLifecycle } =
			await load();
		expect(() =>
			checkLifecycle(
				parseLifecycle(lifecycleText()),
				parseRegressionRuns(runsText([])),
				KNOWN,
				new Date("not a date"),
			),
		).toThrow();
	});

	const entry = (over: Record<string, unknown>) => ({
		...baseModels(),
		[SONNET]: { ...(baseModels()[SONNET] as Entry), ...over },
	});

	test.each([
		["an empty file", ""],
		["only a comment", "# nothing here\n"],
		["a list instead of a map", "- a\n- b\n"],
		["no models key", stringify({ taken: "2026-12-15", source: "s" })],
		["no taken", stringify({ source: "s", models: baseModels() })],
		["no source", stringify({ taken: "2026-12-15", models: baseModels() })],
		["an empty source", lifecycleText(baseModels(), "2026-12-15", "")],
		["taken not a real day", lifecycleText(baseModels(), "2026-02-30")],
		["taken month 13", lifecycleText(baseModels(), "2026-13-01")],
		["taken not zero-padded", lifecycleText(baseModels(), "2026-1-5")],
		["taken as words", lifecycleText(baseModels(), "yesterday")],
		["taken with a time", lifecycleText(baseModels(), "2026-12-15T00:00:00Z")],
		["an unknown use", lifecycleText(entry({ use: "primary" }))],
		[
			"an unknown role",
			lifecycleText(entry({ roles: ["receptionist", "cfo"] })),
		],
		["roles not a list", lifecycleText(entry({ roles: "receptionist" }))],
		[
			"retires_on malformed",
			lifecycleText(entry({ retires_on: "2027-04-31" })),
		],
		["retires_on as a number", lifecycleText(entry({ retires_on: 20270401 }))],
		[
			"retires_on missing (it must be written, null when not announced)",
			lifecycleText({
				...baseModels(),
				[SONNET]: { use: "pinned", roles: ["owner"], successor: null },
			}),
		],
		[
			"successor missing (it must be written, null when none)",
			lifecycleText({
				...baseModels(),
				[SONNET]: { use: "pinned", roles: ["owner"], retires_on: FAR },
			}),
		],
		["successor not text", lifecycleText(entry({ successor: 5 }))],
		["an unknown key in an entry", lifecycleText(entry({ retires: FAR }))],
		[
			"an unknown top-level key",
			stringify({
				taken: "2026-12-15",
				source: "s",
				models: baseModels(),
				extra: 1,
			}),
		],
		[
			"a duplicate model id",
			[
				"taken: 2026-12-15",
				"source: s",
				"models:",
				`  ${SONNET}: { use: pinned, roles: [owner], retires_on: null, successor: null }`,
				`  ${SONNET}: { use: pinned, roles: [owner], retires_on: ${FAR}, successor: null }`,
			].join("\n"),
		],
		["an empty model id", lifecycleText({ "": baseModels()[SONNET] })],
	])("parseLifecycle refuses %s", async (_label, text) => {
		const { parseLifecycle } = await load();
		expect(() => parseLifecycle(text)).toThrow();
	});

	test.each([
		["an empty file", ""],
		["no runs key", stringify({})],
		["runs not a list", stringify({ runs: { a: 1 } })],
		["a release_unit too short", runsText([run({ release_unit: "0123abcd" })])],
		[
			"a release_unit in capitals",
			runsText([run({ release_unit: "0123456789ABCDEF" })]),
		],
		[
			"a report_sha256 too short",
			runsText([run({ report_sha256: "a".repeat(63) })]),
		],
		[
			"a report_sha256 not hex",
			runsText([run({ report_sha256: "g".repeat(64) })]),
		],
		["passed as text", runsText([run({ passed: "yes" })])],
		["run_on not a real day", runsText([run({ run_on: "2026-02-29" })])],
		["run_on missing", runsText([{ ...run(), run_on: undefined }])],
		["an empty model", runsText([run({ model: "" })])],
		["an unknown key", runsText([run({ note: "looked fine" })])],
	])("parseRegressionRuns refuses %s", async (_label, text) => {
		const { parseRegressionRuns } = await load();
		expect(() => parseRegressionRuns(text)).toThrow();
	});
});

describe("5. ok and order", () => {
	test("warnings alone keep ok true; one fail makes it false", async () => {
		const warnOnly = await check(withRetiring(SONNET, null, null), {
			known: KNOWN_WITH_NEXT,
			taken: "2026-01-01",
		});
		expect(warnOnly.ok).toBe(true);
		expect(warnOnly.findings.length).toBeGreaterThan(0);
		expect(warnOnly.findings.every((f) => f.level === "warn")).toBe(true);

		const models = withRetiring(SONNET, null, null);
		delete models[HAIKU];
		const oneFail = await check(models, {
			known: KNOWN_WITH_NEXT,
			taken: "2026-01-01",
		});
		expect(oneFail.ok).toBe(false);
	});

	test("findings sort by model id, then reason, whatever the input order", async () => {
		// HAIKU: missing; SONNET: retired; OPUS5: retiring in 9 days with a successor not listed;
		// "claude-zz": unknown to the code; and stale facts (file level, model "*").
		const models: Record<string, unknown> = {
			"claude-zz": {
				use: "pinned",
				roles: ["owner"],
				retires_on: FAR,
				successor: null,
			},
			[SONNET]: {
				use: "pinned",
				roles: ["receptionist"],
				retires_on: "2026-06-01",
				successor: null,
			},
			[OPUS5]: {
				use: "fallback",
				roles: ["eval_judge"],
				retires_on: "2027-01-10",
				successor: "claude-missing",
			},
		};
		const expected = [
			["*", "warn", "facts_stale"],
			[HAIKU, "fail", "missing_from_lifecycle"],
			[OPUS5, "fail", "no_successor_run"],
			[OPUS5, "fail", "successor_not_in_lifecycle"],
			[SONNET, "fail", "retired"],
			["claude-zz", "warn", "unknown_to_code"],
		];
		const first = await check(models, {
			known: [SONNET, HAIKU, OPUS5],
			taken: "2026-01-01",
		});
		expect(first.ok).toBe(false);
		expect(summary(first)).toEqual(expected);
		const reversed = Object.fromEntries(Object.entries(models).reverse());
		const second = await check(reversed, {
			known: [OPUS5, HAIKU, SONNET],
			taken: "2026-01-01",
		});
		expect(second).toEqual(first);
		const sorted = [...first.findings].sort((a, b) =>
			a.model === b.model
				? a.reason < b.reason
					? -1
					: a.reason > b.reason
						? 1
						: 0
				: a.model < b.model
					? -1
					: 1,
		);
		expect(first.findings).toEqual(sorted);
	});

	test("every finding's reason starts with its code and a colon, then says something", async () => {
		const result = await check(withRetiring(SONNET, "2027-01-01"), {
			known: KNOWN_WITH_NEXT,
		});
		expect(result.findings.length).toBeGreaterThan(0);
		for (const f of result.findings) expect(f.reason).toMatch(/^[a-z_]+: \S/);
	});
});

describe("6. keyless: no network, no model", () => {
	test("the module imports no adapter, no SDK and no network module, and calls no fetch", async () => {
		await load();
		const source = readFileSync(
			join(import.meta.dirname, "../../../src/ops/model_lifecycle.ts"),
			"utf8",
		);
		const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map(
			(m) => m[1] ?? "",
		);
		for (const spec of imports) {
			expect(spec).not.toMatch(/adapters\//);
			expect(spec).not.toMatch(/^@anthropic|anthropic/);
			expect(spec).not.toMatch(
				/^node:(?:http|https|net|tls|dns|child_process)$/,
			);
		}
		expect(source).not.toMatch(/\bfetch\s*\(/);
		expect(source).not.toMatch(/\bimport\s*\(/);
		expect(source).not.toMatch(/process\.env/);
	});
});
