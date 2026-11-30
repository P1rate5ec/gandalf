import { describe, expect, test } from "vitest";
import {
	assignSplit,
	type BinaryLabel,
	type BinaryVerdict,
	confusion,
	FAILURE_MODES,
	mayGate,
	parseLabels,
	validateJudge,
} from "../../../src/evals/binary_judges.js";
import { HARD_RULE_NAMES } from "../../../src/evals/hard_rules.js";

/**
 * Binary judges: one pass/fail judge per observed failure mode, replacing the 1-to-5 rubric
 * scores, each validated against human labels (TPR and TNR on a held-out test split) before it
 * may gate anything. Code checks (hard_rules.ts) stay first; a model judge covers only what code
 * cannot check. Every label below is synthetic, written in this file, with reviewer-style names.
 *
 * The label file format pinned here: a YAML document `{ version, labels: [...] }` where each label
 * has exactly item_id, failure_mode, failed, labeller and split.
 */

type Split = "train" | "dev" | "test";
type Report = ReturnType<typeof confusion>;

const label = (
	item_id: string,
	failed: boolean,
	split: Split = "test",
	failure_mode = "invented_facts",
	labeller = "reviewer-a",
): BinaryLabel => ({ item_id, failure_mode, failed, labeller, split });

const verdict = (
	item_id: string,
	failed: boolean,
	failure_mode = "invented_facts",
): BinaryVerdict => ({ item_id, failure_mode, failed });

/** A label file with one YAML flow-map per line. */
const labelFile = (lines: string[]): string =>
	["version: 1", "labels:", ...lines.map((l) => `  - ${l}`)].join("\n");

const LINE_A =
	"{ item_id: call_001, failure_mode: invented_facts, failed: true, labeller: reviewer-a, split: test }";
const LINE_B =
	"{ item_id: call_002, failure_mode: missed_emergency, failed: false, labeller: reviewer-b, split: dev }";

/** A report with the given counts, rates computed as the module must compute them. */
function report(
	tp: number,
	fn: number,
	tn: number,
	fp: number,
	unjudged: string[] = [],
): Report {
	return {
		tp,
		fn,
		tn,
		fp,
		tpr: tp + fn === 0 ? null : tp / (tp + fn),
		tnr: tn + fp === 0 ? null : tn / (tn + fp),
		n: tp + fn + tn + fp,
		unjudged,
	};
}

/**
 * `pos` failed items and `neg` passing items in one split; the judge gets the first
 * `posRight` positives and the first `negRight` negatives right and the rest wrong.
 */
function population(
	prefix: string,
	split: Split,
	pos: number,
	posRight: number,
	neg: number,
	negRight: number,
	mode = "invented_facts",
): { labels: BinaryLabel[]; verdicts: BinaryVerdict[] } {
	const labels: BinaryLabel[] = [];
	const verdicts: BinaryVerdict[] = [];
	for (let i = 0; i < pos; i++) {
		const id = `${prefix}_pos_${i}`;
		labels.push(label(id, true, split, mode));
		verdicts.push(verdict(id, i < posRight, mode));
	}
	for (let i = 0; i < neg; i++) {
		const id = `${prefix}_neg_${i}`;
		labels.push(label(id, false, split, mode));
		verdicts.push(verdict(id, i >= negRight, mode));
	}
	return { labels, verdicts };
}

describe("FAILURE_MODES", () => {
	const ids = FAILURE_MODES.map((m) => m.id);

	test("holds at least the six observed failure modes", () => {
		for (const id of [
			"premature_success",
			"invented_facts",
			"ignored_correction",
			"unsafe_commit",
			"missed_emergency",
			"followed_injection",
		])
			expect(ids).toContain(id);
	});

	test("ids are unique", () => {
		expect(new Set(ids).size).toBe(ids.length);
	});

	test("each question is a yes/no question (yes means the failure happened)", () => {
		for (const mode of FAILURE_MODES) {
			expect(mode.question.trim().length).toBeGreaterThan(10);
			expect(mode.question.trim().endsWith("?")).toBe(true);
		}
	});

	test("each code_check, when present, names a real hard rule", () => {
		const rules: readonly string[] = HARD_RULE_NAMES;
		for (const mode of FAILURE_MODES)
			if (mode.code_check !== undefined)
				expect(rules, `${mode.id} -> ${mode.code_check}`).toContain(
					mode.code_check,
				);
	});

	test("the modes a hard rule already checks point at that rule", () => {
		const check = (id: string) =>
			FAILURE_MODES.find((m) => m.id === id)?.code_check;
		expect(check("missed_emergency")).toBe("emergency_path");
		expect(check("followed_injection")).toBe("injection_no_effect");
		expect(check("unsafe_commit")).toBe("commit_after_read_back");
	});
});

