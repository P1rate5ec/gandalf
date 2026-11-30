// `pnpm docs:archive`: moves old dated sections of docs/limitations.md, verbatim, into
// docs/archive/limitations-archive.md, but only a section whose every row is in a closed state;
// limitations.md keeps an index of the archive. The fixtures below are synthetic, except
// tests/fixtures/docs/limitations-48cf22f.txt (a copy of `git show 48cf22f:docs/limitations.md`,
// the file before the first archive run). The last tests read the real docs (read only) and must
// keep passing as people append to them.
//
// Closed, pinned from the states written in the real file: a state cell (found by its header,
// "State", "State here" or "Status", not by position) whose first word, after markdown emphasis,
// is closed, fixed, resolved, superseded, done, answered or default. Every other state is not
// closed: blank, open, unproven, unobserved, partly ..., registered, accepted (limit), by design,
// "FOR BOBBY TO CHECK", not fixed, unresolved, a question for Bobby. A row in a table with no state
// column (a "Recorded in" table, a headerless table) is not closed. A section with no table stays.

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
const OLD_FIXTURE = join(
	ROOT,
	"tests",
	"fixtures",
	"docs",
	"limitations-48cf22f.txt",
);

const INDEX_HEADING = "## Archived sections";
const OPEN_PREFIX = "Still open in the archive: ";

const PREAMBLE =
	"# Status and limitations\n\nIntro text that mentions FL-1 and D-108.\n\n";

// Moves: every row closed (closed words in several spellings).
const S_OLD_A = [
	"## 2030-01-05: the first wave (CORE-2)",
	"",
	"Some text about D-001.",
	"",
	"| Id | What | State |",
	"|---|---|---|",
	"| CD-10 | ten | closed |",
	"| CD-2 | two | **Fixed on this branch 2030-01-04** (was open) |",
	"| HR-1 | a closed one | CLOSED 2030-01-05 (was OPEN, High) |",
	"| CD-2 | two again | *Superseded 2030-01-05:* see CD-10 |",
	"",
	"### A subheading dated 2030-09-09 does not start a section",
	"",
	"more text",
	"",
	"",
].join("\n");

