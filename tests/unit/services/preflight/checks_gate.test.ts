// pnpm preflight, check 7: the last recorded gate (docs/status/gate_runs.jsonl, written by
// pnpm ci:local --record) against this working tree, as git describes it. Only records may
// have changed since the gated commit for the line to pass (review DR2-7).
import { describe, expect, test } from "vitest";
import {
	decideGate,
	GATE_DOCUMENT_PATHS,
	GATE_READ_PATHS,
	type GateGitFacts,
	isDocumentPath,
	parseLastGateRecord,
} from "../../../../src/services/preflight/checks_gate.js";

const A = "a".repeat(40);
const B = "b".repeat(40);
const VERDICTS = ["passed", "failed", "blocked", "incomplete"];
const line = (over: Record<string, unknown> = {}) =>
	JSON.stringify({
		date: "2026-11-19T13:12:52.597Z",
		commit: A,
		source: "ci:local",
		args: ["--record"],
		complete: true,
		verdict: "passed",
		exitCode: 0,
		jobs: {},
		...over,
	});

describe("parseLastGateRecord", () => {
	test("the last non-empty line is the record", () => {
		const text = `${line({ commit: B })}\n${line()}\n\n`;
		expect(parseLastGateRecord(text, VERDICTS)).toEqual({
			commit: A,
			verdict: "passed",
			complete: true,
			date: "2026-11-19T13:12:52.597Z",
		});
	});
	test.each([
		["an empty file", ""],
		["a last line that is not JSON", `${line()}\n{not json`],
		["a commit that is not a full hash", line({ commit: "333c1c6" })],
		["a verdict outside the gate's own words", line({ verdict: "green" })],
		["a date that is not a UTC instant", line({ date: "yesterday" })],
		["a missing complete flag", line({ complete: undefined })],
		["a JSON value that is not an object", "[1,2]"],
	])("%s is unreadable", (_name, text) => {
		expect(parseLastGateRecord(text, VERDICTS)).toBeUndefined();
	});
	test("the verdict words are the ones passed in", () => {
		expect(parseLastGateRecord(line(), ["green"])).toBeUndefined();
	});
});

describe("isDocumentPath", () => {
	test("the allow-list is these four entries: nothing a test or a gate step reads (DR2-18)", () => {
		expect([...GATE_DOCUMENT_PATHS]).toEqual([
			"docs/status/gate_runs.jsonl",
			"docs/sessions/",
			"knowledge/",
			"stages/*/output/",
		]);
	});
	test("a path on the read list is never a document, even inside an allow-listed folder", () => {
		for (const path of GATE_READ_PATHS)
			expect(isDocumentPath(path.endsWith("/") ? `${path}x.md` : path)).toBe(
				false,
			);
		expect(GATE_READ_PATHS).toContain("docs/decisions/open_questions.md");
		// The read list wins even if the allow-list were ever widened to all of docs/ again.
		const wide = ["docs/"];
		expect(isDocumentPath("docs/x.md", wide)).toBe(true);
		expect(isDocumentPath("docs/decisions/open_questions.md", wide)).toBe(
			false,
		);
		expect(isDocumentPath("docs/architecture.md", wide)).toBe(false);
		expect(isDocumentPath("docs/superpowers/specs/x.md", wide)).toBe(false);
		expect(isDocumentPath("docs/x.md", wide, ["docs/x.md"])).toBe(false);
	});
	test.each([
		["docs/status/gate_runs.jsonl", true],
		["docs/sessions/2026-11-21-topic.md", true],
		["docs/runbooks/operations.md", false],
		["docs/decisions/open_questions.md", false],
		["docs/architecture.md", false],
		["docs/superpowers/specs/x.md", false],
		["docs/limitations.md", false],
		["docs/sessions", false],
		["knowledge/decisions.md", true],
		["stages/07_review/output/2026-11-21-review.md", true],
		["stages/07_review/output/sub/x.md", true],
		["stages/07_review/CONTEXT.md", false],
		["stages/output/x.md", false],
		["README.md", false],
		["CLAUDE.md", false],
		["src/docs/x.ts", false],
		["docs", false],
		["package.json", false],
		["tests/x.test.ts", false],
		["config/business/business.yaml", false],
	])("%s: %s", (path, expected) => {
		expect(isDocumentPath(path)).toBe(expected);
	});
});

const without = (facts: GateGitFacts, key: keyof GateGitFacts): GateGitFacts =>
	Object.fromEntries(Object.entries(facts).filter(([name]) => name !== key));

