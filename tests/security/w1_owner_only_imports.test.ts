import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOTS = ["src/receptionist", "src/tools/public"];
const OWNER_ONLY = /services\/negotiation_policy(\.js)?["']/;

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
});
