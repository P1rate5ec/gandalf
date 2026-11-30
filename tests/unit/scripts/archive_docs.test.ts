// `pnpm docs:archive`: moves old dated sections of docs/limitations.md, verbatim, into
// docs/archive/limitations-archive.md and keeps an index of every still-open id in
// limitations.md. The fixtures below are synthetic; one test at the end reads the real
// docs/limitations.md (read only) and must keep passing as people append to it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
	archiveLimitations,
	idTokens,
	openIds,
	parseArgs,
	splitSections,
} from "../../../scripts/archive_docs.js";

const ROOT = join(import.meta.dirname, "..", "..", "..");

const INDEX_HEADING = "## Archived sections";
const OPEN_PREFIX = "Still open in the archive: ";

const PREAMBLE =
	"# Status and limitations\n\nIntro text that mentions FL-1 and D-108.\n\n";

const S_OLD_A = [
	"## 2030-01-05: the first wave (CORE-2)",
	"",
	"Some text about D-001.",
	"",
	"| Id | What | State |",
	"|---|---|---|",
	"| CD-10 | ten | open |",
	"| CD-2 | two | Unproven; needs a run |",
	"| HR-1 | a closed one | closed |",
	"| CD-2 | two again | open |",
	"",
	"### A subheading dated 2030-09-09 does not start a section",
	"",
	"more text",
	"",
	"",
].join("\n");

const S_UNDATED = [
	"## Known weaknesses by design",
	"",
	"| KW-1 | weak on purpose | by design |",
	"",
	"",
].join("\n");

const S_OLD_B = [
	"## Findings from the 2030-01-07 reviews (2030-02-01)",
	"",
	"| FL-3 | x \\| y | open \\| see the note |",
	"| SEC-7 | z | partly fixed |",
	"",
	"",
].join("\n");

const S_CUTOFF = [
	"## 2030-02-01: on the cutoff day",
	"",
	"| FL-9 | kept because not strictly before | open |",
	"",
	"",
].join("\n");

const S_NEW = ["## 2030-03-01: later work", "", "Refers to Q-65.", "", ""].join(
	"\n",
);

// Appended out of date order, and the last section has a single trailing newline.
const S_OLD_C = [
	"## 2030-01-20: an old section appended late",
	"",
	"| L-3 | q | question for Bobby |",
	"",
].join("\n");

const SECTIONS = [S_OLD_A, S_UNDATED, S_OLD_B, S_CUTOFF, S_NEW, S_OLD_C];
const INPUT = PREAMBLE + SECTIONS.join("");
const CUTOFF = "2030-02-01";
const OLD_OPEN = ["CD-2", "CD-10", "FL-3", "L-3", "SEC-7"];

function headingOf(sectionText: string): string {
	return sectionText.slice(0, sectionText.indexOf("\n"));
}

function linesOf(text: string): string[] {
	return text.split("\n");
}

function openLine(kept: string): string[] {
	const lines = linesOf(kept).filter((line) => line.startsWith(OPEN_PREFIX));
	expect(lines).toHaveLength(1);
	const rest = (lines[0] as string).slice(OPEN_PREFIX.length).trim();
	if (rest === "none") return [];
	return rest.split(/\s*,\s*/);
}

function indexSection(kept: string): string {
	const { sections } = splitSections(kept);
	expect(sections[0]?.heading).toBe(INDEX_HEADING);
	return (sections[0] as { text: string }).text;
}

function countIndexHeadings(text: string): number {
	return linesOf(text).filter((line) => line === INDEX_HEADING).length;
}

function expectIdsPreserved(
	input: string,
	kept: string,
	archive: string,
): void {
	const after = new Set([...idTokens(kept), ...idTokens(archive)]);
	const lost = [...idTokens(input)].filter((id) => !after.has(id));
	expect(lost).toEqual([]);
}

