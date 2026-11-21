import { type CheckResult, result } from "./report.js";

/*
 * `pnpm doctor`, check 7: the last recorded gate against the working tree's HEAD. The record
 * is the last line of docs/status/gate_runs.jsonl, written by `pnpm ci:local --record`
 * (src/cli/ci_local.ts); only the four fields read here are relied on.
 */

/** The run verdicts ci:local records (RunVerdict in src/cli/ci_local.ts). */
const VERDICTS = ["passed", "failed", "blocked", "incomplete"] as const;
const COMMIT = /^[0-9a-f]{40}$/;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export interface GateRecord {
	readonly commit: string;
	readonly verdict: (typeof VERDICTS)[number];
	readonly complete: boolean;
	/** ISO 8601 UTC. */
	readonly date: string;
}

/** The last non-empty line as a record; undefined when it is not one. */
export function parseLastGateRecord(text: string): GateRecord | undefined {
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
	const known = VERDICTS.find((word) => word === verdict);
	if (known === undefined || typeof complete !== "boolean") return undefined;
	if (
		typeof date !== "string" ||
		!UTC_INSTANT.test(date) ||
		Number.isNaN(Date.parse(date))
	)
		return undefined;
	return { commit, verdict: known, complete, date };
}

/** `head`: what `git rev-parse HEAD` printed, or undefined when git could not be run. */
export function decideGate(
	record: GateRecord | undefined,
	head: string | undefined,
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
	if (record.verdict !== "passed" || !record.complete)
		return result(
			"gate.last_run",
			"fail",
			"last_gate_not_passed",
			"The last recorded gate run did not pass completely.",
			{ details: facts },
		);
	const commit = head?.trim();
	if (commit === undefined || !COMMIT.test(commit))
		return result(
			"gate.last_run",
			"unknown",
			"git_head_not_readable",
			"The last recorded gate run passed, but git did not give this working tree's HEAD, so it cannot be compared.",
			{ details: facts },
		);
	if (commit !== record.commit)
		return result(
			"gate.last_run",
			"warn",
			"head_differs_from_gated_commit",
			"The last recorded gate run passed on another commit than this working tree's HEAD: what changed since was not gated.",
			{ details: { ...facts, head_is_gated_commit: false } },
		);
	return result(
		"gate.last_run",
		"pass",
		"gate_passed_on_head",
		"The last recorded gate run passed on this working tree's HEAD.",
		{ details: { ...facts, head_is_gated_commit: true } },
	);
}
