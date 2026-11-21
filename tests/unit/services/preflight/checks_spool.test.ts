// pnpm preflight, check 4: what the spool directory's facts mean. The facts are gathered by
// the command without writing (src/cli/preflight_probes.ts); these are the pure deciders.
import { describe, expect, test } from "vitest";
import {
	decideBreakers,
	decidePending,
	decideSpoolDirectory,
	decideSpoolLock,
} from "../../../../src/services/preflight/checks_spool.js";

const RUNBOOK_5A = "docs/runbooks/operations.md section 5a";

describe("decideSpoolDirectory", () => {
	test("pass for a directory this user may read, write and enter", () => {
		expect(
			decideSpoolDirectory({ kind: "directory", usable: true }),
		).toMatchObject({
			id: "spool.directory",
			status: "pass",
			code: "spool_directory_usable",
		});
	});
	test("fail when the permission bits refuse it", () => {
		expect(
			decideSpoolDirectory({ kind: "directory", usable: false }),
		).toMatchObject({
			status: "fail",
			code: "spool_directory_not_writable",
		});
	});
	test("warn when it does not exist yet and can be created (the brain creates it at start)", () => {
		expect(
			decideSpoolDirectory({ kind: "missing", creatable: true }),
		).toMatchObject({
			status: "warn",
			code: "spool_directory_missing",
		});
	});
	test("fail when it does not exist and cannot be created", () => {
		expect(
			decideSpoolDirectory({ kind: "missing", creatable: false }),
		).toMatchObject({
			status: "fail",
			code: "spool_directory_not_creatable",
		});
	});
	test("fail when the path is not a directory", () => {
		expect(decideSpoolDirectory({ kind: "not_a_directory" })).toMatchObject({
			status: "fail",
			code: "spool_path_not_a_directory",
		});
	});
	test("the directory's label is carried as given", () => {
		expect(
			decideSpoolDirectory({ kind: "missing", creatable: true }, "var/spool")
				.details,
		).toEqual({ directory: "var/spool" });
	});
});

describe("decideSpoolLock", () => {
	test.each([
		["free", "pass", "pass", "no_brain_lock"],
		["takeover", "warn", "warn", "lock_left_by_unclean_stop"],
		["starting", "warn", "fail", "another_brain_is_starting"],
		["unprovable", "unknown", "fail", "lock_holder_unprovable"],
		["breaker_files", "fail", "fail", "lock_takeover_blocked_by_breaker_files"],
		["unreadable", "fail", "fail", "lock_unreadable"],
		["symlink", "fail", "fail", "lock_is_symbolic_link"],
	] as const)(
		"%s: %s by default, %s before a real call (%s)",
		(state, byDefault, live, code) => {
			const got = decideSpoolLock({ state }, "default");
			expect(got).toMatchObject({ id: "spool.lock", status: byDefault, code });
			expect(decideSpoolLock({ state }, "live")).toMatchObject({
				status: live,
				code,
			});
			if (state !== "free") expect(got.runbook).toBe(RUNBOOK_5A);
		},
	);

	describe("a live brain on this host (DR2-20)", () => {
		const live = { state: "live", holder_pid: 4242 } as const;
		test("is a warning in BOTH modes, with the pid and what it means either way", () => {
			for (const mode of ["default", "live"] as const) {
				const got = decideSpoolLock(live, mode);
				expect(got).toMatchObject({
					status: "warn",
					code: "lock_held_by_live_process",
					runbook: RUNBOOK_5A,
				});
				expect(got.details).toEqual({ pid: 4242 });
				expect(got.message).toBe(
					"A brain is running on this spool directory (pid 4242, alive on this host): expected if you are checking a running system, a failure if you are about to start one (a second brain would be refused).",
				);
			}
		});
		test("--expect-brain stopped: a live holder fails", () => {
			for (const mode of ["default", "live"] as const)
				expect(decideSpoolLock(live, mode, "stopped")).toMatchObject({
					status: "fail",
					code: "lock_held_by_live_process",
					details: { pid: 4242 },
				});
		});
		test("--expect-brain running: a live holder passes", () => {
			for (const mode of ["default", "live"] as const)
				expect(decideSpoolLock(live, mode, "running")).toMatchObject({
					status: "pass",
					code: "lock_held_by_live_process",
					details: { pid: 4242 },
				});
		});
		test("a live state without a pid is still reported, without one", () => {
			const got = decideSpoolLock({ state: "live" }, "live");
			expect(got.details).toBeUndefined();
			expect(got.message).toContain(
				"(the pid in brain.lock is alive on this host)",
			);
			expect(
				decideSpoolLock({ state: "live", holder_pid: Number.NaN }, "live")
					.details,
			).toBeUndefined();
		});
	});

	describe("--expect-brain running without a live holder", () => {
		test.each([
			["free", "no_brain_running"],
			["takeover", "no_brain_running"],
			["starting", "another_brain_is_starting"],
			["unprovable", "lock_holder_unprovable"],
			["breaker_files", "lock_takeover_blocked_by_breaker_files"],
			["unreadable", "lock_unreadable"],
			["symlink", "lock_is_symbolic_link"],
		] as const)("%s fails (%s)", (state, code) => {
			for (const mode of ["default", "live"] as const)
				expect(decideSpoolLock({ state }, mode, "running")).toMatchObject({
					status: "fail",
					code,
				});
		});
	});

	test("--expect-brain stopped leaves every other state as it was", () => {
		expect(decideSpoolLock({ state: "free" }, "live", "stopped").status).toBe(
			"pass",
		);
		expect(
			decideSpoolLock({ state: "takeover" }, "live", "stopped").status,
		).toBe("warn");
		expect(
			decideSpoolLock({ state: "unprovable" }, "default", "stopped").status,
		).toBe("unknown");
		expect(
			decideSpoolLock({ state: "starting" }, "live", "stopped").status,
		).toBe("fail");
	});

	test("a state it does not know is unknown, never a pass", () => {
		expect(
			decideSpoolLock({ state: "something" as never }, "default").status,
		).toBe("unknown");
		expect(
			decideSpoolLock({ state: "something" as never }, "default", "running")
				.status,
		).not.toBe("pass");
	});
});