describe("decideGate", () => {
	const record = {
		commit: A,
		verdict: "passed",
		complete: true,
		date: "2026-11-19T13:12:52.597Z",
	};
	const clean: GateGitFacts = {
		is_this_repository: true,
		head: A,
		uncommitted_paths: [],
	};
	const moved: GateGitFacts = {
		...clean,
		head: B,
		gated_is_ancestor: true,
		changed_paths: ["docs/status/gate_runs.jsonl"],
	};

	test("pass when HEAD is the gated commit and nothing is uncommitted", () => {
		const got = decideGate(record, clean);
		expect(got).toMatchObject({
			id: "gate.last_run",
			status: "pass",
			code: "gate_passed_on_head",
		});
		expect(got.details).toEqual({
			commit: "aaaaaaaaaaaa",
			verdict: "passed",
			complete: true,
			date: "2026-11-19T13:12:52.597Z",
			head_is_gated_commit: true,
		});
	});
	test("pass when only records changed since (the commit that stored the gate record)", () => {
		expect(decideGate(record, moved)).toMatchObject({
			status: "pass",
			code: "gate_passed_only_records_since",
		});
		expect(
			decideGate(record, {
				...moved,
				changed_paths: [
					"docs/sessions/a.md",
					"knowledge/log.md",
					"stages/07_review/output/r.md",
				],
			}).status,
		).toBe("pass");
	});
	test("warn with how many other paths changed, never their names", () => {
		const got = decideGate(record, {
			...moved,
			changed_paths: [
				"docs/sessions/a.md",
				"src/secret-name.ts",
				"package.json",
			],
		});
		expect(got).toMatchObject({
			status: "warn",
			code: "head_differs_from_gated_commit",
		});
		expect(got.details?.non_document_paths_changed).toBe(2);
		expect(JSON.stringify(got)).not.toContain("secret-name");
	});
	test("warn when the gated commit is not in HEAD's history", () => {
		expect(
			decideGate(record, { ...moved, gated_is_ancestor: false }),
		).toMatchObject({ status: "warn", code: "gated_commit_not_an_ancestor" });
	});
	test("warn when a tracked file other than a record has uncommitted changes", () => {
		const got = decideGate(record, {
			...clean,
			uncommitted_paths: ["src/x.ts", "docs/sessions/y.md"],
		});
		expect(got).toMatchObject({
			status: "warn",
			code: "working_tree_has_changes",
		});
		expect(got.details?.non_document_paths_uncommitted).toBe(1);
		expect(
			decideGate(record, { ...moved, uncommitted_paths: ["src/x.ts"] }).code,
		).toBe("working_tree_has_changes");
	});
	test("uncommitted changes to records only do not warn", () => {
		expect(
			decideGate(record, {
				...clean,
				uncommitted_paths: ["docs/sessions/y.md"],
			}).status,
		).toBe("pass");
	});
	test.each([
		[{ ...record, verdict: "failed" }],
		[{ ...record, verdict: "blocked" }],
		[{ ...record, verdict: "incomplete" }],
		[{ ...record, complete: false }],
	])("fail when the last run was not a complete pass: %j", (bad) => {
		expect(decideGate(bad, clean)).toMatchObject({
			status: "fail",
			code: "last_gate_not_passed",
		});
		expect(decideGate(bad, {}).status).toBe("fail");
	});
	test("unknown when this directory is not the top of its own working tree", () => {
		expect(
			decideGate(record, { is_this_repository: false, head: A }),
		).toMatchObject({ status: "unknown", code: "not_this_repository" });
	});
	test("unknown when git could not be run", () => {
		const got = decideGate(record, {});
		expect(got).toMatchObject({ status: "unknown", code: "git_not_readable" });
		expect(got.details?.commit).toBe("aaaaaaaaaaaa");
	});
	test.each([
		["no HEAD", { is_this_repository: true, uncommitted_paths: [] }],
		["a HEAD that is not a hash", { ...clean, head: "fatal: bad" }],
		[
			"no answer about uncommitted changes",
			{ is_this_repository: true, head: A },
		],
	] as [string, GateGitFacts][])("unknown with %s", (_name, git) => {
		expect(decideGate(record, git)).toMatchObject({
			status: "unknown",
			code: "git_head_not_readable",
		});
	});
	test.each([
		["what changed", without(moved, "changed_paths")],
		["whether it is an ancestor", without(moved, "gated_is_ancestor")],
	] as [string, GateGitFacts][])(
		"unknown when HEAD moved and git could not say %s",
		(_name, git) => {
			expect(decideGate(record, git)).toMatchObject({
				status: "unknown",
				code: "git_history_not_readable",
			});
		},
	);
	test("a change to a document a test reads is not a record: the gate does not stand (DR2-18)", () => {
		const got = decideGate(record, {
			...moved,
			changed_paths: ["docs/decisions/open_questions.md"],
		});
		expect(got).toMatchObject({
			status: "warn",
			code: "head_differs_from_gated_commit",
		});
	});
	test("too many touched files to compare: its own code and sentence, the count capped (DR2-17)", () => {
		const got = decideGate(record, { ...clean, uncommitted_over_limit: 200 });
		expect(got).toMatchObject({
			status: "warn",
			code: "working_tree_not_compared",
		});
		expect(got.message).toContain("git status");
		expect(got.message).not.toContain("uncommitted changes");
		expect(got.details).toMatchObject({ more_than: 200 });
		expect(Object.keys(got.details ?? {})).not.toContain(
			"non_document_paths_uncommitted",
		);
		// A real change elsewhere is still reported first.
		expect(
			decideGate(record, {
				...moved,
				changed_paths: ["src/x.ts"],
				uncommitted_over_limit: 200,
			}).code,
		).toBe("head_differs_from_gated_commit");
	});
	test("unknown when there is no readable record", () => {
		expect(decideGate(undefined, clean)).toMatchObject({
			status: "unknown",
			code: "gate_record_not_readable",
		});
	});
});
