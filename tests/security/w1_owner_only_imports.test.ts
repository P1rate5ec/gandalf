import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { transitiveImporters } from "../support/import_graph.js";

const ROOTS = ["src/receptionist", "src/tools/public"];
// Task 8 Part E (re-ruled): the service moved to src/services/owner/; the old paths stay refused too.
const OWNER_ONLY =
	/(services\/owner|services|owner)\/negotiation_policy(\.js)?["']/;
const POLICY = "src/services/owner/negotiation_policy.ts";

function tsFiles(root: string): string[] {
	return readdirSync(root, { recursive: true, encoding: "utf8" })
		.filter((rel) => rel.endsWith(".ts"))
		.map((rel) => join(root, rel));
}

test("the public receptionist and public tools never import the owner-only policy activation service", () => {
	const files = ROOTS.flatMap(tsFiles);
	expect(files.length).toBeGreaterThan(0);
	const offenders = files.filter((file) =>
		OWNER_ONLY.test(readFileSync(file, "utf8")),
	);
	expect(offenders).toEqual([]);
	// Task 8 Part E (re-ruled): nor through any chain of imports.
	expect(
		transitiveImporters("src", POLICY).filter((file) =>
			ROOTS.some((root) => file.startsWith(`${root}/`)),
		),
	).toEqual([]);
});
