import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { describe, expect, test } from "vitest";
import { extractModuleSpecifiers } from "../../scripts/check_import_boundaries.js";
import {
	isOwnerPath,
	OWNER_FOLDERS,
} from "../../scripts/import_boundaries/rules.js";
import { transitiveImporters } from "../support/import_graph.js";

/*
 * Lane quotes (D-166). The customer's estimate link is the public world: it reads one version of
 * one estimate through src/services/quotes and writes only an answer row. The builder, templates,
 * the drafting help and the settling of answers are the owner's (invariant 1).
 */

const PUBLIC =
	/^src\/(receptionist|tools\/public|http\/(brain|site|phone|carrier)|simulator|voice_loop|evals)\//;

const OWNER_FILES = [
	"src/services/office/quote_builder.ts",
	"src/services/office/quote_templates.ts",
	"src/services/office/quote_draft.ts",
	"src/services/office/quote_answers.ts",
	"src/services/office/quote_links.ts",
	"src/owner/phone_api/routes_quotes.ts",
	"src/owner/estimate_drafter.ts",
	...readdirSync("src/adapters/estimate_drafter").map(
		(f) => `src/adapters/estimate_drafter/${f}`,
	),
];

/** Every src file a file reaches through relative imports. */
function closure(start: string): Set<string> {
	const seen = new Set<string>();
	const queue = [start];
	for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
		if (seen.has(file)) continue;
		seen.add(file);
		for (const spec of extractModuleSpecifiers(readFileSync(file, "utf8")))
			if (spec.startsWith("."))
				queue.push(
					posix
						.normalize(posix.join(posix.dirname(file), spec))
						.replace(/\.(js|mjs|cjs)$/, ".ts"),
				);
	}
	return seen;
}

describe("estimate quotes: two worlds", () => {
	test("the drafting help is an owner folder; the shared quote services are not", () => {
		expect(OWNER_FOLDERS).toContain("adapters/estimate_drafter");
		expect(isOwnerPath("adapters/estimate_drafter/anthropic.ts")).toBe(true);
		expect(isOwnerPath("services/quotes/answers.ts")).toBe(false);
	});

	test("no public code reaches the owner's quote code through any chain", () => {
		for (const file of OWNER_FILES) {
			const reached = transitiveImporters("src", file).filter((path) =>
				PUBLIC.test(path),
			);
			expect(reached, file).toEqual([]);
		}
	}, 240_000);

	test("the link page reaches nothing of the owner's world", () => {
		const reached = [...closure("src/http/site/routes_estimate_link.ts")]
			.map((f) => f.replace(/^src\//, ""))
			.filter((f) => isOwnerPath(f));
		expect(reached).toEqual([]);
		for (const f of closure("src/services/quotes/answers.ts"))
			expect(f.startsWith("src/services/office/"), f).toBe(false);
	});

	test("only the site's app wires the link page", () => {
		expect(
			transitiveImporters(
				"src",
				"src/http/site/routes_estimate_link.ts",
			).filter(
				(f) => !f.startsWith("src/http/site/") && !f.startsWith("src/cli/"),
			),
		).toEqual([]);
	});

	test("the site writes answers only, never the estimate itself", () => {
		for (const file of [
			"src/http/site/routes_estimate_link.ts",
			...readdirSync("src/services/quotes").map(
				(f) => `src/services/quotes/${f}`,
			),
		]) {
			const text = readFileSync(file, "utf8");
			expect(/\.update\(estimates\b/.test(text), file).toBe(false);
			expect(/\.insert\(estimates\b/.test(text), file).toBe(false);
			expect(/\.insert\(estimateVersions\b/.test(text), file).toBe(false);
			expect(/console\.|\.log\(/.test(text), file).toBe(false);
		}
	});

	test("the drafting help's port carries no price, cost or markup", () => {
		const text = readFileSync("src/adapters/estimate_drafter/port.ts", "utf8");
		const item = text.slice(
			text.indexOf("interface CatalogueItem"),
			text.indexOf("interface DrafterInput"),
		);
		expect(item).toMatch(/code/);
		expect(/price|cost|markup|minor/i.test(item)).toBe(false);
	});
});