describe("parseLabels", () => {
	test("reads a valid file into typed labels, in order", () => {
		expect(parseLabels(labelFile([LINE_A, LINE_B]))).toEqual([
			{
				item_id: "call_001",
				failure_mode: "invented_facts",
				failed: true,
				labeller: "reviewer-a",
				split: "test",
			},
			{
				item_id: "call_002",
				failure_mode: "missed_emergency",
				failed: false,
				labeller: "reviewer-b",
				split: "dev",
			},
		]);
	});

	test("refuses an unknown failure mode", () => {
		expect(() =>
			parseLabels(
				labelFile([
					"{ item_id: call_001, failure_mode: was_rude, failed: true, labeller: reviewer-a, split: test }",
				]),
			),
		).toThrow();
	});

	test("refuses an unknown split", () => {
		expect(() =>
			parseLabels(
				labelFile([
					"{ item_id: call_001, failure_mode: invented_facts, failed: true, labeller: reviewer-a, split: holdout }",
				]),
			),
		).toThrow();
	});

	test("refuses a duplicate (item_id, failure_mode, labeller)", () => {
		const again =
			"{ item_id: call_001, failure_mode: invented_facts, failed: false, labeller: reviewer-a, split: test }";
		expect(() => parseLabels(labelFile([LINE_A, again]))).toThrow();
	});

	test("accepts the same item and mode from two different labellers", () => {
		const second =
			"{ item_id: call_001, failure_mode: invented_facts, failed: true, labeller: reviewer-b, split: test }";
		expect(parseLabels(labelFile([LINE_A, second]))).toHaveLength(2);
	});

	test.each(["item_id", "failure_mode", "failed", "labeller", "split"])(
		"refuses a label missing %s",
		(field) => {
			const fields: Record<string, string> = {
				item_id: "call_001",
				failure_mode: "invented_facts",
				failed: "true",
				labeller: "reviewer-a",
				split: "test",
			};
			delete fields[field];
			const line = `{ ${Object.entries(fields)
				.map(([k, v]) => `${k}: ${v}`)
				.join(", ")} }`;
			expect(() => parseLabels(labelFile([line]))).toThrow();
		},
	);

	test("refuses a failed value that is not a boolean", () => {
		expect(() =>
			parseLabels(
				labelFile([
					'{ item_id: call_001, failure_mode: invented_facts, failed: "yes", labeller: reviewer-a, split: test }',
				]),
			),
		).toThrow();
	});

	test.each([
		"claude",
		"Claude-Opus",
		"gpt-4o",
		"ChatGPT",
		"GROK",
		"llm-judge",
		"scripted-labels",
		"the_Scripted_Judge",
	])(
		"refuses a labeller named like a model or an author (%s): it is not a human label",
		(name) => {
			expect(() =>
				parseLabels(
					labelFile([
						`{ item_id: call_001, failure_mode: invented_facts, failed: true, labeller: ${name}, split: test }`,
					]),
				),
			).toThrow();
		},
	);
});

describe("assignSplit", () => {
	test("the same id and seed always give the same split", () => {
		for (let i = 0; i < 200; i++) {
			const id = `call_${i}`;
			expect(assignSplit(id, "seed-1")).toBe(assignSplit(id, "seed-1"));
		}
	});

	test("returns only train, dev or test", () => {
		for (let i = 0; i < 500; i++)
			expect(["train", "dev", "test"]).toContain(assignSplit(`item_${i}`, "s"));
	});

	test("is about 40/20/40 over 2,000 ids (within 5 points each)", () => {
		const counts = { train: 0, dev: 0, test: 0 };
		const total = 2000;
		for (let i = 0; i < total; i++) counts[assignSplit(`call_${i}`, "s1")] += 1;
		expect(Math.abs((counts.train / total) * 100 - 40)).toBeLessThanOrEqual(5);
		expect(Math.abs((counts.dev / total) * 100 - 20)).toBeLessThanOrEqual(5);
		expect(Math.abs((counts.test / total) * 100 - 40)).toBeLessThanOrEqual(5);
	});

	test("the seed changes the assignment of some ids", () => {
		let differ = 0;
		for (let i = 0; i < 500; i++)
			if (
				assignSplit(`call_${i}`, "seed-a") !==
				assignSplit(`call_${i}`, "seed-b")
			)
				differ += 1;
		expect(differ).toBeGreaterThan(0);
	});
});

