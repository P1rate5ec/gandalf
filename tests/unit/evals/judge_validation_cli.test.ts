import { describe, expect, test } from "vitest";
import {
	main,
	parseArgs,
	parseVerdicts,
	runValidation,
} from "../../../src/cli/judge_validation.js";
import {
	type BinaryLabel,
	type BinaryVerdict,
	parseLabels,
	validateJudge,
} from "../../../src/evals/binary_judges.js";

/**
 * The keyless judge-validation command (src/cli/judge_validation.ts): it reads a label file (the
 * YAML format pinned in binary_judges.test.ts) and a verdicts file (a JSON array of a judge's
 * pass/fail answers, produced by a model run that is not in scope here) and says, per failure
 * mode, the dev and test confusion counts, the test TPR and TNR, and whether the judge may gate.
 *
 * Exit: 0 every mode named by --require may gate; 1 a required mode may not; 2 bad input (an
 * unreadable file, a parse error, an unknown mode in --require, or no --require at all: a gate
 * that requires nothing would pass on any judge). A mode not required is reported but never
 * changes the exit code. Every label and verdict below is synthetic, built in this
 * file, with reviewer-style labeller names and the split written out explicitly.
 */

type Split = "train" | "dev" | "test";

interface Fixture {
	labels: BinaryLabel[];
	verdicts: BinaryVerdict[];
}

/**
 * `pos` failed items and `neg` passing items of one mode in one split; the judge gets the first
 * `posRight` positives and the first `negRight` negatives right and the rest wrong.
 */
function population(
	prefix: string,
	split: Split,
	mode: string,
	pos: number,
	posRight: number,
	neg: number,
	negRight: number,
	labeller = "reviewer-a",
): Fixture {
	const labels: BinaryLabel[] = [];
	const verdicts: BinaryVerdict[] = [];
	for (let i = 0; i < pos; i++) {
		const item_id = `${prefix}_pos_${i}`;
		labels.push({ item_id, failure_mode: mode, failed: true, labeller, split });
		verdicts.push({ item_id, failure_mode: mode, failed: i < posRight });
	}
	for (let i = 0; i < neg; i++) {
		const item_id = `${prefix}_neg_${i}`;
		labels.push({
			item_id,
			failure_mode: mode,
			failed: false,
			labeller,
			split,
		});
		verdicts.push({ item_id, failure_mode: mode, failed: i >= negRight });
	}
	return { labels, verdicts };
}

const join = (...parts: Fixture[]): Fixture => ({
	labels: parts.flatMap((p) => p.labels),
	verdicts: parts.flatMap((p) => p.verdicts),
});

/** A label file with one YAML flow-map per label. */
function labelsYaml(labels: readonly BinaryLabel[]): string {
	if (labels.length === 0) return "version: 1\nlabels: []\n";
	return [
		"version: 1",
		"labels:",
		...labels.map(
			(l) =>
				`  - { item_id: ${l.item_id}, failure_mode: ${l.failure_mode}, failed: ${l.failed}, labeller: ${l.labeller}, split: ${l.split} }`,
		),
	].join("\n");
}

const verdictsJson = (verdicts: readonly unknown[]): string =>
	JSON.stringify(verdicts);

/** invented_facts: 18 of 20 right each way on test (exactly the 0.9 boundary), dev labelled too. */
const PASSING = join(
	population("if_te", "test", "invented_facts", 20, 18, 20, 18),
	population("if_dv", "dev", "invented_facts", 5, 4, 5, 5),
);
/** premature_success: half right each way on test. */
const FAILING = population(
	"ps_te",
	"test",
	"premature_success",
	20,
	10,
	20,
	10,
);
/** missed_emergency: only passing calls on test, so its TPR is null. */
const NO_POSITIVES = population(
	"me_te",
	"test",
	"missed_emergency",
	0,
	0,
	25,
	25,
);

const BASE = join(PASSING, FAILING, NO_POSITIVES);

