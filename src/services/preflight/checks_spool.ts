import { type CheckResult, type PreflightMode, result } from "./report.js";

/*
 * `pnpm preflight`, check 4: what the spool directory's facts mean. Pure deciders; the facts are
 * gathered by the command without writing (src/cli/preflight_probes.ts).
 */

const SECTION_5 = "docs/runbooks/operations.md section 5";
const SECTION_5A = "docs/runbooks/operations.md section 5a";

export type SpoolDirectoryFacts =
	/** `creatable`: the nearest existing ancestor's permission bits let this user create it. */
	| { readonly kind: "missing"; readonly creatable: boolean }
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
		return facts.creatable
			? result(
					"spool.directory",
					"warn",
					"spool_directory_missing",
					"The spool directory does not exist yet: the brain creates it at start.",
					named,
				)
			: result(
					"spool.directory",
					"fail",
					"spool_directory_not_creatable",
					"The spool directory does not exist and the permissions above it do not let this user create it: the brain would refuse to start.",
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
		"The spool directory exists and its permissions let this user write (nothing was written to prove it, and the brain's hard-link check at start is not made here).",
		named,
	);
}

/**
 * What a brain started on this directory would be told now, as the lock module's read-only
 * `inspectStartLock` answers (src/adapters/spool/start_lock.ts; review DR2-4): `free`,
 * `takeover` (a lock left by a brain that is provably gone), or the refusal's reason.
 */
export type StartLockState =
	| "free"
	| "takeover"
	| "live"
	| "unprovable"
	| "starting"
	| "breaker_files"
	| "unreadable"
	| "symlink";

const LOCK_LINES: Readonly<
	Record<
		Exclude<StartLockState, "free" | "live">,
		{ status: "warn" | "fail" | "unknown"; code: string; message: string }
	>
> = {
	takeover: {
		status: "warn",
		code: "lock_left_by_unclean_stop",
		message:
			"brain.lock was left by a brain that stopped uncleanly: the next brain started on this host takes it over.",
	},
	starting: {
		status: "warn",
		code: "another_brain_is_starting",
		message:
			"Another brain is taking the lock over on this spool directory right now: a brain started now would be refused.",
	},
	unprovable: {
		status: "unknown",
		code: "lock_holder_unprovable",
		message:
			"brain.lock is held from another host or pid namespace: whether that brain runs cannot be proven from here, and a brain started here would be refused.",
	},
	breaker_files: {
		status: "fail",
		code: "lock_takeover_blocked_by_breaker_files",
		message:
			"brain.lock was left by a brain that is gone, and breaker files beside it block the takeover: a brain would refuse to start until a person removes them.",
	},
	unreadable: {
		status: "fail",
		code: "lock_unreadable",
		message:
			"brain.lock cannot be read as a lock (or is not a regular file): a brain would refuse to start until a person removes it.",
	},
	symlink: {
		status: "fail",
		code: "lock_is_symbolic_link",
		message:
			"brain.lock is a symbolic link, which is never followed: a brain would refuse to start until a person removes the link.",
	},
};

/** What the operator said about the brain with `--expect-brain`; undefined when not said. */
export type ExpectBrain = "stopped" | "running";

export interface StartLockFacts {
	readonly state: StartLockState;
	/** The pid `brain.lock` names, when the state is `live`. */
	readonly holder_pid?: number;
}

/**
 * A lock whose holder is alive on this host (review DR2-20). A brain that is already up is the
 * usual state minutes before a call, so this is a warning in both modes, with the pid; the
 * operator who knows which moment it is says so: `stopped` makes it a failure, `running` a pass.
 */
function liveHolder(
	pid: number | undefined,
	expect: ExpectBrain | undefined,
): CheckResult {
	const known = pid !== undefined && Number.isInteger(pid) && pid > 0;
	const who = known
		? `pid ${pid}, alive on this host`
		: "the pid in brain.lock is alive on this host";
	const extra = {
		...(known ? { details: { pid } } : {}),
		runbook: SECTION_5A,
	};
	const code = "lock_held_by_live_process";
	if (expect === "stopped")
		return result(
			"spool.lock",
			"fail",
			code,
			`A brain is running on this spool directory (${who}) and you said none should be: a brain started now would be refused (or the pid was reused; see the runbook).`,
			extra,
		);
	if (expect === "running")
		return result(
			"spool.lock",
			"pass",
			code,
			`A brain is running on this spool directory (${who}), as expected.`,
			extra,
		);
	return result(
		"spool.lock",
		"warn",
		code,
		`A brain is running on this spool directory (${who}): expected if you are checking a running system, a failure if you are about to start one (a second brain would be refused).`,
		extra,
	);
}

/**
 * Before a real call (`live`) a state in which a start would be refused is a failure, except a
 * live brain on this host (above). With `--expect-brain running` anything but that live brain
 * is a failure.
 */
export function decideSpoolLock(
	facts: StartLockFacts,
	mode: PreflightMode,
	expect?: ExpectBrain,
): CheckResult {
	const { state } = facts;
	if (state === "live") return liveHolder(facts.holder_pid, expect);
	if (state === "free" || state === "takeover") {
		if (expect === "running")
			return result(
				"spool.lock",
				"fail",
				"no_brain_running",
				"No brain is running on this spool directory, and you said one should be.",
				{ runbook: SECTION_5A },
			);
		if (state === "free")
			return result(
				"spool.lock",
				"pass",
				"no_brain_lock",
				"No brain.lock: no brain holds this spool directory.",
			);
	}
	const line = LOCK_LINES[state];
	if (line === undefined)
		return result(
			"spool.lock",
			expect === "running" ? "fail" : "unknown",
			"lock_state_not_understood",
			"The lock's state was not understood.",
			{ runbook: SECTION_5A },
		);
	const refused = state !== "takeover";
	return result(
		"spool.lock",
		(refused && mode === "live") || expect === "running" ? "fail" : line.status,
		line.code,
		line.message,
		{ runbook: SECTION_5A },
	);
}

const isCount = (value: number): boolean =>
	Number.isInteger(value) && value >= 0;

/**
 * Files named `brain.lock.*.break*`, left by a brain that stopped while taking the lock over.
 * `blocking`: the lock's state is `breaker_files`, so they are what refuses a start.
 */
export function decideBreakers(files: number, blocking: boolean): CheckResult {
	if (!isCount(files))
		return result(
			"spool.breakers",
			"unknown",
			"breaker_count_not_readable",
			"The breaker files could not be counted.",
		);
	if (blocking)
		return result(
			"spool.breakers",
			"fail",
			"breaker_files_block_start",
			"Breaker files beside brain.lock block start-up: check no brain is starting on this spool directory, then remove the files named brain.lock.*.break*.",
			{ details: { files }, runbook: SECTION_5A },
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
		"Breaker files stand beside brain.lock and do not block a start now; they can be removed once no brain is starting there.",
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
