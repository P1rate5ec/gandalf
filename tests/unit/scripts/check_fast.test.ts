// Failing proof for scripts/check_fast.ts (`pnpm check:fast`). The module is
// absent on purpose: this file fails at import until it exists. Every plan
// uses an exists stub. These tests do not read git or spawn a tool.
// YAML, SQL, JSON, and other non-TypeScript data under src/, tests/, config/,
// evals/, and references/ is not in vitest's import graph, so it forces full.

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

function expectFull(
	changed: readonly string[],
	namedPath: string,
	exists: (path: string) => boolean = () => false,
): void {
	const plan = planFastGate(changed, exists);
	expect(plan.mode).toBe("full");
	expect(plan.reason).toContain(namedPath);
	expect(typeof plan.reason).toBe("string");
	expectSteps(plan.steps, FULL_STEPS);
	expectArgsOmit(plan.steps, namedPath);
}

function expectFast(
	changed: readonly string[],
	exists: (path: string) => boolean,
	lint: readonly string[],
	related: readonly string[],
): void {
	const plan = planFastGate(changed, exists);
	expect(plan.mode).toBe("fast");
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
			expectFull([path], path);
		},
	);

	test("a path that only resembles a trigger stays on the fast plan", () => {
		expectFast(
			["tsconfig.build.json"],
			() => true,
			["tsconfig.build.json"],
			[],
		);
		expectFast(
			["scripts/check_faster.ts"],
			() => true,
			["scripts/check_faster.ts"],
			["scripts/check_faster.ts"],
		);
		expectFast(
			["nested/package.json"],
			() => true,
			["nested/package.json"],
			[],
		);
		expectFast(["package.json.bak"], () => true, [], []);
		expectFast([".nvmrc.bak"], () => true, [], []);
		expectFast([".github/workflows-extra/ci.yml"], () => true, [], []);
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
		expectFull(["package.json"], "package.json");
	});
});

describe("fast mode steps", () => {
	test("lints matching files, then tsc, boundaries, security, and affected tests", () => {
		expectFast(
			[
				"src/z.ts",
				"src/a.ts",
				"src/a.ts",
				"scripts/legacy.js",
				"native/App.tsx",
				"docs/x.md",
				"native/tool.ts",
				"scripts/helper.ts",
				"tests/unit/z.test.ts",
			],
			() => true,
			[
				"native/tool.ts",
				"scripts/helper.ts",
				"scripts/legacy.js",
				"src/a.ts",
				"src/z.ts",
				"tests/unit/z.test.ts",
			],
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
 * These roots are not walked by vitest's import graph. A changed non-.ts,
 * non-.md file under one of them cannot be passed to `related`.
 */
const DATA_PATHS = [
	"config/business/business.yaml",
	"src/db/migrations/0019_x.sql",
	"tests/e2e/fixtures/a.yaml",
	"evals/scenarios/s.json",
	"references/emergency_lexicon.yaml",
	"src/App.tsx",
	"src/legacy.js",
	"config/sample.json",
	"config/sample.jsonc",
] as const;

const MARKDOWN_PATHS = [
	"src/README.md",
	"tests/guide.md",
	"config/notes.md",
	"evals/notes.md",
	"references/notes.md",
] as const;

describe("data files outside the import graph", () => {
	test.each(DATA_PATHS)(
		"%s forces the full suite and names that path",
		(path) => {
			expectFull([path], path, () => true);
		},
	);

	test.each(DATA_PATHS)(
		"%s still forces the full suite when deleted",
		(path) => {
			expectFull([path], path);
		},
	);

	test("one data file beside TypeScript still forces the full suite", () => {
		const data = "config/business/business.yaml";
		expectFull(["src/a.ts", data], data, () => true);
	});

	test.each(MARKDOWN_PATHS)("%s stays fast, including when deleted", (path) => {
		expectFast([path], () => true, [], []);
		expectFast([path], () => false, [], []);
	});

	test("markdown beside TypeScript stays fast", () => {
		expectFast(
			["src/a.ts", "src/README.md", "config/notes.md"],
			() => true,
			["src/a.ts"],
			["src/a.ts"],
		);
	});

	test("a TypeScript file under config stays fast", () => {
		expectFast(["config/tool.ts"], () => true, ["config/tool.ts"], []);
	});

	test("a data file outside those directories stays fast", () => {
		expectFast(["scripts/data.yaml"], () => true, [], []);
		expectFast(["native/App.tsx"], () => true, [], []);
		expectFast(["config-extra/business.yaml"], () => true, [], []);
	});
});

describe("deleted files", () => {
	test("a deleted file under src/ selects the full suite and is not a tool arg", () => {
		const path = "src/gone.ts";
		const plan = planFastGate([path], () => false);
		expect(plan.mode).toBe("full");
		expectSteps(plan.steps, FULL_STEPS);
		expectArgsOmit(plan.steps, path);
	});

	test("a deleted src file forces the full suite beside a docs change", () => {
		const gone = "src/gone.ts";
		const plan = planFastGate([gone, "docs/x.md"], onlyExisting(["docs/x.md"]));
		expect(plan.mode).toBe("full");
		expectSteps(plan.steps, FULL_STEPS);
		expectArgsOmit(plan.steps, gone);
		expectArgsOmit(plan.steps, "docs/x.md");
	});

	test("a deleted test file is left out and does not force the full suite", () => {
		const gone = "tests/unit/gone.test.ts";
		const live = "src/keep.ts";
		expectFast([gone, live], onlyExisting([live]), [live], [live]);
		const plan = planFastGate([gone], () => false);
		expect(plan.mode).toBe("fast");
		expectSteps(plan.steps, CORE);
		expectArgsOmit(plan.steps, gone);
	});

	test("a deleted script file is left out and is not related", () => {
		const gone = "scripts/helper.ts";
		const plan = planFastGate([gone], () => false);
		expect(plan.mode).toBe("fast");
		expectSteps(plan.steps, CORE);
		expectArgsOmit(plan.steps, gone);
	});

	test("a deleted file whose name only starts with src does not force full", () => {
		const gone = "srcdir/gone.ts";
		const plan = planFastGate([gone], () => false);
		expect(plan.mode).toBe("fast");
		expectSteps(plan.steps, CORE);
		expectArgsOmit(plan.steps, gone);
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
		expect(() => planFastGate([path], () => true)).toThrow();
		expect(() => planFastGate(["src/ok.ts", path], () => true)).toThrow();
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