function run(require: string[], fixture: Fixture = BASE) {
	return runValidation({
		labelsText: labelsYaml(fixture.labels),
		verdictsText: verdictsJson(fixture.verdicts),
		require,
	});
}

type Result = ReturnType<typeof runValidation>;

/**
 * What the report tests require: one mode, so the run is a gate and its report is complete. The
 * report's contents do not depend on which modes are required.
 */
const REPORT_REQUIRE = ["invented_facts"];

/** The line that refuses a run with no --require. */
const NO_REQUIRE = /a gate must name the failure modes it requires.*--require/i;

const modeOf = (result: Result, id: string) =>
	result.report.modes.find((m) => m.failure_mode === id);

/** The one line that reports a mode's gate decision. */
function lineOf(result: Result, id: string): string {
	const found = result.lines.filter(
		(l) => l.includes(id) && /may (not )?gate/.test(l),
	);
	expect(found, `one gate line for ${id}`).toHaveLength(1);
	return found[0] ?? "";
}

const verdictRow = (
	item_id: string,
	failed: boolean,
	mode = "invented_facts",
) => ({
	item_id,
	failure_mode: mode,
	failed,
});

describe("parseArgs", () => {
	test("reads --labels and --verdicts; --require defaults to none and --json to off", () => {
		expect(parseArgs(["--labels", "l.yaml", "--verdicts", "v.json"])).toEqual({
			labels: "l.yaml",
			verdicts: "v.json",
			require: [],
			json: false,
		});
	});

	test("--require takes a comma-separated list, and --json turns JSON output on", () => {
		expect(
			parseArgs([
				"--verdicts",
				"v.json",
				"--require",
				"invented_facts,premature_success",
				"--json",
				"--labels",
				"l.yaml",
			]),
		).toEqual({
			labels: "l.yaml",
			verdicts: "v.json",
			require: ["invented_facts", "premature_success"],
			json: true,
		});
	});

	test("an unknown flag throws", () => {
		expect(() =>
			parseArgs([
				"--labels",
				"l.yaml",
				"--verdicts",
				"v.json",
				"--min-tpr",
				"0.5",
			]),
		).toThrow();
	});

	test.each([
		[["--verdicts", "v.json"]],
		[["--labels", "l.yaml"]],
		[[]],
		[["--labels", "--verdicts", "v.json"]],
	])("a missing required flag or value throws (%j)", (argv) => {
		expect(() => parseArgs(argv)).toThrow();
	});
});

describe("parseVerdicts", () => {
	test("reads a strict array of verdicts, in order", () => {
		const rows = [
			verdictRow("call_001", true),
			verdictRow("call_002", false, "missed_emergency"),
		];
		expect(parseVerdicts(verdictsJson(rows))).toEqual(rows);
	});

	test("an empty array is no verdicts", () => {
		expect(parseVerdicts("[]")).toEqual([]);
	});

	test.each([
		["not JSON", "[{"],
		["not an array", JSON.stringify({ verdicts: [] })],
		[
			"an unknown mode",
			verdictsJson([verdictRow("call_001", true, "was_rude")]),
		],
		[
			"failed not a boolean",
			verdictsJson([
				{ item_id: "call_001", failure_mode: "invented_facts", failed: "yes" },
			]),
		],
		[
			"a missing field",
			verdictsJson([{ item_id: "call_001", failure_mode: "invented_facts" }]),
		],
		[
			"an extra field",
			verdictsJson([{ ...verdictRow("call_001", true), score: 5 }]),
		],
		["an empty item_id", verdictsJson([verdictRow("", true)])],
		[
			"a duplicate (item_id, failure_mode)",
			verdictsJson([
				verdictRow("call_001", true),
				verdictRow("call_001", true),
			]),
		],
	])("refuses %s", (_what, text) => {
		expect(() => parseVerdicts(text)).toThrow();
	});

	test("the same item under two modes is not a duplicate", () => {
		expect(
			parseVerdicts(
				verdictsJson([
					verdictRow("call_001", true),
					verdictRow("call_001", false, "premature_success"),
				]),
			),
		).toHaveLength(2);
	});
});

