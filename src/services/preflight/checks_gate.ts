import { type CheckResult, result } from "./report.js";

/*
 * `pnpm preflight`, check 7: the last recorded gate against this working tree. The record is
 * the last line of docs/status/gate_runs.jsonl, written by `pnpm ci:local --record`
 * (src/cli/ci_local.ts); only the four fields read here are relied on. What git says is read
 * by the command (src/cli/preflight_git.ts); this decides what it means.
 */

const COMMIT = /^[0-9a-f]{40}$/;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export interface GateRecord {
	readonly commit: string;
	readonly verdict: string;
	readonly complete: boolean;
	/** ISO 8601 UTC. */
	readonly date: string;
}

/**
 * The last non-empty line as a record; undefined when it is not one. `verdicts`: the words a
 * run verdict may be (RUN_VERDICTS of src/cli/ci_local.ts, passed in: services import no cli).
 */
export function parseLastGateRecord(
	text: string,
	verdicts: readonly string[],
): GateRecord | undefined {
	const last = text
		.split("\n")
		.filter((line) => line.trim() !== "")
		.at(-1);
	if (last === undefined) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(last);
	} catch {
		return undefined;
	}
	if (typeof parsed !== "object" || parsed === null) return undefined;
	const { commit, verdict, complete, date } = parsed as Record<string, unknown>;
	if (typeof commit !== "string" || !COMMIT.test(commit)) return undefined;
	if (typeof verdict !== "string" || !verdicts.includes(verdict))
		return undefined;
	if (typeof complete !== "boolean") return undefined;
	if (
		typeof date !== "string" ||
		!UTC_INSTANT.test(date) ||
		Number.isNaN(Date.parse(date))
	)
		return undefined;
	return { commit, verdict, complete, date };
}

/**
 * Paths whose change does not change what the gate tested (reviews DR2-7, DR2-18): the gate
 * record itself and written records that nothing executes or reads. A commit that touches
 * only these after the gated commit leaves the gate standing; any other path is "not gated".
 * `*` stands for one path segment. When in doubt a path is NOT a document: `docs/` as a whole
 * is not here, because tests read documents under it. Change this list on purpose: it decides
 * when the gate line may say pass.
 */
export const GATE_DOCUMENT_PATHS = [
	"docs/status/gate_runs.jsonl",
	"docs/sessions/",
	"knowledge/",
	"stages/*/output/",
] as const;

/**
 * Paths a test, a script or a gate step reads (found 2026-11-21 by searching tests/, src/,
 * scripts/, evals/ and the CI workflow). They are never documents, whatever the list above
 * says; a trailing slash means everything under it. A test
 * (tests/unit/services/preflight/gate_document_paths.test.ts) scans those trees and fails when
 * code names a path that still counts as a document: add the path here then.
 */
export const GATE_READ_PATHS = [
	"docs/decisions/open_questions.md",
	"docs/architecture.md",
	"docs/superpowers/",
	// Added 2026-11-30 (lane up-docs): tests/unit/docs/resume_cap.test.ts caps its length, so a handoff
	// edit can fail the gate and is never a document-only change.
	"docs/sessions/RESUME-PROMPT.md",
] as const;

const matches = (pattern: string, path: string): boolean => {
	if (!pattern.endsWith("/")) return path === pattern;
	const want = pattern.split("/").slice(0, -1);
	const have = path.split("/");
	return (
		have.length > want.length &&
		want.every((segment, index) => segment === "*" || segment === have[index])
	);
};

/** `documents` and `read` are the two lists above; a test passes others to pin the rule. */
export function isDocumentPath(
	path: string,
	documents: readonly string[] = GATE_DOCUMENT_PATHS,
	read: readonly string[] = GATE_READ_PATHS,
): boolean {
	return (
		documents.some((pattern) => matches(pattern, path)) &&
		!read.some((pattern) => matches(pattern, path))
	);
}