describe("decideBreakers", () => {
	test("pass with none", () => {
		expect(decideBreakers(0, false)).toMatchObject({
			id: "spool.breakers",
			status: "pass",
			code: "no_breaker_files",
		});
	});
	test("warn with the count when they block nothing", () => {
		const got = decideBreakers(2, false);
		expect(got).toMatchObject({
			status: "warn",
			code: "breaker_files_present",
			runbook: RUNBOOK_5A,
		});
		expect(got.details).toEqual({ files: 2 });
	});
	test("fail when they are what refuses a start", () => {
		const got = decideBreakers(3, true);
		expect(got).toMatchObject({
			status: "fail",
			code: "breaker_files_block_start",
			runbook: RUNBOOK_5A,
		});
		expect(got.details).toEqual({ files: 3 });
	});
	test("a count that is not a whole number is not a pass", () => {
		expect(decideBreakers(Number.NaN, false).status).toBe("unknown");
		expect(decideBreakers(-1, false).status).toBe("unknown");
	});
});

describe("decidePending", () => {
	test("pass with nothing waiting", () => {
		expect(decidePending({ records: 0, corrupt_lines: 0 })).toMatchObject({
			id: "spool.pending",
			status: "pass",
			code: "nothing_to_import",
		});
	});
	test("warn with the count of records not yet imported", () => {
		const got = decidePending({ records: 3, corrupt_lines: 0 });
		expect(got).toMatchObject({ status: "warn", code: "records_not_imported" });
		expect(got.details).toEqual({ records: 3, corrupt_lines: 0 });
		expect(got.runbook).toBe("docs/runbooks/operations.md section 5");
	});
	test("warn about unreadable lines, with both counts", () => {
		const got = decidePending({ records: 1, corrupt_lines: 2 });
		expect(got).toMatchObject({ status: "warn", code: "corrupt_spool_lines" });
		expect(got.details).toEqual({ records: 1, corrupt_lines: 2 });
	});
	test("counts that are not whole numbers are not a pass", () => {
		expect(
			decidePending({ records: Number.NaN, corrupt_lines: 0 }).status,
		).toBe("unknown");
	});
});
