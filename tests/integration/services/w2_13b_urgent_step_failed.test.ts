// Task 13b fix round 2, smaller item 3: a failed urgent step on an already-imported record is
// counted once, as failed (not also as already imported). Two records for one id are listed: the
// first imports an ordinary call; the second (urgent) meets the import, and its urgent step fails
// (the urgent mark rejects once, not an outage).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { markCallUrgent } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { MemorySpool } from "../cli/spool_memory.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return { ...actual, markCallUrgent: vi.fn(actual.markCallUrgent) };
});

/** Synthetic, obviously fake caller values. */
const NAME = "Zorbo Testcaller";
const PHONE = "+14165550123";
const ID = "00000000-0000-4000-8000-000000000b01";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
});
afterEach(async () => {
	vi.mocked(markCallUrgent).mockReset();
	await deps.close();
});

function record(extra: Record<string, unknown> = {}): SpoolRecord {
	return {
		spool_id: ID,
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: "pc-step-1",
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns: [{ role: "caller", text: "hello" }],
		reason: "database_unavailable",
		...extra,
	} as SpoolRecord;
}

describe("a failed urgent step on an already-imported record is counted once (Task 13b smaller item 3)", () => {
	test("the urgent mark fails: failed 1, already_imported 0, imported 1", async () => {
		vi.mocked(markCallUrgent).mockRejectedValueOnce(
			new Error("relation exploded"),
		);
		const spool = new MemorySpool();
		await spool.append(record());
		await spool.append(record({ urgent: true }));
		const report = await replaySpool(spool, deps);
		// The path ran: the urgent step was attempted on the imported call.
		expect(vi.mocked(markCallUrgent)).toHaveBeenCalledTimes(1);
		expect(report.imported).toBe(1);
		expect(report.failed).toHaveLength(1);
		expect(report.failed[0]?.spool_id).toBe(ID);
		expect(report.already_imported).toBe(0);
	});

	test("control: the urgent step succeeds: already_imported 1, nothing failed", async () => {
		const spool = new MemorySpool();
		await spool.append(record());
		await spool.append(record({ urgent: true }));
		const report = await replaySpool(spool, deps);
		expect(report.imported).toBe(1);
		expect(report.already_imported).toBe(1);
		expect(report.failed).toEqual([]);
	});
});
