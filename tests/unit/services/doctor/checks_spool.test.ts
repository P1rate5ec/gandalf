// pnpm doctor, check 4: what the spool directory's facts mean. The facts are gathered by the
// command without writing (src/cli/doctor_probes.ts); these are the pure deciders.
import { describe, expect, test } from "vitest";
import {
	decideBreakers,
	decidePending,
	decideSpoolDirectory,
	decideSpoolLock,
} from "../../../../src/services/doctor/checks_spool.js";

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
	test("warn when it does not exist yet (the brain creates it at start)", () => {
		expect(decideSpoolDirectory({ kind: "missing" })).toMatchObject({
			status: "warn",
			code: "spool_directory_missing",
		});
	});
	test("fail when the path is not a directory", () => {
		expect(decideSpoolDirectory({ kind: "not_a_directory" })).toMatchObject({
			status: "fail",
			code: "spool_path_not_a_directory",
		});
	});
});

describe("decideSpoolLock", () => {
	test.each([
		["absent", "pass", "no_brain_lock"],
		["live", "warn", "lock_held_by_live_process"],
		["dead", "warn", "lock_left_by_unclean_stop"],
		["unprovable", "unknown", "lock_holder_unprovable"],
		["unreadable", "fail", "lock_unreadable"],
	] as const)("%s is %s (%s)", (state, status, code) => {
		const got = decideSpoolLock(state);
		expect(got).toMatchObject({ id: "spool.lock", status, code });
		if (state !== "absent") expect(got.runbook).toBe(RUNBOOK_5A);
	});
});

describe("decideBreakers", () => {
	test("pass with none", () => {
		expect(decideBreakers(0)).toMatchObject({
			id: "spool.breakers",
			status: "pass",
			code: "no_breaker_files",
		});
	});
	test("warn with the count", () => {
		const got = decideBreakers(2);
		expect(got).toMatchObject({
			status: "warn",
			code: "breaker_files_present",
			runbook: RUNBOOK_5A,
		});
		expect(got.details).toEqual({ files: 2 });
	});
	test("a count that is not a whole number is not a pass", () => {
		expect(decideBreakers(Number.NaN).status).toBe("unknown");
		expect(decideBreakers(-1).status).toBe("unknown");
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
