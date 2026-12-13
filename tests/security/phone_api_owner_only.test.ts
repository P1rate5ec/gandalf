import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { checkImportBoundaries } from "../../scripts/check_import_boundaries.js";
import { isOwnerPath } from "../../scripts/import_boundaries/rules.js";
import { makeProject } from "../support/boundary_project.js";
import { transitiveImporters } from "../support/import_graph.js";

/* The phone API is the owner's (invariant 1): no public file reaches it, and the check says so. */

const FOLDER = "src/owner/phone_api";
const FILES = readdirSync(FOLDER).filter((name) => name.endsWith(".ts"));
const SERVICES = [
	"src/services/owner/phone_pairing.ts",
	"src/services/owner/phone_reads.ts",
];
const PUBLIC =
	/^src\/(receptionist|tools\/public|http\/(brain|site|phone|carrier)|simulator|voice_loop|evals)\//;

describe("the phone API is reached from owner code only", () => {
	test("its folders are owner folders of the import-boundary check", () => {
		expect(isOwnerPath("owner/phone_api/app.ts")).toBe(true);
		expect(isOwnerPath("services/owner/phone_pairing.ts")).toBe(true);
	});

	test("no public code imports it through any chain", () => {
		for (const file of [...FILES.map((f) => `${FOLDER}/${f}`), ...SERVICES]) {
			const reached = [...transitiveImporters("src", file)].filter((path) =>
				PUBLIC.test(path),
			);
			expect(reached, file).toEqual([]);
		}
		expect(FILES.length).toBeGreaterThan(3);
	}, 240_000);

	test("a public file that imports it is a violation", () => {
		const found = checkImportBoundaries(
			makeProject({
				files: {
					"src/owner/phone_api/app.ts": "export const app = 1;\n",
					"src/receptionist/leak.ts":
						'import { app } from "../owner/phone_api/app.js";\nexport const x = app;\n',
				},
			}),
		);
		expect(found.map((v) => v.rule)).toContain("no-owner-from-public");
	});

	test("no file of it holds a pairing code or token in a log line, or a card field", () => {
		for (const file of FILES) {
			const text = readFileSync(`${FOLDER}/${file}`, "utf8");
			expect(/console\.|\.log\(/.test(text), file).toBe(false);
			expect(/\bcard_number\b|\bcvv\b|\bcvc\b/i.test(text), file).toBe(false);
		}
	});
});
