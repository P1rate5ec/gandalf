// Failing proof for scripts/check_fast.ts (`pnpm check:fast`). Every plan uses an
// exists stub and a stub for the tests `vitest related` would select (the third
// argument of planFastGate). These tests do not read git, spawn a tool or run vitest.
// Fast mode is used only when every changed path is a TypeScript file under src/,
// tests/ or scripts/ that still exists, or markdown that no test reads (outside the
// code and data roots below); every other change runs the full plan. A changed src/ or
// scripts/ file that no test would select also runs the full plan: tests run some
// sources as a child process or read them as text, which `related` cannot see.

import { describe, expect, test } from "vitest";
import {
	FULL_TRIGGERS,
	parseArgs,
	planFastGate,
} from "../../../scripts/check_fast.js";

type StepShape = {
	name?: string;
	cmd: string;
	args: readonly string[];
};

type TestsFor = (path: string) => readonly string[];

/** Every file has a test that `related` would select. */
const COVERED: TestsFor = () => ["tests/unit/covered.test.ts"];
/** No file has a test that `related` would select. */
const UNCOVERED: TestsFor = () => [];

const REQUIRED_TRIGGERS = [
	"package.json",
	"pnpm-lock.yaml",
	"vitest.config.ts",
	"tsconfig.json",
	"biome.json",
	".nvmrc",
	".github/workflows/",
	"tests/support/",
	"scripts/check_fast.ts",
] as const;

/** Exact trigger paths, plus paths under the directory triggers. */
const TRIGGER_PATHS = [
	...REQUIRED_TRIGGERS,
	".github/workflows/ci.yml",
	"tests/support/db.ts",
	"tests/support/nested/deep.ts",
] as const;

/** The same commands as `pnpm check`, in its order. */
const FULL_STEPS: readonly StepShape[] = [
	{ cmd: "biome", args: ["check", "."] },
	{ cmd: "tsc", args: ["--noEmit"] },
	{ cmd: "tsx", args: ["scripts/check_import_boundaries.ts"] },
	{ cmd: "vitest", args: ["run"] },
];

const TSC: StepShape = { cmd: "tsc", args: ["--noEmit"] };
const BOUNDARIES: StepShape = {
	cmd: "tsx",
	args: ["scripts/check_import_boundaries.ts"],
};
const SECURITY: StepShape = {
	name: "security",
	cmd: "vitest",
	args: ["run", "tests/security"],
};
const CORE: readonly StepShape[] = [TSC, BOUNDARIES, SECURITY];

function biome(files: readonly string[]): StepShape {
	return {
		cmd: "biome",
		args: ["check", "--no-errors-on-unmatched", ...files],
	};
}

function affected(files: readonly string[]): StepShape {
	return {
		name: "affected",
		cmd: "vitest",
		args: ["related", "--run", "--passWithNoTests", ...files],
	};
}

function fastSteps(
	lint: readonly string[],
	related: readonly string[],
): readonly StepShape[] {
	return [
		...(lint.length > 0 ? [biome(lint)] : []),
		...CORE,
		...(related.length > 0 ? [affected(related)] : []),
	];
}

function onlyExisting(live: readonly string[]): (path: string) => boolean {
	const liveSet = new Set(live);
	return (path) => liveSet.has(path);
}

function expectSteps(
	steps: readonly { name: string; cmd: string; args: readonly string[] }[],
	expected: readonly StepShape[],
): void {
	expect(
		steps.map((step, index) => {
			const want = expected[index];
			return want?.name === undefined
				? { cmd: step.cmd, args: step.args }
				: { name: step.name, cmd: step.cmd, args: step.args };
		}),
	).toEqual(
		expected.map((step) =>
			step.name === undefined
				? { cmd: step.cmd, args: [...step.args] }
				: { name: step.name, cmd: step.cmd, args: [...step.args] },
		),
	);
}

function expectArgsOmit(
	steps: readonly { args: readonly string[] }[],
	path: string,
): void {
	for (const step of steps) expect(step.args).not.toContain(path);
}

/**
 * The full plan, with a reason naming the path. The tests stub says every file is
 * covered, so full comes from the rule under test, not from a missing test.
 */
