// Task 8 Part E (ledger lines 36 and 59, invariant 1): the policy-activation service
// lives behind the owner boundary at src/owner/negotiation_policy.ts. No public code,
// and nothing under src/services/ (so no indirect chain), may import it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	checkImportBoundaries,
	type Violation,
} from "../../scripts/check_import_boundaries.js";
import { transitiveImporters } from "../support/import_graph.js";

const POLICY = "src/owner/negotiation_policy.ts";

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

describe("the policy-activation service is behind the owner boundary (Task 8 Part E)", () => {
	const IMPORTERS = [
		"src/services/activation_shortcut.ts",
		"src/receptionist/policy_peek.ts",
		"src/tools/public/policy_tool.ts",
		"src/http/brain/policy_route.ts",
	];
	for (const importer of IMPORTERS) {
		test(`an import of src/owner/negotiation_policy.ts from ${dirname(importer)} is a violation`, () => {
			const up = "../".repeat(importer.split("/").length - 2);
			const v = check({
				[POLICY]: "export async function activateNegotiationPolicy() {}",
				[importer]: `import { activateNegotiationPolicy } from "${up}owner/negotiation_policy.js";
export const f = activateNegotiationPolicy;
`,
			});
			const hits = v.filter(
				(x) => x.file === importer && x.imported === POLICY,
			);
			expect(hits.length).toBeGreaterThan(0);
			if (!importer.startsWith("src/services/"))
				expect(hits.map((x) => x.rule)).toContain("no-owner-from-public");
		});
	}

	test("the real tree has no violation and no import chain to it from public code or services", () => {
		const real = checkImportBoundaries(process.cwd());
		expect(real.filter((x) => x.imported === POLICY)).toEqual([]);
		const reachable = transitiveImporters("src", POLICY).filter((file) =>
			[
				"src/services/",
				"src/receptionist/",
				"src/tools/public/",
				"src/http/brain/",
			].some((prefix) => file.startsWith(prefix)),
		);
		expect(reachable).toEqual([]);
	});
});