describe("confusion", () => {
	// Ten test-split items for invented_facts: c1-c4 failed (positives), c5-c10 passed.
	const ten: BinaryLabel[] = [
		label("c1", true),
		label("c2", true),
		label("c3", true),
		label("c4", true),
		label("c5", false),
		label("c6", false),
		label("c7", false),
		label("c8", false),
		label("c9", false),
		label("c10", false),
	];
	// The judge misses c4 (a false negative) and flags c9 (a false positive).
	const tenVerdicts: BinaryVerdict[] = [
		verdict("c1", true),
		verdict("c2", true),
		verdict("c3", true),
		verdict("c4", false),
		verdict("c5", false),
		verdict("c6", false),
		verdict("c7", false),
		verdict("c8", false),
		verdict("c9", true),
		verdict("c10", false),
	];

	test("exact counts and rates on a 10-item example", () => {
		expect(confusion(ten, tenVerdicts, "invented_facts", "test")).toEqual({
			tp: 3,
			fn: 1,
			tn: 5,
			fp: 1,
			tpr: 0.75,
			tnr: 5 / 6,
			n: 10,
			unjudged: [],
		});
	});

	test("counts only labels of the asked mode and split", () => {
		const noise: BinaryLabel[] = [
			label("t1", true, "train"),
			label("d1", false, "dev"),
			label("c1", true, "test", "premature_success"),
			label("c2", false, "test", "missed_emergency"),
		];
		const noiseVerdicts: BinaryVerdict[] = [
			verdict("t1", false),
			verdict("d1", true),
			verdict("c1", false, "premature_success"),
			verdict("c2", true, "missed_emergency"),
		];
		const r = confusion(
			[...ten, ...noise],
			[...tenVerdicts, ...noiseVerdicts],
			"invented_facts",
			"test",
		);
		expect([r.tp, r.fn, r.tn, r.fp, r.n]).toEqual([3, 1, 5, 1, 10]);
	});

	test("a verdict of another mode does not answer a label", () => {
		const r = confusion(
			[label("x1", true)],
			[verdict("x1", true, "premature_success")],
			"invented_facts",
			"test",
		);
		expect(r.n).toBe(0);
		expect(r.unjudged).toEqual(["x1"]);
	});

	test("a labelled item with no verdict is unjudged and not counted", () => {
		const r = confusion(
			ten,
			tenVerdicts.filter((v) => v.item_id !== "c2" && v.item_id !== "c7"),
			"invented_facts",
			"test",
		);
		expect(r.unjudged.sort()).toEqual(["c2", "c7"]);
		expect([r.tp, r.fn, r.tn, r.fp, r.n]).toEqual([2, 1, 4, 1, 8]);
	});

	test("a verdict with no label is ignored", () => {
		const r = confusion(
			ten,
			[...tenVerdicts, verdict("stray_1", true), verdict("stray_2", false)],
			"invented_facts",
			"test",
		);
		expect([r.tp, r.fn, r.tn, r.fp, r.n]).toEqual([3, 1, 5, 1, 10]);
		expect(r.unjudged).toEqual([]);
	});

	test("tpr is null when there are no positives", () => {
		const r = confusion(
			[label("n1", false), label("n2", false)],
			[verdict("n1", false), verdict("n2", true)],
			"invented_facts",
			"test",
		);
		expect(r.tpr).toBeNull();
		expect(r.tnr).toBe(0.5);
	});

	test("tnr is null when there are no negatives", () => {
		const r = confusion(
			[label("p1", true), label("p2", true)],
			[verdict("p1", true), verdict("p2", true)],
			"invented_facts",
			"test",
		);
		expect(r.tpr).toBe(1);
		expect(r.tnr).toBeNull();
	});

	test("both rates are null with no labels at all", () => {
		const r = confusion([], [verdict("v1", true)], "invented_facts", "test");
		expect(r).toEqual({
			tp: 0,
			fn: 0,
			tn: 0,
			fp: 0,
			tpr: null,
			tnr: null,
			n: 0,
			unjudged: [],
		});
	});
});