function expectFull(
	changed: readonly string[],
	namedPath: string,
	exists: (path: string) => boolean = () => false,
	testsFor: TestsFor = COVERED,
): void {
	const plan = planFastGate(changed, exists, testsFor);
	expect(plan.mode, plan.reason).toBe("full");
	expect(typeof plan.reason).toBe("string");
	expect(plan.reason).toContain(namedPath);
	expectSteps(plan.steps, FULL_STEPS);
	expectArgsOmit(plan.steps, namedPath);
}

function expectFast(
	changed: readonly string[],
	exists: (path: string) => boolean,
	lint: readonly string[],
	related: readonly string[],
	testsFor: TestsFor = COVERED,
): void {
	const plan = planFastGate(changed, exists, testsFor);
	expect(plan.mode, plan.reason).toBe("fast");
	expect(typeof plan.reason).toBe("string");
	expectSteps(plan.steps, fastSteps(lint, related));
}

describe("FULL_TRIGGERS", () => {
	test("includes every path that must force the full suite", () => {
		for (const trigger of REQUIRED_TRIGGERS) {
			expect(FULL_TRIGGERS).toContain(trigger);
		}
	});

	test.each(TRIGGER_PATHS)(
		"%s forces the full suite and names that path",
		(path) => {
			expectFull([path], path, () => true);
		},
	);

	test("a TypeScript path that only resembles a trigger stays on the fast plan", () => {
		expectFast(
			["scripts/check_faster.ts"],
			() => true,
			["scripts/check_faster.ts"],
			["scripts/check_faster.ts"],
		);
		expectFast(
			["tests/support-extra/x.ts"],
			() => true,
			["tests/support-extra/x.ts"],
			["tests/support-extra/x.ts"],
		);
	});
});

describe("full mode steps", () => {
	test("runs biome, tsc, the boundary check, then the whole suite", () => {
		expectFull(["package.json"], "package.json", () => true);
	});
});

describe("fast mode steps", () => {
	test("lints the changed TypeScript, then tsc, boundaries, security, and affected tests", () => {
		expectFast(
			[
				"src/z.ts",
				"src/a.ts",
				"src/a.ts",
				"docs/x.md",
				"scripts/helper.ts",
				"tests/unit/z.test.ts",
			],
			() => true,
			["scripts/helper.ts", "src/a.ts", "src/z.ts", "tests/unit/z.test.ts"],
			["scripts/helper.ts", "src/a.ts", "src/z.ts", "tests/unit/z.test.ts"],
		);
	});

	test("a docs-only change runs tsc, boundaries, and security", () => {
		expectFast(["docs/x.md"], () => true, [], []);
	});

	test("an empty change list runs tsc, boundaries, and security", () => {
		expectFast([], () => false, [], []);
	});
});

/**
 * TypeScript outside src/, tests/ and scripts/ is not where `related` looks for a
 * change (root configs, native/, config/), so it runs the full plan.
 */
const TS_OUTSIDE_CODE_ROOTS = [
	"config/tool.ts",
	"native/tool.ts",
	"evals/x.ts",
	"testdrive/x.ts",
	"references/x.ts",
	"drizzle.config.ts",
	"vitest.pg.config.ts",
	"srcdir/a.ts",
] as const;

/** Every file that is neither TypeScript nor markdown runs the full plan, wherever it is. */
const OTHER_FILES = [
	"config/business/business.yaml",
	"src/db/migrations/0019_x.sql",
	"tests/e2e/fixtures/a.yaml",
	"evals/scenarios/s.json",
	"references/emergency_lexicon.yaml",
	"src/App.tsx",
	"src/legacy.js",
	"config/sample.json",
	"config/sample.jsonc",
	"scripts/data.yaml",
	"scripts/legacy.js",
	"native/App.tsx",
	"native/mac_computer/main.swift",
	"testdrive/business.yaml",
	"config-extra/business.yaml",
	"docs/status/gate_runs.jsonl",
	"tsconfig.build.json",
	"nested/package.json",
	"package.json.bak",
	".nvmrc.bak",
	".github/workflows-extra/ci.yml",
	".gitignore",
	"Dockerfile",
] as const;

