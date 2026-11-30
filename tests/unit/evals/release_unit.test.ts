import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import type { DemoBusiness } from "../../../src/evals/demo_business.js";
import { runHarness } from "../../../src/evals/harness.js";
import type {
	CallerModel,
	JudgeModel,
	Rubric,
} from "../../../src/evals/ports.js";
import {
	canonicalJson,
	type ReleaseUnit,
	type ReleaseUnitInput,
	releaseUnit,
} from "../../../src/evals/release_unit.js";
import { buildReport } from "../../../src/evals/report.js";

const COMMIT = "a".repeat(40);

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function baseInput(): ReleaseUnitInput {
	return {
		models: {
			receptionist: "recv-1",
			caller: "call-1",
			judge: "judge-1",
		},
		systemPrompt: "You are the receptionist. Café.",
		toolSpecs: [
			{ name: "book", description: "Book a visit" },
			{ name: "note", description: "Leave a note" },
		],
		businessConfig: "hours: 9-5\n",
		rubric: "be polite\n",
		commit: COMMIT,
		dirty: false,
	};
}

/**
 * id is the first 16 hex chars of sha256(canonicalJson of the unit without id).
 * Key order in this object is not part of the pin: canonicalJson sorts keys.
 * Prompt, config, and rubric are hashed as raw UTF-8 text, not as JSON strings.
 */
function expectedUnit(input: ReleaseUnitInput): ReleaseUnit {
	const withoutId = {
		models: { ...input.models },
		prompt_sha256: sha256(input.systemPrompt),
		tools_sha256: sha256(canonicalJson(input.toolSpecs)),
		business_config_sha256: sha256(input.businessConfig),
		rubric_sha256: sha256(input.rubric),
		commit: input.commit,
		dirty: input.dirty,
	};
	return {
		...withoutId,
		id: sha256(canonicalJson(withoutId)).slice(0, 16),
	};
}

describe("canonicalJson", () => {
	test("sorts object keys at every depth, keeps array order, and has no whitespace", () => {
		expect(
			canonicalJson({
				b: 1,
				a: { d: 2, c: [3, { f: 1, e: 2 }] },
			}),
		).toBe('{"a":{"c":[3,{"e":2,"f":1}],"d":2},"b":1}');
	});

	// Object undefined is dropped, as JSON.stringify does. Array holes are not pinned.
	test("drops undefined values in objects, including nested objects", () => {
		expect(
			canonicalJson({
				b: 1,
				a: undefined,
				c: { d: undefined, e: 2 },
			}),
		).toBe('{"b":1,"c":{"e":2}}');
	});

	test.each([
		["a function", () => 1],
		["a symbol", Symbol("s")],
		["a bigint", 1n],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["-Infinity", Number.NEGATIVE_INFINITY],
		["a nested function", { a: { b: () => 1 } }],
		["a nested symbol", { a: [Symbol("s")] }],
		["a nested bigint", { a: 1n }],
		["a nested NaN", { a: { b: Number.NaN } }],
		["a nested Infinity", [Number.POSITIVE_INFINITY]],
		["a nested -Infinity", { ok: Number.NEGATIVE_INFINITY }],
	])("%s throws", (_label, value) => {
		expect(() => canonicalJson(value)).toThrow();
	});
});

