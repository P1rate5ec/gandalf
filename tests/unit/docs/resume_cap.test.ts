// Cap for docs/sessions/RESUME-PROMPT.md. The next session reads this file
// first, so history belongs in the dated session log. This reads the real
// file and does not spawn a tool.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const RESUME = "docs/sessions/RESUME-PROMPT.md";
const LINE_CAP = 150;
const TEXT_CAP = 24_000;
const MOVE_HISTORY =
	"Move history to the dated session log instead of deleting gates.";

function linesOf(text: string): string[] {
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

function readResume(): string {
	return readFileSync(join(ROOT, RESUME), "utf8");
}

describe("RESUME-PROMPT.md stays a short handoff", () => {
	test("has at most 150 lines", () => {
		const count = linesOf(readResume()).length;
		expect(
			count,
			`${count} lines (cap ${LINE_CAP}). ${MOVE_HISTORY}`,
		).toBeLessThanOrEqual(LINE_CAP);
	});

	test("has at most 24000 characters", () => {
		const count = readResume().length;
		expect(
			count,
			`${count} characters (cap ${TEXT_CAP}). ${MOVE_HISTORY}`,
		).toBeLessThanOrEqual(TEXT_CAP);
	});

	test("keeps the resume title, the handoff heading, and Bobby's gates", () => {
		const text = readResume();
		const lines = linesOf(text);
		expect(lines.some((line) => line.startsWith("# Resume prompt"))).toBe(true);
		expect(lines.some((line) => line.startsWith("## Handoff"))).toBe(true);
		expect(text).toContain("Only Bobby can");
	});
});