/**
 * Markdown that a test reads (or may read) as text. The roots, pinned:
 * src/, tests/, scripts/, config/, evals/, testdrive/, native/, docs/decisions/,
 * docs/superpowers/. Case is ignored, as for every other rule.
 */
const READ_MARKDOWN = [
	"src/README.md",
	"tests/guide.md",
	"scripts/README.md",
	"config/notes.md",
	"config/business/README.md",
	"evals/COVERAGE.md",
	"evals/notes.md",
	"testdrive/notes.md",
	"native/mac_computer/README.md",
	"docs/decisions/open_questions.md",
	"docs/superpowers/plans/2026-11-14-automation-functions-plan.md",
	"docs/superpowers/specs/2026-11-15-eval-harness.md",
	"DOCS/Decisions/open_questions.md",
	"Evals/COVERAGE.md",
] as const;

/** Markdown outside every root above: a doc nothing reads. */
const UNREAD_MARKDOWN = [
	"docs/x.md",
	"README.md",
	"docs/sessions/2026-11-29-topic.md",
	"docs/limitations.md",
	"docs/decisions-extra/x.md",
	"docs/superpowers-old/x.md",
	"knowledge/decisions.md",
	"references/notes.md",
	"stages/07_review/CONTEXT.md",
] as const;

describe("only TypeScript in the code roots and unread markdown stay fast", () => {
	test.each(["src/a.ts", "tests/unit/a.test.ts", "scripts/helper.ts"])(
		"%s stays fast",
		(path) => {
			expectFast([path], () => true, [path], [path]);
		},
	);

	test.each(TS_OUTSIDE_CODE_ROOTS)(
		"%s is TypeScript outside src/, tests/ and scripts/ and forces the full suite",
		(path) => {
			expectFull([path], path, () => true);
		},
	);

	test.each(OTHER_FILES)(
		"%s forces the full suite and names that path",
		(path) => {
			expectFull([path], path, () => true);
		},
	);

	test.each(OTHER_FILES)(
		"%s still forces the full suite when deleted",
		(path) => {
			expectFull([path], path);
		},
	);

	test("one data file beside TypeScript still forces the full suite", () => {
		const data = "config/business/business.yaml";
		expectFull(["src/a.ts", data], data, () => true);
	});

	test.each(READ_MARKDOWN)(
		"%s is markdown a test reads and forces the full suite, including when deleted",
		(path) => {
			expectFull([path], path, () => true);
			expectFull([path], path, () => false);
		},
	);

	test.each(UNREAD_MARKDOWN)(
		"%s stays fast, including when deleted",
		(path) => {
			expectFast([path], () => true, [], []);
			expectFast([path], () => false, [], []);
		},
	);

	test("read markdown beside TypeScript forces the full suite", () => {
		expectFull(
			["src/a.ts", "docs/x.md", "docs/decisions/open_questions.md"],
			"docs/decisions/open_questions.md",
			() => true,
		);
	});

	test("unread markdown beside TypeScript stays fast", () => {
		expectFast(
			["src/a.ts", "docs/x.md", "README.md"],
			() => true,
			["src/a.ts"],
			["src/a.ts"],
		);
	});
});

/**
 * Sources that tests run as a child process or read as text: `related` selects no
 * test for them, and `--passWithNoTests` would pass. The planner asks the third
 * argument which tests `related` would select, and runs full when the answer is none.
 */
const UNSELECTED_SOURCES = [
	"src/cli/migrate_cli.ts",
	"src/cli/sim.ts",
	"src/cli/retention_purge.ts",
	"src/services/new_folder/index.ts",
	"src/evals/report.ts",
	"scripts/helper.ts",
] as const;