describe("splitSections", () => {
	test("splits at '## ' lines, keeps '### ' inside, and round-trips byte for byte", () => {
		const { preamble, sections } = splitSections(INPUT);
		expect(preamble).toBe(PREAMBLE);
		expect(sections.map((s) => s.text)).toEqual(SECTIONS);
		expect(sections.map((s) => s.heading)).toEqual(SECTIONS.map(headingOf));
		expect(preamble + sections.map((s) => s.text).join("")).toBe(INPUT);
	});

	test("date is the first YYYY-MM-DD in the heading line, else null", () => {
		const { sections } = splitSections(INPUT);
		expect(sections.map((s) => s.date)).toEqual([
			"2030-01-05",
			null,
			"2030-01-07",
			"2030-02-01",
			"2030-03-01",
			"2030-01-20",
		]);
	});

	test("a file that starts with a section has an empty preamble", () => {
		const text = "## 2030-01-01: a\nbody\n## b\nno newline at the end";
		const { preamble, sections } = splitSections(text);
		expect(preamble).toBe("");
		expect(sections).toEqual([
			{
				heading: "## 2030-01-01: a",
				date: "2030-01-01",
				text: "## 2030-01-01: a\nbody\n",
			},
			{ heading: "## b", date: null, text: "## b\nno newline at the end" },
		]);
	});

	test("a file with no '## ' line is all preamble", () => {
		const text =
			"# Title\n\n### only a subheading 2030-01-01\n##not a heading\n";
		expect(splitSections(text)).toEqual({ preamble: text, sections: [] });
	});
});

describe("idTokens", () => {
	test("finds every [A-Z]{1,4}-<digits> token at word boundaries", () => {
		const text =
			"FL-12, D-108 and Q-65; L-3 (SEC-7) CORE-2. Not: x-1 fl-3 ABCDE-5 D-12a FL- -7";
		expect([...idTokens(text)].sort()).toEqual(
			["CORE-2", "D-108", "FL-12", "L-3", "Q-65", "SEC-7"].sort(),
		);
	});

	test("returns a Set and de-duplicates", () => {
		const ids = idTokens("FL-1 FL-1 FL-1");
		expect(ids).toBeInstanceOf(Set);
		expect([...ids]).toEqual(["FL-1"]);
	});
});

describe("openIds", () => {
	test("reads open states from the last cell, sorted by prefix then number, de-duplicated", () => {
		const text = [
			"| Id | What | State |",
			"|---|---|---|",
			"| SEC-7 | a | partly fixed |",
			"| FL-10 | b | Open |",
			"| CD-10 | c | open |",
			"| FL-2 | d | UNPROVEN; needs a run |",
			"| CD-2 | e | unobserved |",
			"| Q-65 | f | question for Bobby |",
			"| CD-2 | g | open |",
			"| L-3 | h | closed |",
			"| D-4 | i | by design |",
			"| E-5 | j | superseded, was open |",
			"| text | FL-99 | open |",
			"FL-77 | not a table row | open |",
		].join("\n");
		expect(openIds(text)).toEqual([
			"CD-2",
			"CD-10",
			"FL-2",
			"FL-10",
			"Q-65",
			"SEC-7",
		]);
	});

	test("splits cells on unescaped pipes only", () => {
		const text = [
			"| Q-5 | uses a \\| b inside | open |",
			"| Q-7 | x | closed \\| open later |",
			"| Q-8 | x | open \\| see the note |",
			"| Q-9 | a \\| open | closed |",
		].join("\n");
		expect(openIds(text)).toEqual(["Q-5", "Q-8"]);
	});

	test("no rows means no ids", () => {
		expect(openIds("plain text, FL-1 is open\n")).toEqual([]);
	});
});

