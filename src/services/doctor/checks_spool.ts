import { type CheckResult, result } from "./report.js";

/*
 * `pnpm doctor`, check 4: what the spool directory's facts mean. Pure deciders; the facts are
 * gathered by the command without writing (src/cli/doctor_probes.ts).
 */

const SECTION_5 = "docs/runbooks/operations.md section 5";
const SECTION_5A = "docs/runbooks/operations.md section 5a";

export type SpoolDirectoryFacts =
	| { readonly kind: "missing" }
	| { readonly kind: "not_a_directory" }
	/** `usable`: the permission bits let this user read, write and enter it. Nothing was written. */
	| { readonly kind: "directory"; readonly usable: boolean };

/** `directory`: how the directory is named to the operator (never a variable's value). */
export function decideSpoolDirectory(
	facts: SpoolDirectoryFacts,
	directory?: string,
): CheckResult {
	const named = directory === undefined ? {} : { details: { directory } };
	if (facts.kind === "missing")
		return result(
			"spool.directory",
			"warn",
			"spool_directory_missing",
			"The spool directory does not exist yet: the brain creates it at start.",
			named,
		);
	if (facts.kind === "not_a_directory")
		return result(
			"spool.directory",
			"fail",
			"spool_path_not_a_directory",
			"The spool path exists and is not a directory.",
			named,
		);
	if (!facts.usable)
		return result(
			"spool.directory",
			"fail",
			"spool_directory_not_writable",
			"The spool directory's permissions do not let this user read, write and enter it: an outage could not be captured.",
			named,
		);
	return result(
		"spool.directory",
		"pass",
		"spool_directory_usable",
		"The spool directory exists and its permissions let this user write (nothing was written to prove it).",
		named,
	);
}

/**
 * `brain.lock` as the lock module reads it (src/adapters/spool/lock_file.ts): `live`, this host
 * and pid namespace and the pid alive; `dead`, provably dead; `unprovable`, another host or
 * namespace; `unreadable`, contents or a file type that cannot be read as a lock.
 */
export type SpoolLockState =
	| "absent"
	| "live"
	| "dead"
	| "unprovable"
	| "unreadable";

export function decideSpoolLock(state: SpoolLockState): CheckResult {
	const at = { runbook: SECTION_5A };
	switch (state) {
		case "absent":
			return result(
				"spool.lock",
				"pass",
				"no_brain_lock",
				"No brain.lock: no brain holds this spool directory.",
			);
		case "live":
			return result(
				"spool.lock",
				"warn",
				"lock_held_by_live_process",
				"brain.lock names a live process on this host: a brain is running on this spool directory (or its pid was reused), and a second brain would be refused.",
				at,
			);
		case "dead":
			return result(
				"spool.lock",
				"warn",
				"lock_left_by_unclean_stop",
				"brain.lock was left by a brain that stopped uncleanly: the next brain started on this host takes it over.",
				at,
			);
		case "unprovable":
			return result(
				"spool.lock",
				"unknown",
				"lock_holder_unprovable",
				"brain.lock is held from another host or pid namespace: whether that brain runs cannot be proven from here, and a brain started here would be refused.",
				at,
			);
		case "unreadable":
			return result(
				"spool.lock",
				"fail",
				"lock_unreadable",
				"brain.lock cannot be read as a lock (or is not a regular file): a brain would refuse to start until a person removes it.",
				at,
			);
		default:
			return result(
				"spool.lock",
				"unknown",
				"lock_state_not_understood",
				"The lock's state was not understood.",
				at,
			);
	}
}

const isCount = (value: number): boolean =>
	Number.isInteger(value) && value >= 0;

/** Files named `brain.lock.*.break*`, left by a brain that stopped while taking the lock over. */
export function decideBreakers(files: number): CheckResult {
	if (!isCount(files))
		return result(
			"spool.breakers",
			"unknown",
			"breaker_count_not_readable",
			"The breaker files could not be counted.",
		);
	if (files === 0)
		return result(
			"spool.breakers",
			"pass",
			"no_breaker_files",
			"No breaker files beside brain.lock.",
		);
	return result(
		"spool.breakers",
		"warn",
		"breaker_files_present",
		"Breaker files stand beside brain.lock: one blocks nothing, several in a row can refuse a start.",
		{ details: { files }, runbook: SECTION_5A },
	);
}

export interface PendingFacts {
	/** Spool records whose content is not yet imported. */
	readonly records: number;
	readonly corrupt_lines: number;
}

export function decidePending(facts: PendingFacts): CheckResult {
	if (!isCount(facts.records) || !isCount(facts.corrupt_lines))
		return result(
			"spool.pending",
			"unknown",
			"pending_count_not_readable",
			"The spool records could not be counted.",
		);
	const extra = { details: { ...facts }, runbook: SECTION_5 };
	if (facts.corrupt_lines > 0)
		return result(
			"spool.pending",
			"warn",
			"corrupt_spool_lines",
			"The spool holds lines that cannot be read: run pnpm spool:replay and look at each reported line.",
			extra,
		);
	if (facts.records > 0)
		return result(
			"spool.pending",
			"warn",
			"records_not_imported",
			"Outage records are waiting in the spool: run pnpm spool:replay to import them.",
			extra,
		);
	return result(
		"spool.pending",
		"pass",
		"nothing_to_import",
		"No spool record is waiting to be imported.",
	);
}
