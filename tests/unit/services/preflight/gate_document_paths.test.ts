// Review DR2-18: the gate line says "only records changed since" for paths on
// GATE_DOCUMENT_PATHS. That is true only while nothing the gate runs reads such a path: a
// test that reads a document fails when the document changes, and the line would still say the
// gate stands. This scans the trees the gate executes (tests, src, scripts, evals, the CI
// workflow and the root configuration) for path literals under docs/, knowledge/ and stages/
// in code (comment lines are skipped), and fails if any of them counts as a document. When a
// test starts to read a document, add the path to GATE_READ_PATHS beside the allow-list (or
// keep the path off the allow-list). The gate record itself is the one exception.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
	GATE_READ_PATHS,
	isDocumentPath,
} from "../../../../src/services/preflight/checks_gate.js";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const TREES = ["tests", "src", "scripts", "evals", ".github"];
const ROOT_FILES = [
	"package.json",
	"vitest.config.ts",
	"vitest.pg.config.ts",
	"biome.json",
	"tsconfig.json",
	"drizzle.config.ts",
];
/** The record the line is about: written by the gate, read by this command, never by a test. */
const THE_RECORD = "docs/status/gate_runs.jsonl";
/** The gate line's own tests and source: their literals are sample paths for the rule itself. */
const OWN = new Set([
	"src/services/preflight/checks_gate.ts",
	"tests/unit/services/preflight/checks_gate.test.ts",
	"tests/unit/services/preflight/gate_document_paths.test.ts",
	"tests/integration/cli/preflight_git.test.ts",
	"tests/integration/cli/preflight_gate.test.ts",
]);
/**
 * Files that name a document path without the gate reading it (added 2026-11-30, lanes up-gate
 * and up-docs): each reason says why. Anything else that names a document still fails below.
 */
const NAMES_ONLY: Readonly<Record<string, string>> = {
	"scripts/gen_state.ts":
		"run by pnpm state, never by pnpm check or CI; it writes STATE.md from the decisions",
	"tests/unit/scripts/check_fast.test.ts":
		"sample changed paths handed to the fast-gate planner; the test reads no document",
};
const PATH_LITERAL = /(?:docs|knowledge|stages)\/[A-Za-z0-9_.*/-]+/g;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#)/;

function files(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		if (name === "node_modules") continue;
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...files(path));
		else if (/\.(?:ts|tsx|js|mjs|json|ya?ml|sh)$/.test(name)) out.push(path);
	}
	return out;
}

/** Every path literal under docs/, knowledge/ or stages/ in a code line: [file, path]. */
function literals(): [string, string][] {
	const found: [string, string][] = [];
	const all = [
		...TREES.flatMap((tree) => files(join(ROOT, tree))),
		...ROOT_FILES.map((name) => join(ROOT, name)),
	];
	for (const file of all) {
		const name = relative(ROOT, file);
		if (OWN.has(name) || name in NAMES_ONLY) continue;
		for (const line of readFileSync(file, "utf8").split("\n")) {
			if (COMMENT_LINE.test(line)) continue;
			for (const match of line.matchAll(PATH_LITERAL))
				found.push([name, match[0].replace(/[.,]+$/, "")]);
		}
	}
	return found;
}

describe("no path the gate's code names is a document", () => {
	const found = literals();
	test("the scan found the reads it is known to find", () => {
		const paths = found.map(([, path]) => path);
		expect(paths).toContain("docs/decisions/open_questions.md");
		expect(paths).toContain("docs/architecture.md");
		expect(found.length).toBeGreaterThan(10);
	});
	test("none of them counts as a document (the gate record aside)", () => {
		const documents = found.filter(
			([, path]) => path !== THE_RECORD && isDocumentPath(path),
		);
		expect(documents).toEqual([]);
	});
	test("the known reads are on the list kept beside the allow-list", () => {
		for (const path of [
			"docs/decisions/open_questions.md",
			"docs/architecture.md",
			"docs/superpowers/specs/2026-11-15-eval-harness.md",
			"docs/superpowers/plans/2026-11-14-automation-functions-plan.md",
		])
			expect(
				GATE_READ_PATHS.some((entry) =>
					entry.endsWith("/") ? path.startsWith(entry) : path === entry,
				),
			).toBe(true);
	});
});