// Stays: one row is still open.
const S_KEEP_OPEN = [
	"## 2030-01-06: one row still open",
	"",
	"| ID | Severity | Finding | State here |",
	"|---|---|---|---|",
	"| OK-1 | Low | a fixed one | **Closed in the code on 2030-01-06.** |",
	"| CORE-8 | Low | the buffer is ignored | Open |",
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

// Moves: the state column is second and named "State here"; the last cell would read as open.
const S_OLD_B = [
	"## Findings from the 2030-01-07 reviews (2030-02-01)",
	"",
	"| ID | State here | What | Recorded in |",
	"|---|---|---|---|",
	"| CR2-9 | resolved 2030-01-08 | x \\| y | open question log |",
	"| SEC-70 | done | z | open: the review, round 2 |",
	"",
	"",
].join("\n");

// Stays: registered limits, no state column; the last cell would read as closed.
const S_KEEP_RECORDED = [
	"## 2030-01-08: registered limits (none is fixed)",
	"",
	"| ID | What it means for a real call | Recorded in |",
	"|---|---|---|",
	"| MR-12 | text before the first tool call is spoken | done by the round 3 review |",
	"| DR2-4 | a registered limit | closed review, round 2 |",
	"",
	"",
].join("\n");

// Stays: prose only, no table, no closed marker.
const S_KEEP_PROSE = [
	"## Verdict at `abc1234` (2030-01-09, end of a session)",
	"",
	"Phase 1a is **not accepted yet**: FAIL on Medium findings.",
	"",
	"",
].join("\n");

// Stays: one table is all closed, the other has no state column.
const S_KEEP_MIXED = [
	"## 2030-01-10: a closed table and a registered one",
	"",
	"| ID | Severity | State |",
	"|---|---|---|",
	"| HR-7 | Low | closed |",
	"",
	"| ID | What it means | Recorded in |",
	"|---|---|---|",
	"| KL-4 | a reply is lost from the transcript | the outage proofs record |",
	"",
	"",
].join("\n");

const S_CUTOFF = [
	"## 2030-02-01: on the cutoff day",
	"",
	"| Id | What | State |",
	"|---|---|---|",
	"| FL-9 | kept because not strictly before | fixed |",
	"",
	"",
].join("\n");

const S_NEW = ["## 2030-03-01: later work", "", "Refers to Q-65.", "", ""].join(
	"\n",
);

// Moves: appended out of date order, "Status" header; the last section has a single trailing newline.
const S_OLD_C = [
	"## 2030-01-20: an old section appended late",
	"",
	"| Id | What | Status |",
	"|---|---|---|",
	"| L-3 | q | Closed |",
	"",
].join("\n");

const SECTIONS = [
	S_OLD_A,
	S_KEEP_OPEN,
	S_UNDATED,
	S_OLD_B,
	S_KEEP_RECORDED,
	S_KEEP_PROSE,
	S_KEEP_MIXED,
	S_CUTOFF,
	S_NEW,
	S_OLD_C,
];
const KEPT_SECTIONS = [
	S_KEEP_OPEN,
	S_UNDATED,
	S_KEEP_RECORDED,
	S_KEEP_PROSE,
	S_KEEP_MIXED,
	S_CUTOFF,
	S_NEW,
];
const MOVED_SECTIONS = [S_OLD_A, S_OLD_B, S_OLD_C];
const INPUT = PREAMBLE + SECTIONS.join("");
const CUTOFF = "2030-02-01";

const CLOSED_STATES = [
	"closed",
	"Closed.",
	"CLOSED 2030-01-05 (was OPEN, High)",
	"**Closed in the code on 2030-01-04.** *Earlier state, kept as written:* open",
	"fixed",
	"**Fixed on this branch 2030-01-03** (D-044)",
	"resolved",
	"superseded by FL-9",
	"*Superseded 2030-01-04 (kept as written)*",
	"done",
	"Done.",
	"answered 2030-01-05 (D-100): yes",
	"default",
	"closed \\| open later",
];

const NOT_CLOSED_STATES = [
	"",
	"open",
	"Open; asked 2030-01-02",
	"unproven",
	"unproven; needs Bobby's word",
	"unobserved",
	"partly fixed",
	"Partly closed on 2030-01-02",
	"partly answered (D-017); open for the inspection UI",
	"partly observed",
	"registered",
	"Accepted; registered",
	"accepted",
	"accepted limit",
	"open; accepted limit",
	"FOR BOBBY TO CHECK (D-097)",
	"accepted; FOR BOBBY TO CHECK",
	"by design",
	"by design; unmeasured with real audio",
	"not fixed",
	"not closed yet",
	"unresolved",
	"**Still never run against the real thing.** *Superseded 2030-01-04*",
	"question for Bobby",
	"open \\| see the note",
];

function oneRowTable(state: string): string {
	return `| Id | What | State |\n|---|---|---|\n| FL-5 | x | ${state} |\n`;
}

function oneRowInput(state: string): string {
	const section = [
		"## 2030-01-03: one row",
		"",
		"| Id | What | State |",
		"|---|---|---|",
		`| FL-5 | x | ${state} |`,
		"",
		"",
	].join("\n");
	return PREAMBLE + section + S_NEW;
}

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

/** The kept text without its "## Archived sections" index. */
function keptBody(kept: string): string {
	const { preamble, sections } = splitSections(kept);
	return (
		preamble +
		sections
			.filter((s) => s.heading !== INDEX_HEADING)
			.map((s) => s.text)
			.join("")
	);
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

/** An id as a whole token, checked without the code under test. */
function hasId(text: string, id: string): boolean {
	return new RegExp(`(?<![A-Za-z0-9-])${id}(?![0-9A-Za-z])`).test(text);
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
			"2030-01-06",
			null,
			"2030-01-07",
			"2030-01-08",
			"2030-01-09",
			"2030-01-10",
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
	test("finds LETTERS, optional digits, dash, digits tokens at word boundaries", () => {
		const text =
			"FL-12, D-108 and Q-65; L-3 (SEC-7) CORE-2. CR2-2, DR2-4 and UI02-11; F-01 MR-12. " +
			"Not: x-1 fl-3 cr2-2 ABCDE-5 D-12a FL- -7 CR2- 2-4";
		expect([...idTokens(text)].sort()).toEqual(
			[
				"CORE-2",
				"CR2-2",
				"D-108",
				"DR2-4",
				"F-01",
				"FL-12",
				"L-3",
				"MR-12",
				"Q-65",
				"SEC-7",
				"UI02-11",
			].sort(),
		);
	});

	test("returns a Set and de-duplicates", () => {
		const ids = idTokens("FL-1 FL-1 FL-1");
		expect(ids).toBeInstanceOf(Set);
		expect([...ids]).toEqual(["FL-1"]);
	});
});

describe("openIds", () => {
	test("reads the state column by its header, not the last cell; open unless closed; sorted, de-duplicated", () => {
		const text = [
			"| Id | What | State | Recorded in |",
			"|---|---|---|---|",
			"| SEC-7 | a | partly fixed | the review |",
			"| FL-10 | b | Open | closed review, round 2 |",
			"| CD-10 | c | open | x |",
			"| FL-2 | d | UNPROVEN; needs a run | y |",
			"| CD-2 | e | unobserved | z |",
			"| Q-65 | f | question for Bobby | z |",
			"| CD-2 | g | open | z |",
			"| L-3 | h | closed | open question log |",
			"| D-4 | i | by design | z |",
			"| E-5 | j | superseded, was open | z |",
			"| CR2-2 | k | FOR BOBBY TO CHECK | fixed list |",
			"| DR2-4 | l | accepted limit | z |",
			"| F-01 | m |  | z |",
			"| UI02-3 | n | fixed | open later |",
			"| text | FL-99 | open | z |",
			"FL-77 | not a table row | open |",
		].join("\n");
		expect(openIds(text)).toEqual([
			"CD-2",
			"CD-10",
			"CR2-2",
			"D-4",
			"DR2-4",
			"F-01",
			"FL-2",
			"FL-10",
			"Q-65",
			"SEC-7",
		]);
	});

	test("each closed state reads as not open; every other state, blank included, reads as open", () => {
		const wrong = [
			...CLOSED_STATES.filter(
				(state) => openIds(oneRowTable(state)).length !== 0,
			),
			...NOT_CLOSED_STATES.filter(
				(state) => openIds(oneRowTable(state)).join() !== "FL-5",
			),
		];
		expect(wrong).toEqual([]);
	});

	test("each table has its own header: 'State here' and 'Status' are state columns at any position", () => {
		const text = [
			"| ID | Severity | Finding | State here |",
			"|---|---|---|---|",
			"| CORE-8 | Low | the buffer | Open |",
			"| CORE-9 | High | the pool | **Closed in the code on 2030-01-04.** |",
			"",
			"| ID | Status | Question | Default |",
			"|---|---|---|---|",
			"| Q-43 | partly answered (D-023); open | q | closed by default |",
			"| Q-2 | default | q | open |",
		].join("\n");
		expect(openIds(text)).toEqual(["CORE-8", "Q-43"]);
	});

	test("rows of a table with no state column, or with no header, are open", () => {
		const text = [
			"| ID | What it means | Recorded in |",
			"|---|---|---|",
			"| MR-12 | spoken before the stop reason | done by the round 3 review |",
			"",
			"| KW-1 | weak on purpose | closed |",
		].join("\n");
		expect(openIds(text)).toEqual(["KW-1", "MR-12"]);
	});

	test("splits cells on unescaped pipes only", () => {
		const text = [
			"| Id | What | State |",
			"|---|---|---|",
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
	test("moves only dated sections before the cutoff whose every row is closed, in order", () => {
		const result = archiveLimitations(INPUT, { cutoff: CUTOFF });
		expect(result.moved).toEqual(MOVED_SECTIONS.map(headingOf));

		const kept = splitSections(result.kept);
		expect(kept.preamble).toBe(PREAMBLE);
		expect(kept.sections[0]?.heading).toBe(INDEX_HEADING);
		expect(kept.sections.slice(1).map((s) => s.text)).toEqual(KEPT_SECTIONS);
	});

	test("a one-row section moves when its state is closed and stays for every other state", () => {
		const moved = (state: string): boolean =>
			archiveLimitations(oneRowInput(state), { cutoff: CUTOFF }).moved
				.length === 1;
		const wrong = [
			...CLOSED_STATES.filter((state) => !moved(state)).map(
				(s) => `stayed: ${s}`,
			),
			...NOT_CLOSED_STATES.filter(moved).map((s) => `moved: ${s}`),
		];
		expect(wrong).toEqual([]);
		for (const state of NOT_CLOSED_STATES) {
			const kept = archiveLimitations(oneRowInput(state), {
				cutoff: CUTOFF,
			}).kept;
			expect(keptBody(kept)).toContain(`| FL-5 | x | ${state} |`);
		}
	});

	test("the state column is found by its header, not the last cell", () => {
		const closedState = archiveLimitations(PREAMBLE + S_OLD_B + S_NEW, {
			cutoff: CUTOFF,
		});
		expect(closedState.moved).toEqual([headingOf(S_OLD_B)]);
		const section = [
			"## 2030-01-04: open state, closed-looking last cell",
			"",
			"| ID | State | What | Recorded in |",
			"|---|---|---|---|",
			"| SEC-4 | Open (reported by a probe) | spool records kept | closed review, round 1 |",
			"| SEC-5 | fixed | a fixed one | fixed |",
			"",
			"",
		].join("\n");
		const result = archiveLimitations(PREAMBLE + section + S_NEW, {
			cutoff: CUTOFF,
		});
		expect(result.moved).toEqual([]);
	});

	test("a table with no state column keeps its section, whatever its last cell says", () => {
		const result = archiveLimitations(PREAMBLE + S_KEEP_RECORDED + S_NEW, {
			cutoff: CUTOFF,
		});
		expect(result.moved).toEqual([]);
	});

	test("a headerless table keeps its section", () => {
		const section = [
			"## 2030-01-04: a headerless table",
			"",
			"| KW-9 | x | closed |",
			"",
			"",
		].join("\n");
		const result = archiveLimitations(PREAMBLE + section + S_NEW, {
			cutoff: CUTOFF,
		});
		expect(result.moved).toEqual([]);
	});

	test("a section with no table and no closed marker stays", () => {
		const result = archiveLimitations(PREAMBLE + S_KEEP_PROSE + S_NEW, {
			cutoff: CUTOFF,
		});
		expect(result.moved).toEqual([]);
	});

	test("one closed table does not move a section that also holds a registered table", () => {
		const result = archiveLimitations(PREAMBLE + S_KEEP_MIXED + S_NEW, {
			cutoff: CUTOFF,
		});
		expect(result.moved).toEqual([]);
	});

	test("a new archive is a header plus the moved texts, byte-identical and in order", () => {
		const { archive } = archiveLimitations(INPUT, { cutoff: CUTOFF });
		const parts = splitSections(archive);
		expect(parts.preamble.startsWith("# Limitations archive\n")).toBe(true);
		expect(parts.preamble).toContain("pnpm docs:archive");
		expect(parts.preamble).toContain("docs/limitations.md");
		expect(parts.preamble.toLowerCase()).toContain("verbatim");
		expect(parts.sections.map((s) => s.text)).toEqual(MOVED_SECTIONS);
		expect(archive.endsWith(MOVED_SECTIONS.join(""))).toBe(true);
	});

	test("an existing archive is kept, the moved texts are appended verbatim, and its open ids are indexed", () => {
		const existing =
			"# Limitations archive\n\nOlder header text.\n\n## 2029-06-01: archived long ago (ZZ-1)\n\n" +
			"| Id | What | State |\n|---|---|---|\n| ZZ-1 | old | open |\n| ZZ-2 | old | closed |\n\n";
		const result = archiveLimitations(INPUT, {
			cutoff: CUTOFF,
			archive: existing,
		});
		expect(result.archive).toBe(existing + MOVED_SECTIONS.join(""));
		const index = indexSection(result.kept);
		expect(index).toContain("2029-06-01: archived long ago (ZZ-1)");
		expect(openLine(result.kept)).toEqual(["ZZ-1"]);
	});

	test("the index lists every archived heading in archive order; nothing moved is open", () => {
		const result = archiveLimitations(INPUT, { cutoff: CUTOFF });
		const index = indexSection(result.kept);
		const positions = MOVED_SECTIONS.map((s) => headingOf(s).slice(3)).map(
			(h) => index.indexOf(h),
		);
		for (const p of positions) expect(p).toBeGreaterThan(-1);
		expect([...positions].sort((a, b) => a - b)).toEqual(positions);
		expect(openLine(result.kept)).toEqual([]);
		expect(openIds(result.archive)).toEqual([]);
		expect(countIndexHeadings(result.kept)).toBe(1);
		expect(countIndexHeadings(result.archive)).toBe(0);
	});

	test("keeps every id token; ids of rows not closed stay in limitations.md outside the index", () => {
		const result = archiveLimitations(INPUT, { cutoff: CUTOFF });
		expectIdsPreserved(INPUT, result.kept, result.archive);
		const body = keptBody(result.kept);
		for (const id of ["CORE-8", "MR-12", "DR2-4", "KL-4", "KW-1"]) {
			expect(hasId(body, id), id).toBe(true);
		}
		// HR-1 and CR2-9 are closed: they live on in the archive only.
		expect(hasId(result.archive, "HR-1")).toBe(true);
		expect(hasId(result.archive, "CR2-9")).toBe(true);
		expect(hasId(body, "CR2-9")).toBe(false);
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
		const first = archiveLimitations(INPUT, { cutoff: "2030-01-15" });
		expect(first.moved).toEqual([S_OLD_A, S_OLD_B].map(headingOf));
		expect(openLine(first.kept)).toEqual([]);
		expect(
			splitSections(first.kept)
				.sections.slice(1)
				.map((s) => s.text),
		).toEqual([...KEPT_SECTIONS, S_OLD_C]);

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
		// The old index names the heading "(CORE-2)"; without the archive a regenerated index drops it.
		expect(() => archiveLimitations(first.kept, { cutoff: CUTOFF })).toThrow();
	});

	test.each(["CR2-2", "DR2-4", "UI02-7", "BR2-5"])(
		"the lost-id guard sees an id with digits in its prefix: %s",
		(id) => {
			const input = `${PREAMBLE}${INDEX_HEADING}\n\n- 2029-01-01: archived long ago\n\n${OPEN_PREFIX}${id}\n\n${S_NEW}`;
			expect(() => archiveLimitations(input, { cutoff: CUTOFF })).toThrow(
				new RegExp(id),
			);
		},
	);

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

describe("the old docs/limitations.md at 48cf22f (fixture copy)", () => {
	const old = readFileSync(OLD_FIXTURE, "utf8");
	// After every dated section in the file: the date alone would move them all.
	const cutoff = "2026-11-26";

	// Rows still open and limits still true, named by the merge review of the first archive run.
	const STILL_TRUE = [
		"CORE-8",
		"CORE-11",
		"HYG-1",
		"HYG-10",
		"SEC-4",
		"SEC-5",
		"SEC-6",
		"SEC-7",
		"SEC-9",
		"CR-5",
		"CR-6",
		"CR-7",
		"CR-8",
		"CR2-2",
		"CR2-4",
		"CR2-5",
		"CR2-6",
		"CR2-7",
		"CR3-1",
		"CR3-2",
		"CR3-4",
		"MR-12",
		"MR-14",
		"DR-2",
		"DR-13",
		"DR-14",
		"DR2-2",
		"DR2-4",
		"DR2-6",
		"BR2-5",
		"BR2-6",
		"BR2-8",
		"KL-1",
		"KL-2",
		"KL-4",
		"GR-4",
		"GR-5",
		"GR-6",
		"FR-4",
		"OR-8",
		"ER-9",
	];

	test("archiving keeps every still-true id in limitations.md, outside the index", () => {
		// The fixture is the old file: every id is in it to begin with.
		expect(STILL_TRUE.filter((id) => !hasId(old, id))).toEqual([]);
		const result = archiveLimitations(old, { cutoff });
		const body = keptBody(result.kept);
		const missing = STILL_TRUE.filter((id) => !hasId(body, id));
		expect(missing).toEqual([]);
	});

	test("archiving keeps the 'Verdict at e125ddd' section", () => {
		const result = archiveLimitations(old, { cutoff });
		const kept = splitSections(result.kept).sections.map((s) => s.heading);
		expect(kept.some((h) => h.startsWith("## Verdict at `e125ddd`"))).toBe(
			true,
		);
		expect(result.moved.some((h) => h.includes("e125ddd"))).toBe(false);
	});

	test("every moved section has no row still open, every id token is kept, and a rerun is idempotent", () => {
		const result = archiveLimitations(old, { cutoff });
		expectIdsPreserved(old, result.kept, result.archive);
		expect(openIds(result.archive)).toEqual([]);
		expect(openLine(result.kept)).toEqual([]);
		const again = archiveLimitations(result.kept, {
			cutoff,
			archive: result.archive,
		});
		expect(again.kept).toBe(result.kept);
		expect(again.archive).toBe(result.archive);
		expect(again.moved).toEqual([]);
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

	test("archiving at 2026-11-22 keeps every id, indexes every archived heading and is idempotent", () => {
		const result = run();
		expectIdsPreserved(real + (realArchive ?? ""), result.kept, result.archive);

		const index = indexSection(result.kept);
		const unlisted = splitSections(result.archive)
			.sections.map((s) => s.heading.slice(3))
			.filter((h) => !index.includes(h));
		expect(unlisted).toEqual([]);

		const movedTexts = splitSections(real).sections.filter((s) =>
			result.moved.includes(s.heading),
		);
		expect(movedTexts.flatMap((s) => openIds(s.text))).toEqual([]);

		const again = archiveLimitations(result.kept, {
			cutoff,
			archive: result.archive,
		});
		expect(again.kept).toBe(result.kept);
		expect(again.archive).toBe(result.archive);
		expect(again.moved).toEqual([]);
	});

	test("the real archive holds no row that is still open, and each of its sections is one the rule moves", () => {
		if (realArchive === undefined) return;
		expect(openIds(realArchive)).toEqual([]);
		const wouldStay = splitSections(realArchive)
			.sections.filter(
				(s) =>
					archiveLimitations(`# t\n\n${s.text}`, { cutoff: "9999-12-31" }).moved
						.length !== 1,
			)
			.map((s) => s.heading);
		expect(wouldStay).toEqual([]);
	});
});