describe("releaseUnit", () => {
	test("hashes each input with sha256 and derives a stable 16-char id", () => {
		const input = baseInput();
		const unit = releaseUnit(input);
		expect(unit).toEqual(expectedUnit(input));
		expect(releaseUnit(baseInput())).toEqual(unit);
	});

	test.each([
		[
			"receptionist model",
			(input: ReleaseUnitInput) => {
				input.models.receptionist = "recv-2";
			},
		],
		[
			"caller model",
			(input: ReleaseUnitInput) => {
				input.models.caller = "call-2";
			},
		],
		[
			"judge model",
			(input: ReleaseUnitInput) => {
				input.models.judge = "judge-2";
			},
		],
		[
			"prompt byte",
			(input: ReleaseUnitInput) => {
				input.systemPrompt = "You are the receptionist. Cafe.";
			},
		],
		[
			"tool order",
			(input: ReleaseUnitInput) => {
				input.toolSpecs = [...input.toolSpecs].reverse();
			},
		],
		[
			"tool description",
			(input: ReleaseUnitInput) => {
				input.toolSpecs = [
					{ name: "book", description: "Book a job" },
					{ name: "note", description: "Leave a note" },
				];
			},
		],
		[
			"business config",
			(input: ReleaseUnitInput) => {
				input.businessConfig = "hours: 8-4\n";
			},
		],
		[
			"rubric",
			(input: ReleaseUnitInput) => {
				input.rubric = "be brief\n";
			},
		],
		[
			"commit",
			(input: ReleaseUnitInput) => {
				input.commit = "b".repeat(40);
			},
		],
		[
			"dirty flag",
			(input: ReleaseUnitInput) => {
				input.dirty = true;
			},
		],
	] as const)("a different %s is a different id", (_label, change) => {
		const before = releaseUnit(baseInput()).id;
		const input = baseInput();
		change(input);
		expect(releaseUnit(input).id).not.toBe(before);
	});

	test("the same tool content with a different key order keeps tools_sha256 and id", () => {
		const reordered: ReleaseUnitInput = {
			...baseInput(),
			toolSpecs: [
				{ description: "Book a visit", name: "book" },
				{ description: "Leave a note", name: "note" },
			],
		};
		const original = releaseUnit(baseInput());
		const unit = releaseUnit(reordered);
		expect(unit.tools_sha256).toBe(original.tools_sha256);
		expect(unit.tools_sha256).toBe(
			sha256(canonicalJson(baseInput().toolSpecs)),
		);
		expect(unit.id).toBe(original.id);
	});

	test("a different tool array order changes tools_sha256 and id", () => {
		const reversed: ReleaseUnitInput = {
			...baseInput(),
			toolSpecs: [...baseInput().toolSpecs].reverse(),
		};
		const original = releaseUnit(baseInput());
		const unit = releaseUnit(reversed);
		expect(unit.tools_sha256).not.toBe(original.tools_sha256);
		expect(unit.id).not.toBe(original.id);
	});

	test.each([
		["short", "abc"],
		["long", "a".repeat(41)],
		["uppercase", "A".repeat(40)],
		["non-hex", "g".repeat(40)],
		["empty", ""],
		["mixed case", `${"a".repeat(39)}A`],
	])("a %s commit throws", (_label, commit) => {
		expect(() => releaseUnit({ ...baseInput(), commit })).toThrow();
	});

	test.each(["receptionist", "caller", "judge"] as const)(
		"an empty %s model id throws",
		(role) => {
			const input = baseInput();
			input.models[role] = "";
			expect(() => releaseUnit(input)).toThrow();
		},
	);
});

function reportInput() {
	return {
		mode: "stand-in" as const,
		repeats: 1,
		base_seed: 1,
		thresholds: { min_pass_rate: 1 },
		generated_at: "2030-01-01T00:00:00.000Z",
		scenarios: [],
	};
}

// No scenarios, so caller, judge, demo, and rubric are never used. Stand-in only.
function harnessOptions(releaseUnitValue?: ReleaseUnit) {
	const caller: CallerModel = {
		nextTurn() {
			throw new Error("caller must not run when there are no scenarios");
		},
	};
	const judge: JudgeModel = {
		score() {
			throw new Error("judge must not run when there are no scenarios");
		},
	};
	return {
		mode: "stand-in" as const,
		scenarios: [],
		demo: {} as DemoBusiness,
		rubric: {} as Rubric,
		repeats: 1,
		base_seed: 1,
		thresholds: { min_pass_rate: 1 },
		caller: () => caller,
		judge: () => judge,
		now: () => new Date("2030-01-01T00:00:00.000Z"),
		...(releaseUnitValue === undefined
			? {}
			: { release_unit: releaseUnitValue }),
	};
}

describe("the report names the release unit", () => {
	test("buildReport copies release_unit from its input", () => {
		const unit = releaseUnit(baseInput());
		const report = buildReport({
			...reportInput(),
			release_unit: unit,
		});
		expect(report.release_unit).toEqual(unit);
	});

	test("buildReport leaves release_unit unset when it is omitted", () => {
		const report = buildReport(reportInput());
		expect(report.release_unit).toBeUndefined();
	});

	test("runHarness copies release_unit onto the report", async () => {
		const unit = releaseUnit(baseInput());
		const report = await runHarness(harnessOptions(unit));
		expect(report.release_unit).toEqual(unit);
	});

	test("runHarness leaves release_unit unset when it is omitted", async () => {
		const report = await runHarness(harnessOptions());
		expect(report.release_unit).toBeUndefined();
	});
});