describe("archiveLimitations", () => {
	test("moves sections dated strictly before the cutoff, in order; undated and the cutoff day stay", () => {
		const result = archiveLimitations(INPUT, { cutoff: CUTOFF });
		expect(result.moved).toEqual([S_OLD_A, S_OLD_B, S_OLD_C].map(headingOf));

		const kept = splitSections(result.kept);
		expect(kept.preamble).toBe(PREAMBLE);
		expect(kept.sections[0]?.heading).toBe(INDEX_HEADING);
		expect(kept.sections.slice(1).map((s) => s.text)).toEqual([
			S_UNDATED,
			S_CUTOFF,
			S_NEW,
		]);
	});

	test("a new archive is a header plus the moved texts, byte-identical and in order", () => {
		const { archive } = archiveLimitations(INPUT, { cutoff: CUTOFF });
		const parts = splitSections(archive);
		expect(parts.preamble.startsWith("# Limitations archive\n")).toBe(true);
		expect(parts.preamble).toContain("pnpm docs:archive");
		expect(parts.preamble).toContain("docs/limitations.md");
		expect(parts.preamble.toLowerCase()).toContain("verbatim");
		expect(parts.sections.map((s) => s.text)).toEqual([
			S_OLD_A,
			S_OLD_B,
			S_OLD_C,
		]);
		expect(archive.endsWith(S_OLD_A + S_OLD_B + S_OLD_C)).toBe(true);
	});

	test("an existing archive is kept and the moved texts are appended verbatim", () => {
		const existing =
			"# Limitations archive\n\nOlder header text.\n\n## 2029-06-01: archived long ago (ZZ-1)\n\n| ZZ-1 | old | open |\n\n";
		const result = archiveLimitations(INPUT, {
			cutoff: CUTOFF,
			archive: existing,
		});
		expect(result.archive).toBe(existing + S_OLD_A + S_OLD_B + S_OLD_C);
		const index = indexSection(result.kept);
		expect(index).toContain("2029-06-01: archived long ago (ZZ-1)");
		expect(openLine(result.kept)).toEqual([
			"CD-2",
			"CD-10",
			"FL-3",
			"L-3",
			"SEC-7",
			"ZZ-1",
		]);
	});

	test("the index lists every archived heading in archive order and the archive's open ids", () => {
		const result = archiveLimitations(INPUT, { cutoff: CUTOFF });
		const index = indexSection(result.kept);
		const positions = [S_OLD_A, S_OLD_B, S_OLD_C]
			.map((s) => headingOf(s).slice(3))
			.map((h) => index.indexOf(h));
		for (const p of positions) expect(p).toBeGreaterThan(-1);
		expect([...positions].sort((a, b) => a - b)).toEqual(positions);
		expect(openLine(result.kept)).toEqual(OLD_OPEN);
		expect(openIds(result.archive)).toEqual(OLD_OPEN);
		expect(countIndexHeadings(result.kept)).toBe(1);
		expect(countIndexHeadings(result.archive)).toBe(0);
	});

	test("keeps every id token and puts every open id of a moved section in the kept text", () => {
		const result = archiveLimitations(INPUT, { cutoff: CUTOFF });
		expectIdsPreserved(INPUT, result.kept, result.archive);
		const keptIds = idTokens(result.kept);
		for (const id of OLD_OPEN) expect(keptIds.has(id)).toBe(true);
		// HR-1 is closed: it lives on in the archive only.
		expect(idTokens(result.archive).has("HR-1")).toBe(true);
	});

	test("is idempotent on its own output", () => {
		const first = archiveLimitations(INPUT, { cutoff: CUTOFF });
		const second = archiveLimitations(first.kept, {
			cutoff: CUTOFF,
			archive: first.archive,
		});
		expect(second.kept).toBe(first.kept);
		expect(second.archive).toBe(first.archive);
		expect(second.moved).toEqual([]);
		expect(countIndexHeadings(second.kept)).toBe(1);
	});

	test("two runs with rising cutoffs equal one run with the later cutoff", () => {
		const oneShot = archiveLimitations(INPUT, { cutoff: CUTOFF });
		const first = archiveLimitations(INPUT, { cutoff: "2030-01-10" });
		expect(first.moved).toEqual([S_OLD_A, S_OLD_B].map(headingOf));
		expect(openLine(first.kept)).toEqual(["CD-2", "CD-10", "FL-3", "SEC-7"]);
		expect(
			splitSections(first.kept)
				.sections.slice(1)
				.map((s) => s.text),
		).toEqual([S_UNDATED, S_CUTOFF, S_NEW, S_OLD_C]);

		const second = archiveLimitations(first.kept, {
			cutoff: CUTOFF,
			archive: first.archive,
		});
		expect(second.moved).toEqual([headingOf(S_OLD_C)]);
		expect(second.archive).toBe(first.archive + S_OLD_C);
		expect(countIndexHeadings(second.kept)).toBe(1);
		expect(second.kept).toBe(oneShot.kept);
		expect(second.archive).toBe(oneShot.archive);
	});

	test("nothing before the cutoff: nothing moves, the index says none, order is untouched", () => {
		const result = archiveLimitations(INPUT, { cutoff: "2000-01-01" });
		expect(result.moved).toEqual([]);
		expect(splitSections(result.archive).sections).toEqual([]);
		expect(openLine(result.kept)).toEqual([]);
		expect(linesOf(result.kept)).toContain("Still open in the archive: none");
		const kept = splitSections(result.kept);
		expect(kept.preamble).toBe(PREAMBLE);
		expect(kept.sections.slice(1).map((s) => s.text)).toEqual(SECTIONS);
	});

	test("throws instead of losing an id (the archive's index is dropped when the archive is not passed back)", () => {
		const first = archiveLimitations(INPUT, { cutoff: CUTOFF });
		// The old index holds CD-2 ... SEC-7; without the archive a regenerated index would drop them.
		expect(() => archiveLimitations(first.kept, { cutoff: CUTOFF })).toThrow();
	});

	test.each([
		"2030/02/01",
		"",
		"2030-2-1",
		"01-02-2030",
		"2030-02-01T00:00:00Z",
		"yesterday",
	])("a cutoff that is not YYYY-MM-DD throws: %j", (cutoff) => {
		expect(() => archiveLimitations(INPUT, { cutoff })).toThrow();
	});
});

