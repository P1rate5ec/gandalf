// Task 8 Part E (ledger lines 36 and 59, invariant 1), as re-ruled: the policy-activation
// service lives with the owner-only services at src/services/owner/negotiation_policy.ts.
// The owner-services rule lets only src/services/owner/, src/owner/, src/tools/owner/ and
// src/cli/ import it; public code and every other service may not (so no indirect chain).
// The database-package rule is not loosened for src/owner/.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	checkImportBoundaries,
	type Violation,
} from "../../scripts/check_import_boundaries.js";
import { transitiveImporters } from "../support/import_graph.js";

const POLICY = "src/services/owner/negotiation_policy.ts";
const RULE = "owner-services-only";
const ALLOWED = [
	"src/services/owner/",
	"src/owner/",
	"src/tools/owner/",
	"src/cli/",
];

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

/** Build a tiny project: { "src/a/b.ts": "import ..." } and check it. */
function check(files: Record<string, string>): Violation[] {
	const root = mkdtempSync(join(tmpdir(), "owner-boundary-"));
	roots.push(root);
	for (const [rel, content] of Object.entries(files)) {
		const abs = join(root, rel);
		mkdirSync(dirname(abs), { recursive: true });
		writeFileSync(abs, content);
	}
	return checkImportBoundaries(root);
}

/** The violations of a project where `importer` imports the activation service. */
function importing(importer: string): Violation[] {
	const rel = posix.relative(posix.dirname(importer), POLICY);
	const spec = (rel.startsWith(".") ? rel : `./${rel}`).replace(/\.ts$/, ".js");
	const v = check({
		[POLICY]: "export async function activateNegotiationPolicy() {}",
		[importer]: `import { activateNegotiationPolicy } from "${spec}";
export const f = activateNegotiationPolicy;
`,
	});
	return v.filter((x) => x.file === importer && x.imported === POLICY);
}

describe("the policy-activation service is behind the owner-services rule (Task 8 Part E)", () => {
	for (const importer of [
		"src/services/activation_shortcut.ts",
		"src/receptionist/policy_peek.ts",
		"src/tools/public/policy_tool.ts",
		"src/http/brain/policy_route.ts",
		"src/simulator/policy_seed.ts",
	]) {
		test(`an import of it from ${dirname(importer)} is a violation of ${RULE}`, () => {
			expect(importing(importer).map((x) => x.rule)).toContain(RULE);
		});
	}

	for (const importer of [
		"src/owner/endpoint.ts",
		"src/tools/owner/activate_tool.ts",
		"src/cli/policy_activate.ts",
		"src/services/owner/policy_review.ts",
	]) {
		test(`control: an import of it from ${dirname(importer)} is not a violation of ${RULE}`, () => {
			expect(importing(importer).map((x) => x.rule)).not.toContain(RULE);
		});
	}

	test("the database-package rule still stands: src/owner/ may not import drizzle-orm", () => {
		const v = check({
			"src/owner/endpoint.ts": `import { eq } from "drizzle-orm";
export const e = eq;
`,
		});
		expect(v.map((x) => [x.file, x.rule])).toContainEqual([
			"src/owner/endpoint.ts",
			"db-packages-only-in-db-and-services",
		]);
	});

	test("the real tree has no violation and no import chain to it from outside the owner side", () => {
		const real = checkImportBoundaries(process.cwd());
		expect(real.filter((x) => x.imported === POLICY)).toEqual([]);
		expect(real.filter((x) => x.rule === RULE)).toEqual([]);
		const outside = transitiveImporters("src", POLICY).filter(
			(file) => !ALLOWED.some((prefix) => file.startsWith(prefix)),
		);
		expect(outside).toEqual([]);
	});
});