/** What git answered; a field is undefined when that question could not be asked or answered. */
export interface GateGitFacts {
	/** Whether git's top level for the repository root is that root itself. */
	readonly is_this_repository?: boolean;
	/** `git rev-parse --verify HEAD`. */
	readonly head?: string;
	/** Whether the gated commit is an ancestor of HEAD. */
	readonly gated_is_ancestor?: boolean;
	/** The paths that differ between the gated commit and HEAD. */
	readonly changed_paths?: readonly string[];
	/** Tracked paths whose content differs from HEAD (staged or not). */
	readonly uncommitted_paths?: readonly string[];
	/**
	 * Set (to the limit) when more tracked files than that are listed as changed, so their
	 * contents were not compared: a stale index, not a known change (review DR2-17).
	 */
	readonly uncommitted_over_limit?: number;
}

const count = (paths: readonly string[]): number =>
	paths.filter((path) => !isDocumentPath(path)).length;

export function decideGate(
	record: GateRecord | undefined,
	git: GateGitFacts,
): CheckResult {
	if (record === undefined)
		return result(
			"gate.last_run",
			"unknown",
			"gate_record_not_readable",
			"docs/status/gate_runs.jsonl has no readable last record.",
		);
	const facts = {
		commit: record.commit.slice(0, 12),
		verdict: record.verdict,
		complete: record.complete,
		date: record.date,
	};
	const line = (
		status: "pass" | "warn" | "fail" | "unknown",
		code: string,
		message: string,
		more: Record<string, number | boolean> = {},
	) =>
		result("gate.last_run", status, code, message, {
			details: { ...facts, ...more },
		});
	if (record.verdict !== "passed" || !record.complete)
		return line(
			"fail",
			"last_gate_not_passed",
			"The last recorded gate run did not pass completely.",
		);
	if (git.is_this_repository !== true)
		return line(
			"unknown",
			git.is_this_repository === false
				? "not_this_repository"
				: "git_not_readable",
			git.is_this_repository === false
				? "The last recorded gate run passed, but this directory is not the top of its own git working tree, so its HEAD cannot be compared."
				: "The last recorded gate run passed, but git could not be read here, so this working tree cannot be compared.",
		);
	const head = git.head?.trim();
	if (
		head === undefined ||
		!COMMIT.test(head) ||
		git.uncommitted_paths === undefined
	)
		return line(
			"unknown",
			"git_head_not_readable",
			"The last recorded gate run passed, but git did not give this working tree's HEAD or its changes, so it cannot be compared.",
		);
	const uncommitted = count(git.uncommitted_paths);
	const same = head === record.commit;
	if (!same) {
		if (git.gated_is_ancestor === undefined || git.changed_paths === undefined)
			return line(
				"unknown",
				"git_history_not_readable",
				"The last recorded gate run passed on another commit, and git could not say what changed since.",
			);
		if (!git.gated_is_ancestor)
			return line(
				"warn",
				"gated_commit_not_an_ancestor",
				"The last recorded gate run passed on a commit that is not in this working tree's history.",
				{ head_is_gated_commit: false },
			);
		const changed = count(git.changed_paths);
		if (changed > 0)
			return line(
				"warn",
				"head_differs_from_gated_commit",
				"Files other than records changed since the last recorded gate run: they were not gated. Run pnpm ci:local --record on a clean tree.",
				{ head_is_gated_commit: false, non_document_paths_changed: changed },
			);
	}
	if (git.uncommitted_over_limit !== undefined)
		return line(
			"warn",
			"working_tree_not_compared",
			"Too many tracked files have changed times to compare their contents (a copied tree looks like this): run git status once (it refreshes the index), then run this again.",
			{ head_is_gated_commit: same, more_than: git.uncommitted_over_limit },
		);
	if (uncommitted > 0)
		return line(
			"warn",
			"working_tree_has_changes",
			"Tracked files other than records have uncommitted changes: they were not gated.",
			{
				head_is_gated_commit: same,
				non_document_paths_uncommitted: uncommitted,
			},
		);
	return same
		? line(
				"pass",
				"gate_passed_on_head",
				"The last recorded gate run passed on this working tree's HEAD.",
				{ head_is_gated_commit: true },
			)
		: line(
				"pass",
				"gate_passed_only_records_since",
				"The last recorded gate run passed, and only records (documents and the gate record) changed since.",
				{ head_is_gated_commit: false },
			);
}