describe("a changed source no test would select", () => {
	test.each(UNSELECTED_SOURCES)(
		"%s with no related test forces the full suite and names that path",
		(path) => {
			expectFull([path], path, () => true, UNCOVERED);
		},
	);

	test("one unselected source among covered ones forces the full suite", () => {
		const lonely = "src/cli/sim.ts";
		const testsFor: TestsFor = (path) =>
			path === lonely ? [] : ["tests/unit/a.test.ts"];
		expectFull(
			["src/a.ts", lonely, "scripts/helper.ts"],
			lonely,
			() => true,
			testsFor,
		);
	});

	test("the planner asks about each changed src/ and scripts/ file by its normalised path", () => {
		const asked: string[] = [];
		const testsFor: TestsFor = (path) => {
			asked.push(path);
			return ["tests/unit/a.test.ts"];
		};
		planFastGate(
			["./src/a.ts", "scripts/helper.ts", "docs/x.md"],
			() => true,
			testsFor,
		);
		expect(asked).toContain("src/a.ts");
		expect(asked).toContain("scripts/helper.ts");
		expect(asked).not.toContain("docs/x.md");
	});

	test("an answer that cannot be read fails closed", () => {
		const testsFor: TestsFor = () => {
			throw new Error("vitest list failed");
		};
		let rejected = false;
		let plan: ReturnType<typeof planFastGate> | undefined;
		try {
			plan = planFastGate(["src/a.ts"], () => true, testsFor);
		} catch {
			rejected = true;
		}
		if (rejected) return;
		expect(plan?.mode, plan?.reason).toBe("full");
		expectSteps(plan?.steps ?? [], FULL_STEPS);
	});
});

describe("deleted files", () => {
	test("a deleted file under src/ selects the full suite and is not a tool arg", () => {
		const path = "src/gone.ts";
		const plan = planFastGate([path], () => false, COVERED);
		expect(plan.mode).toBe("full");
		expectSteps(plan.steps, FULL_STEPS);
		expectArgsOmit(plan.steps, path);
	});

	test("a deleted src file forces the full suite beside a docs change", () => {
		const gone = "src/gone.ts";
		const plan = planFastGate(
			[gone, "docs/x.md"],
			onlyExisting(["docs/x.md"]),
			COVERED,
		);
		expect(plan.mode).toBe("full");
		expectSteps(plan.steps, FULL_STEPS);
		expectArgsOmit(plan.steps, gone);
		expectArgsOmit(plan.steps, "docs/x.md");
	});

	test("a deleted script file forces the full suite and is not a tool arg", () => {
		expectFull(["scripts/helper.ts"], "scripts/helper.ts");
	});

	test("a deleted test file forces the full suite and is not a tool arg", () => {
		const gone = "tests/unit/gone.test.ts";
		const live = "src/keep.ts";
		expectFull([gone, live], gone, onlyExisting([live]));
		expectFull([gone], gone);
	});

	test("a deleted file whose name only starts with src forces the full suite", () => {
		expectFull(["srcdir/gone.ts"], "srcdir/gone.ts");
	});
});

describe("fail closed on paths", () => {
	test.each([
		"../secret.ts",
		"src/../package.json",
		"foo/../../x.ts",
		"..",
		"/tmp/x.ts",
		"/src/a.ts",
	])("rejects %s", (path) => {
		expect(() => planFastGate([path], () => true, COVERED)).toThrow();
		expect(() =>
			planFastGate(["src/ok.ts", path], () => true, COVERED),
		).toThrow();
	});
});

describe("parseArgs", () => {
	test("defaults the base and leaves dry-run off", () => {
		expect(parseArgs([])).toEqual({
			base: "origin/k1/kernel",
			dryRun: false,
		});
	});

	test("reads --base and --dry-run", () => {
		expect(parseArgs(["--base", "main", "--dry-run"])).toEqual({
			base: "main",
			dryRun: true,
		});
	});

	test("--dry-run alone keeps the default base", () => {
		expect(parseArgs(["--dry-run"])).toEqual({
			base: "origin/k1/kernel",
			dryRun: true,
		});
	});

	test("--base alone leaves dry-run off", () => {
		expect(parseArgs(["--base", "main"])).toEqual({
			base: "main",
			dryRun: false,
		});
	});

	test("a missing --base value throws", () => {
		expect(() => parseArgs(["--base"])).toThrow();
	});

	test("an unknown flag throws", () => {
		expect(() => parseArgs(["--bogus"])).toThrow();
	});
});
