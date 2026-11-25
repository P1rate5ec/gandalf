// The public website is a public root: owner and inspection code are out of its reach, by any
// chain of imports, and it is checked in the real tree as well as in built-up projects.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
	LAYOUT,
	PUBLIC_FOLDERS,
} from "../../scripts/import_boundaries/rules.js";
import { transitiveImporters } from "../support/import_graph.js";

describe("the website's side of the wall", () => {
	test("it is in the layout and a public folder", () => {
		expect(LAYOUT.subFolders.http).toContain("site");
		expect(PUBLIC_FOLDERS).toContain("http/site");
	});

	test("no owner or inspection code imports it, and it is wired only by its own command", () => {
		expect(transitiveImporters("src", "src/http/site/app.ts")).toEqual([
			"src/cli/site_server.ts",
		]);
	});

	test("the website's command names no owner, inspection or model code", () => {
		const text = readFileSync("src/cli/site_server.ts", "utf8");
		expect(text).not.toMatch(
			/owner|http\/admin|adapters\/llm|ANTHROPIC|receptionist/,
		);
	});

	test("making and ending the calendar link is the owner's command's alone", () => {
		expect(
			transitiveImporters("src", "src/services/owner/calendar_links.ts"),
		).toEqual(["src/cli/calendar_link.ts"]);
	});
});