describe("parseArgs", () => {
	test("defaults", () => {
		expect(parseArgs([])).toEqual({ cutoff: null, check: false });
	});

	test("--cutoff and --check", () => {
		expect(parseArgs(["--cutoff", "2026-11-22"])).toEqual({
			cutoff: "2026-11-22",
			check: false,
		});
		expect(parseArgs(["--check"])).toEqual({ cutoff: null, check: true });
		expect(parseArgs(["--check", "--cutoff", "2026-11-22"])).toEqual({
			cutoff: "2026-11-22",
			check: true,
		});
	});

	test.each([
		[["--bogus"]],
		[["--cutoff"]],
		[["--cutoff", "--check"]],
		[["--cutoff", "yesterday"]],
		[["--cutoff", "2026-11-2"]],
		[["2026-11-22"]],
	])("rejects %j", (argv) => {
		expect(() => parseArgs(argv)).toThrow();
	});
});

describe("the real docs/limitations.md and its archive (read only)", () => {
	// Works before and after a real `pnpm docs:archive` run: the archive is passed back when it exists.
	const real = readFileSync(join(ROOT, "docs", "limitations.md"), "utf8");
	const archivePath = join(ROOT, "docs", "archive", "limitations-archive.md");
	const realArchive = existsSync(archivePath)
		? readFileSync(archivePath, "utf8")
		: undefined;
	const cutoff = "2026-11-22";

	function run(): { kept: string; archive: string; moved: string[] } {
		return realArchive === undefined
			? archiveLimitations(real, { cutoff })
			: archiveLimitations(real, { cutoff, archive: realArchive });
	}

	test("splitSections round-trips the real file byte for byte", () => {
		const { preamble, sections } = splitSections(real);
		expect(preamble + sections.map((s) => s.text).join("")).toBe(real);
	});

	test("archiving at 2026-11-22 keeps every id, shrinks the file and is idempotent", () => {
		const result = run();
		expect(linesOf(result.kept).length).toBeLessThan(1000);
		expectIdsPreserved(real + (realArchive ?? ""), result.kept, result.archive);

		const oldLeft = splitSections(result.kept).sections.filter(
			(s) => s.date !== null && s.date < cutoff,
		);
		expect(oldLeft.map((s) => s.heading)).toEqual([]);

		const index = indexSection(result.kept);
		const unlisted = splitSections(result.archive)
			.sections.map((s) => s.heading.slice(3))
			.filter((h) => !index.includes(h));
		expect(unlisted).toEqual([]);

		const movedOpen = [
			...splitSections(real)
				.sections.filter((s) => s.date !== null && s.date < cutoff)
				.flatMap((s) => openIds(s.text)),
			...openIds(realArchive ?? ""),
		];
		const keptIds = idTokens(result.kept);
		const missing = movedOpen.filter((id) => !keptIds.has(id));
		expect(missing).toEqual([]);

		const again = archiveLimitations(result.kept, {
			cutoff,
			archive: result.archive,
		});
		expect(again.kept).toBe(result.kept);
		expect(again.archive).toBe(result.archive);
		expect(again.moved).toEqual([]);
	});
});
