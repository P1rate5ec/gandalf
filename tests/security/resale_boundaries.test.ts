// The resale desk knows what was paid and how far the owner would go: it is owner code, and no
// public root reaches it through any chain of imports.
import { afterEach, expect, test } from "vitest";
import { checkImportBoundaries } from "../../scripts/check_import_boundaries.js";
import {
	isOwnerPath,
	PACKAGE_ALLOW_LIST,
} from "../../scripts/import_boundaries/rules.js";
import { makeProject, removeProjects } from "../support/boundary_project.js";

afterEach(removeProjects);
const LEAF = "export const x = 1;\n";

test("its services, photo store and describer are owner folders; the describer alone may use the SDK", () => {
	for (const path of [
		"services/resale/stock.ts",
		"adapters/photo_store/fs.ts",
		"adapters/stock_describer/anthropic.ts",
	])
		expect(isOwnerPath(path)).toBe(true);
	expect(PACKAGE_ALLOW_LIST["adapters/stock_describer"]).toEqual([
		"@anthropic-ai/sdk",
	]);
	expect(PACKAGE_ALLOW_LIST["adapters/photo_store"]).toBeUndefined();
});

test("a public tool that reaches it through a shared service is refused", () => {
	const rules = checkImportBoundaries(
		makeProject({
			files: {
				"src/tools/public/t.ts": `import "../../services/catalog.js";\n`,
				"src/services/catalog.ts": `import "./resale/stock.js";\n`,
				"src/services/resale/stock.ts": LEAF,
			},
		}),
	).map((v) => v.rule);
	expect(rules).toContain("no-owner-from-public");
});
