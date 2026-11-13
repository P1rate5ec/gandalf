// Retention never runs by itself (wave 1): the age purge is reachable only from the
// `pnpm retention:purge` command, never from a schedule, start-up or another command.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const AGE_PURGE_IMPORT =
	/services\/retention_age(\.js)?["']|\.\/retention_age(\.js)?["']/;

function tsFiles(root: string): string[] {
	return readdirSync(root, { recursive: true, encoding: "utf8" })
		.filter((rel) => rel.endsWith(".ts"))
		.map((rel) => join(root, rel));
}

test("only the retention:purge command imports the age purge", () => {
	const files = tsFiles("src");
	expect(files.length).toBeGreaterThan(0);
	const importers = files
		.filter((file) => AGE_PURGE_IMPORT.test(readFileSync(file, "utf8")))
		.sort();
	expect(importers).toEqual(["src/cli/retention_purge.ts"]);
});
