// Fix round 1 of the lane HR-1 to HR-5, review mutations M19 and M20 (survived): the merge rule of
// the spool record's `phone_withdrawn` flag (HR-4), pinned as it is in spool_lines.ts. A record
// that says `phone_withdrawn: true` holds more than one that does not: a later record without the
// flag neither covers nor supersedes an earlier record with it (the earlier record is never
// dropped), while a later record with the flag covers and supersedes an earlier one without it, as
// it does one with it. Each check has its control: the same pair with the flag on neither record.
import { describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../../src/adapters/spool/port.js";
import {
	covers,
	supersedes,
} from "../../../../src/adapters/spool/spool_lines.js";

function attempt(n: number, phone_withdrawn: boolean | undefined): SpoolRecord {
	return {
		spool_id: "00000000-0000-4000-8000-000000007301",
		recorded_at: "2030-01-07T15:00:00.000Z",
		call: {
			provider: "testvoice",
			provider_call_id: "pc-hr1r1-merge",
			from_e164: null,
			to_e164: null,
		},
		captured: { name: "Zorbo Testcaller" },
		turns: [{ role: "caller", text: "please call me back" }],
		reason: "database_unavailable",
		attempt: n,
		...(phone_withdrawn === undefined ? {} : { phone_withdrawn }),
	};
}

describe("M19/M20 PIN: a record that says phone_withdrawn holds more than one that does not", () => {
	test("PIN (control) without the flag on either record, the later attempt covers and supersedes the earlier", () => {
		expect(covers(attempt(2, undefined), attempt(1, undefined))).toBe(true);
		expect(supersedes(attempt(2, undefined), attempt(1, undefined))).toBe(true);
	});

	test("PIN (M19) covers: a later record without the flag does not cover an earlier one with it", () => {
		expect(covers(attempt(2, undefined), attempt(1, true))).toBe(false);
		expect(covers(attempt(2, false), attempt(1, true))).toBe(false);
	});

	test("PIN (M20) supersedes: a later record without the flag does not supersede an earlier one with it", () => {
		expect(supersedes(attempt(2, undefined), attempt(1, true))).toBe(false);
		expect(supersedes(attempt(2, false), attempt(1, true))).toBe(false);
	});

	test("PIN a later record with the flag covers and supersedes an earlier one with or without it", () => {
		for (const earlier of [undefined, false, true]) {
			expect(
				covers(attempt(2, true), attempt(1, earlier)),
				`covers, ${earlier}`,
			).toBe(true);
			expect(
				supersedes(attempt(2, true), attempt(1, earlier)),
				`supersedes, ${earlier}`,
			).toBe(true);
		}
	});
});