describe("runValidation: the report", () => {
	test("each mode's dev, test and gate are what validateJudge gives", () => {
		const result = run(REPORT_REQUIRE);
		for (const m of result.report.modes) {
			const v = validateJudge(BASE.labels, BASE.verdicts, m.failure_mode);
			expect(m.dev, m.failure_mode).toEqual(v.dev);
			expect(m.test, m.failure_mode).toEqual(v.test);
			expect(m.gate, m.failure_mode).toEqual(v.gate);
		}
	});

	test("modes come in FAILURE_MODES order, only those with at least one label", () => {
		// Written in the file in another order on purpose.
		const result = run(REPORT_REQUIRE, join(NO_POSITIVES, PASSING, FAILING));
		expect(result.report.modes.map((m) => m.failure_mode)).toEqual([
			"premature_success",
			"invented_facts",
			"missed_emergency",
		]);
	});

	test("a mode labelled only in train is reported, with no test counts and no gate", () => {
		const trainOnly = population(
			"uc_tr",
			"train",
			"unsafe_commit",
			30,
			30,
			30,
			30,
		);
		const m = modeOf(
			run(REPORT_REQUIRE, join(BASE, trainOnly)),
			"unsafe_commit",
		);
		expect(m).toBeDefined();
		expect(m?.test.n).toBe(0);
		expect(m?.gate.ok).toBe(false);
	});

	test("a passing mode is reported as may gate, with its test rates as percentages", () => {
		const result = run(REPORT_REQUIRE);
		expect(modeOf(result, "invented_facts")?.gate).toEqual({
			ok: true,
			reasons: [],
		});
		const line = lineOf(result, "invented_facts");
		expect(line).toContain("may gate");
		expect(line).not.toContain("may not gate");
		expect(line).toContain("90%");
		expect(line).not.toContain("n/a");
	});

	test("a failing mode is reported as may not gate, naming every reason", () => {
		const result = run(REPORT_REQUIRE);
		const gate = modeOf(result, "premature_success")?.gate;
		expect(gate?.ok).toBe(false);
		const line = lineOf(result, "premature_success");
		expect(line).toContain("may not gate");
		expect(line).toContain("50%");
		for (const reason of gate?.reasons ?? []) expect(line).toContain(reason);
	});

	test("a null rate is rendered n/a, never as a number", () => {
		const result = run(REPORT_REQUIRE);
		expect(modeOf(result, "missed_emergency")?.test.tpr).toBeNull();
		const line = lineOf(result, "missed_emergency");
		expect(line).toContain("n/a");
		expect(line).toContain("100%");
		expect(line).not.toContain("NaN");
		expect(line).not.toContain("null");
		expect(line).toContain("may not gate");
	});
});

describe("runValidation: the exit code", () => {
	test("0 when the required mode may gate", () => {
		expect(run(["invented_facts"]).exitCode).toBe(0);
	});

	test("1 when a required mode may not gate", () => {
		expect(run(["premature_success"]).exitCode).toBe(1);
	});

	test("1 when any one of several required modes may not gate", () => {
		expect(run(["invented_facts", "premature_success"]).exitCode).toBe(1);
	});

	test("a failing mode that is not required is reported but leaves the exit at 0", () => {
		const result = run(["invented_facts"]);
		expect(result.exitCode).toBe(0);
		expect(modeOf(result, "premature_success")?.gate.ok).toBe(false);
	});

	test("2 with nothing required: a gate must name the failure modes it requires", () => {
		const result = run([]);
		expect(result.exitCode).toBe(2);
		expect(result.lines.some((l) => NO_REQUIRE.test(l))).toBe(true);
	});

	test("2 with nothing required even when every labelled mode may gate", () => {
		const result = run([], PASSING);
		expect(
			modeOf(run(REPORT_REQUIRE, PASSING), "invented_facts")?.gate.ok,
		).toBe(true);
		expect(result.exitCode).toBe(2);
		expect(result.lines.some((l) => NO_REQUIRE.test(l))).toBe(true);
	});

	test("2 for an unknown mode in --require, naming it", () => {
		const result = run(["invented_facts", "was_rude"]);
		expect(result.exitCode).toBe(2);
		expect(result.lines.join("\n")).toContain("was_rude");
	});

	test("a required mode with no labels at all is never a pass", () => {
		expect(run(["ignored_correction"]).exitCode).not.toBe(0);
	});
});

