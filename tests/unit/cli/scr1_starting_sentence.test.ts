// Sweep C, fix round 1, SCR-1 (review, Medium). The `starting` refusal of the brain's spool lock
// (src/cli/brain_spool_lock.ts) told the operator to remove the breaker files "or [when] this
// refusal repeats", with no check. A refusal also repeats while a brain really is inside its
// take-over (slow or stalled), and removing its breaker file then lets two brains take the lock.
//
// Ruling: the sentence keeps the check and has no unconditional branch, parallel to the
// `breaker_files` line: "If pid N on this host [or: on host H] is not a brain, check that no brain
// is starting on this spool directory, then remove the files named brain.lock.*.break* from the
// spool directory." The this-host line is pinned whole in sb1_brain_spool_lock.test.ts; these
// cases pin the other-host form and the order of the advice.
import { describe, expect, test } from "vitest";
import { spoolStartLockRefusal } from "../../../src/cli/brain_spool_lock.js";

const ADVICE =
	"is not a brain, check that no brain is starting on this spool directory, then remove the files named brain.lock.*.break* from the spool directory.\n";

function starting(host: string, pid = 7): string {
	return spoolStartLockRefusal(
		{ status: "refused", reason: "starting", holder: { pid, host } },
		"this-box",
	);
}

describe("SCR-1: the starting line never says to remove breaker files without the check", () => {
	test("on this host: the sentence names the pid, then the check, then the files", () => {
		expect(
			starting("this-box").endsWith(`If pid 7 on this host ${ADVICE}`),
		).toBe(true);
	});

	test("on another host: the sentence names the pid and that host", () => {
		expect(
			starting("other-box").endsWith(`If pid 7 on host other-box ${ADVICE}`),
		).toBe(true);
	});

	test.each(["this-box", "other-box"])(
		"holder on %s: no unconditional branch, and the check comes before the removal",
		(host) => {
			const line = starting(host);
			expect(line).not.toMatch(/repeats/i);
			const check = line.indexOf("check that no brain is starting");
			const removal = line.indexOf("remove the files named");
			expect(check).toBeGreaterThan(-1);
			expect(removal).toBeGreaterThan(check);
			// Removal is advised once, and only behind the check.
			expect(line.split("remove").length - 1).toBe(1);
		},
	);

	test("the sentence ends as the breaker_files line does", () => {
		const breakerFiles = spoolStartLockRefusal({
			status: "refused",
			reason: "breaker_files",
		});
		const shared =
			"heck that no brain is starting on this spool directory, then remove the files named brain.lock.*.break* from the spool directory.\n";
		expect(breakerFiles.endsWith(shared)).toBe(true);
		expect(starting("this-box").endsWith(shared)).toBe(true);
	});

	test("a hostile host name is printable and cut in the sentence too: still one line", () => {
		const line = starting(`evil\nbox${"h".repeat(80)}`);
		expect(line).toContain("If pid 7 on host evil?box");
		expect(line).not.toContain("h".repeat(65));
		expect(line.split("\n")).toHaveLength(2);
	});
});
