import { describe, expect, it } from "vitest";
import { dryRun } from "../../../../src/domain/automations/engine/dry_run.js";
import { consentRecord, happyInput } from "./fixtures.js";

/*
 * dry_run.ts, second round (coordinator's ruling R1 of 2026-11-16, after the security
 * review; dry_run.test.ts states the rest): a consent record whose id does not match
 * /^[A-Za-z0-9_-]{1,64}$/ is never relied on, so its id never appears in the report.
 */

describe("dry run, round 2: no unsafe id in the report (ruling R1)", () => {
	it("R1: the report names only a safe consent record id, never one with markup, control characters or a phone number", () => {
		for (const id of [
			"<script>x</script>",
			"c\u{1b}]0;title\u{7}",
			"line\nbreak",
			"+15555550199",
		]) {
			const input = happyInput("missed_call");
			input.consents = [
				consentRecord({
					id: "safe-1",
					purpose: "transactional",
					recorded_at: "2026-01-01T00:00:00.000Z",
				}),
				consentRecord({
					id,
					purpose: "transactional",
					recorded_at: "2026-06-01T00:00:00.000Z",
				}),
			];
			const report = dryRun([input]);
			expect(report.entries[0]?.consent_record_id, JSON.stringify(id)).toBe(
				"safe-1",
			);
			expect(JSON.stringify(report)).not.toContain(
				JSON.stringify(id).slice(1, -1),
			);
		}
	});
});