describe("runValidation: train labels never touch the gate", () => {
	test("a perfect train split cannot rescue a failing required mode", () => {
		const train = population(
			"ps_tr",
			"train",
			"premature_success",
			200,
			200,
			200,
			200,
		);
		const without = run(["premature_success"]);
		const withTrain = run(["premature_success"], join(BASE, train));
		expect(withTrain.exitCode).toBe(1);
		expect(modeOf(withTrain, "premature_success")).toEqual(
			modeOf(without, "premature_success"),
		);
	});

	test("a poor train split does not sink a passing required mode", () => {
		const train = population("if_tr", "train", "invented_facts", 50, 0, 50, 0);
		const without = run(["invented_facts"]);
		const withTrain = run(["invented_facts"], join(BASE, train));
		expect(withTrain.exitCode).toBe(0);
		expect(modeOf(withTrain, "invented_facts")).toEqual(
			modeOf(without, "invented_facts"),
		);
	});
});

describe("runValidation: bad input is exit 2, never a throw", () => {
	const good = verdictsJson(BASE.verdicts);

	function expectRefused(
		input: { labelsText: string; verdictsText: string },
		mentions: RegExp,
	): void {
		let result: Result | undefined;
		expect(() => {
			result = runValidation({ ...input, require: ["invented_facts"] });
		}).not.toThrow();
		expect(result?.exitCode).toBe(2);
		expect(result?.report.modes).toEqual([]);
		expect(result?.lines.length).toBeGreaterThanOrEqual(1);
		expect(result?.lines.join("\n")).toMatch(mentions);
	}

	test.each([
		["unparseable YAML", "version: [\nlabels: {"],
		["an empty file", ""],
		["not a label file", "items:\n  - a\n"],
		[
			"a label of an unknown mode",
			"version: 1\nlabels:\n  - { item_id: c1, failure_mode: was_rude, failed: true, labeller: reviewer-a, split: test }",
		],
		[
			"a failed value that is not a boolean",
			'version: 1\nlabels:\n  - { item_id: c1, failure_mode: invented_facts, failed: "yes", labeller: reviewer-a, split: test }',
		],
	])("a malformed label file (%s)", (_what, labelsText) => {
		expectRefused({ labelsText, verdictsText: good }, /label/i);
	});

	test.each(["claude-judge", "gpt-4o", "scripted-labels"])(
		"a labeller named like a model or a script (%s)",
		(labeller) => {
			const labels = BASE.labels.map((l, i) =>
				i === 0 ? { ...l, labeller } : l,
			);
			expectRefused(
				{ labelsText: labelsYaml(labels), verdictsText: good },
				/labeller/i,
			);
		},
	);

	test("two labellers who disagree on one item", () => {
		const first = BASE.labels[0];
		if (first === undefined) throw new Error("fixture is empty");
		const labels = [
			...BASE.labels,
			{ ...first, labeller: "reviewer-b", failed: !first.failed },
		];
		expectRefused(
			{ labelsText: labelsYaml(labels), verdictsText: good },
			new RegExp(first.item_id),
		);
	});

	test("verdicts with a duplicate (item_id, failure_mode)", () => {
		const first = BASE.verdicts[0];
		if (first === undefined) throw new Error("fixture is empty");
		expectRefused(
			{
				labelsText: labelsYaml(BASE.labels),
				verdictsText: verdictsJson([...BASE.verdicts, first]),
			},
			new RegExp(first.item_id),
		);
	});

	test.each([
		["unparseable JSON", "[{"],
		["not an array", "{}"],
		[
			"an unknown mode",
			verdictsJson([verdictRow("if_te_pos_0", true, "was_rude")]),
		],
	])("a malformed verdicts file (%s)", (_what, verdictsText) => {
		expectRefused(
			{ labelsText: labelsYaml(BASE.labels), verdictsText },
			/verdict/i,
		);
	});
});