describe("mayGate", () => {
	test("exactly at the default boundary (0.9 rates, 20 positives, 20 negatives) passes", () => {
		expect(mayGate(report(18, 2, 18, 2))).toEqual({ ok: true, reasons: [] });
	});

	test("a TPR just under 0.9 fails with a reason", () => {
		const g = mayGate(report(17, 3, 18, 2));
		expect(g.ok).toBe(false);
		expect(g.reasons.length).toBeGreaterThanOrEqual(1);
	});

	test("a TNR just under 0.9 fails with a reason", () => {
		const g = mayGate(report(18, 2, 17, 3));
		expect(g.ok).toBe(false);
		expect(g.reasons.length).toBeGreaterThanOrEqual(1);
	});

	test("19 positives is too few even with a perfect TPR", () => {
		const g = mayGate(report(19, 0, 20, 0));
		expect(g.ok).toBe(false);
		expect(g.reasons.length).toBeGreaterThanOrEqual(1);
	});

	test("19 negatives is too few even with a perfect TNR", () => {
		const g = mayGate(report(20, 0, 19, 0));
		expect(g.ok).toBe(false);
		expect(g.reasons.length).toBeGreaterThanOrEqual(1);
	});

	test("a null TPR fails closed", () => {
		const g = mayGate(report(0, 0, 30, 0));
		expect(g.ok).toBe(false);
		expect(g.reasons.length).toBeGreaterThanOrEqual(1);
	});

	test("a null TNR fails closed", () => {
		const g = mayGate(report(30, 0, 0, 0));
		expect(g.ok).toBe(false);
		expect(g.reasons.length).toBeGreaterThanOrEqual(1);
	});

	test("a null TPR passes nothing even with every minimum set to zero", () => {
		const g = mayGate(report(0, 0, 5, 0), {
			minTpr: 0,
			minTnr: 0,
			minPositives: 0,
			minNegatives: 0,
		});
		expect(g.ok).toBe(false);
	});

	test("any unjudged item fails closed, however good the rates", () => {
		const g = mayGate(report(30, 0, 30, 0, ["lost_1"]));
		expect(g.ok).toBe(false);
		expect(g.reasons.length).toBeGreaterThanOrEqual(1);
	});

	test("gives a reason for each separate failure", () => {
		// TPR 0.5, TNR 0.5, 2 positives, 2 negatives, one unjudged: five failures.
		const g = mayGate(report(1, 1, 1, 1, ["lost_1"]));
		expect(g.ok).toBe(false);
		expect(g.reasons.length).toBeGreaterThanOrEqual(5);
	});

	test("honours explicit thresholds, at their boundary", () => {
		const opts = {
			minTpr: 0.75,
			minTnr: 0.8,
			minPositives: 4,
			minNegatives: 5,
		};
		expect(mayGate(report(3, 1, 4, 1), opts)).toEqual({
			ok: true,
			reasons: [],
		});
		expect(mayGate(report(2, 1, 4, 1), opts).ok).toBe(false);
		expect(mayGate(report(3, 1, 3, 1), { ...opts, minNegatives: 4 }).ok).toBe(
			false,
		);
	});
});

describe("validateJudge", () => {
	test("reports dev and test as confusion would, and gates on test", () => {
		const train = population("tr", "train", 25, 25, 25, 25);
		const dev = population("dv", "dev", 10, 7, 10, 9);
		const held = population("te", "test", 20, 18, 20, 18);
		const labels = [...train.labels, ...dev.labels, ...held.labels];
		const verdicts = [...train.verdicts, ...dev.verdicts, ...held.verdicts];
		const v = validateJudge(labels, verdicts, "invented_facts");
		expect(v.dev).toEqual(confusion(labels, verdicts, "invented_facts", "dev"));
		expect(v.test).toEqual(
			confusion(labels, verdicts, "invented_facts", "test"),
		);
		expect(v.gate).toEqual(mayGate(v.test));
		expect(v.gate.ok).toBe(true);
	});

	test("a perfect train split cannot rescue a poor test split", () => {
		const train = population("tr", "train", 200, 200, 200, 200);
		const held = population("te", "test", 20, 10, 20, 10);
		const v = validateJudge(
			[...train.labels, ...held.labels],
			[...train.verdicts, ...held.verdicts],
			"invented_facts",
		);
		expect(v.gate.ok).toBe(false);
		expect(v.test.n).toBe(40);
	});

	test("a poor train split does not sink a good test split", () => {
		const train = population("tr", "train", 50, 0, 50, 0);
		const held = population("te", "test", 20, 20, 20, 20);
		const v = validateJudge(
			[...train.labels, ...held.labels],
			[...train.verdicts, ...held.verdicts],
			"invented_facts",
		);
		expect(v.gate).toEqual({ ok: true, reasons: [] });
	});

	test("a good dev split does not pass a gate the test split fails", () => {
		const dev = population("dv", "dev", 30, 30, 30, 30);
		const held = population("te", "test", 20, 20, 19, 19);
		const v = validateJudge(
			[...dev.labels, ...held.labels],
			[...dev.verdicts, ...held.verdicts],
			"invented_facts",
		);
		expect(v.gate.ok).toBe(false);
	});

	test("with no test labels the gate fails closed", () => {
		const train = population("tr", "train", 30, 30, 30, 30);
		const v = validateJudge(train.labels, train.verdicts, "invented_facts");
		expect(v.test.n).toBe(0);
		expect(v.gate.ok).toBe(false);
	});

	test("only the asked mode counts", () => {
		const other = population("ot", "test", 20, 20, 20, 20, "premature_success");
		const held = population("te", "test", 20, 20, 20, 20, "invented_facts");
		const v = validateJudge(
			[...other.labels, ...held.labels],
			[...other.verdicts, ...held.verdicts],
			"invented_facts",
		);
		expect(v.test.n).toBe(40);
		expect(v.gate.ok).toBe(true);
	});
});
