// The docs diet: CONTEXT.md and CLAUDE.md are the maps agents read first.
// This reads those real files from the repo root. It does not spawn a tool.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..");

function readRepo(path: string): string {
	return readFileSync(join(ROOT, path), "utf8");
}

/** Lines, not counting a final empty line after a trailing newline. */
function linesOf(text: string): string[] {
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

function isPlaceholder(token: string): boolean {
	return (
		token.includes(" ") ||
		token.includes("<") ||
		token.includes(">") ||
		token.includes("*") ||
		token.includes("YYYY") ||
		token.includes("{")
	);
}

/**
 * Backticked repo path, or undefined when the token is not one.
 * Strip a trailing "/" or ":line" first. A remainder with no "/" and no
 * .md/.ts/.yaml/.json ending is a word (`output/`), not a path.
 */
function repoPath(token: string): string | undefined {
	if (isPlaceholder(token)) return undefined;
	let path = token;
	if (path.endsWith("/")) path = path.slice(0, -1);
	else path = path.replace(/:(?:\d+|line)$/, "");
	const isPath =
		path.includes("/") ||
		path.endsWith(".md") ||
		path.endsWith(".ts") ||
		path.endsWith(".yaml") ||
		path.endsWith(".json");
	if (!isPath) return undefined;
	return path;
}

function missingRepoPaths(text: string): string[] {
	const missing = new Set<string>();
	for (const match of text.matchAll(/`([^`]*)`/g)) {
		const token = match[1];
		if (token === undefined) continue;
		const path = repoPath(token);
		if (path !== undefined && !existsSync(join(ROOT, path))) missing.add(path);
	}
	return [...missing].sort();
}

function invariantBody(text: string): string {
	const marker = "## Invariants\n";
	const start = text.indexOf(marker);
	if (start < 0) return "";
	const body = text.slice(start + marker.length);
	const next = body.search(/\n## /);
	return next < 0 ? body : body.slice(0, next);
}

describe("CONTEXT.md and CLAUDE.md stay short maps", () => {
	test("CONTEXT.md has at most 45 lines and no line longer than 200 characters", () => {
		const lines = linesOf(readRepo("CONTEXT.md"));
		const problems: string[] = [];
		if (lines.length > 45) problems.push(`${lines.length} lines (max 45)`);
		for (const [index, line] of lines.entries()) {
			if (line.length > 200)
				problems.push(`line ${index + 1} has ${line.length} characters`);
		}
		expect(problems, problems.join("\n")).toEqual([]);
	});

	test("CONTEXT.md mentions STATE.md and docs/phases.md", () => {
		const text = readRepo("CONTEXT.md");
		expect(text).toContain("STATE.md");
		expect(text).toContain("docs/phases.md");
	});

	test("docs/phases.md contains the phases heading", () => {
		const path = join(ROOT, "docs/phases.md");
		expect(existsSync(path), "docs/phases.md is missing").toBe(true);
		expect(readFileSync(path, "utf8")).toContain("## Phases of the product");
	});

	test("CONTEXT.md does not contain the phases heading", () => {
		expect(readRepo("CONTEXT.md")).not.toContain("## Phases of the product");
	});

	test("every repo path in CONTEXT.md exists", () => {
		const missing = missingRepoPaths(readRepo("CONTEXT.md"));
		expect(missing, missing.join("\n")).toEqual([]);
	});

	test("CLAUDE.md has at most 70 lines, no line over 200 characters, and invariants 1 to 13", () => {
		const text = readRepo("CLAUDE.md");
		const lines = linesOf(text);
		const problems: string[] = [];
		if (lines.length > 70) problems.push(`${lines.length} lines (max 70)`);
		for (const [index, line] of lines.entries()) {
			if (line.length > 200)
				problems.push(`line ${index + 1} has ${line.length} characters`);
		}
		const body = invariantBody(text);
		if (body === "") problems.push("missing ## Invariants");
		for (let n = 1; n <= 13; n++) {
			const heading = body
				.split("\n")
				.some((line) => line.startsWith(`${n}. `));
			if (!heading) problems.push(`missing invariant ${n}.`);
		}
		expect(problems, problems.join("\n")).toEqual([]);
	});

	test("every repo path in CLAUDE.md exists", () => {
		const missing = missingRepoPaths(readRepo("CLAUDE.md"));
		expect(missing, missing.join("\n")).toEqual([]);
	});
});