describe("main", () => {
	const LABELS = labelsYaml(BASE.labels);
	const VERDICTS = verdictsJson(BASE.verdicts);

	function io(files: Record<string, string>) {
		const read: string[] = [];
		const out: string[] = [];
		return {
			read,
			out,
			io: {
				readFile(path: string): string {
					read.push(path);
					const text = files[path];
					if (text === undefined)
						throw new Error(`ENOENT: no such file, open '${path}'`);
					return text;
				},
				out(line: string): void {
					out.push(line);
				},
			},
		};
	}

	const argv = (...extra: string[]) => [
		"--labels",
		"labels.yaml",
		"--verdicts",
		"verdicts.json",
		...extra,
	];

	test("reads both files through io, prints the lines and returns the exit code", () => {
		const t = io({ "labels.yaml": LABELS, "verdicts.json": VERDICTS });
		const expected = runValidation({
			labelsText: LABELS,
			verdictsText: VERDICTS,
			require: ["premature_success"],
		});
		const code = main(argv("--require", "premature_success"), t.io);
		expect(code).toBe(1);
		expect(t.read.sort()).toEqual(["labels.yaml", "verdicts.json"]);
		expect(t.out).toEqual(expected.lines);
	});

	test("returns 0 when every required mode may gate", () => {
		const t = io({ "labels.yaml": LABELS, "verdicts.json": VERDICTS });
		expect(main(argv("--require", "invented_facts"), t.io)).toBe(0);
	});

	test("--json prints exactly one parseable JSON document with the same modes", () => {
		const t = io({ "labels.yaml": LABELS, "verdicts.json": VERDICTS });
		const expected = runValidation({
			labelsText: LABELS,
			verdictsText: VERDICTS,
			require: ["invented_facts"],
		});
		const code = main(argv("--require", "invented_facts", "--json"), t.io);
		expect(code).toBe(expected.exitCode);
		const doc = JSON.parse(t.out.join("\n"));
		expect(doc.modes).toEqual(expected.report.modes);
		expect(
			doc.modes.map((m: { failure_mode: string }) => m.failure_mode),
		).toEqual(["premature_success", "invented_facts", "missed_emergency"]);
	});

	test("an unreadable file is exit 2, naming the path, and never a throw", () => {
		const t = io({ "verdicts.json": VERDICTS });
		let code: number | undefined;
		expect(() => {
			code = main(argv("--require", "invented_facts"), t.io);
		}).not.toThrow();
		expect(code).toBe(2);
		expect(t.out.join("\n")).toContain("labels.yaml");
	});

	test("no --require is exit 2, saying a gate must name the modes it requires", () => {
		const t = io({ "labels.yaml": LABELS, "verdicts.json": VERDICTS });
		let code: number | undefined;
		expect(() => {
			code = main(argv(), t.io);
		}).not.toThrow();
		expect(code).toBe(2);
		expect(t.out.some((l) => NO_REQUIRE.test(l))).toBe(true);
	});

	test("an unknown flag is exit 2, never a throw", () => {
		const t = io({ "labels.yaml": LABELS, "verdicts.json": VERDICTS });
		let code: number | undefined;
		expect(() => {
			code = main(argv("--bogus"), t.io);
		}).not.toThrow();
		expect(code).toBe(2);
	});

	test("the label file parsed by main is the same one parseLabels accepts", () => {
		// Guards the fixture: the CLI is tested against a file the real parser reads.
		expect(parseLabels(LABELS)).toEqual(BASE.labels);
	});
});
