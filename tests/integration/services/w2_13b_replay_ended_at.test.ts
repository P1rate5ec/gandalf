// Task 13b fix round 1, smaller item 3 (Part E): an imported call's `ended_at` is the record's
// own timestamp when it has a usable one (the capture ended then), so a replayed call does not
// appear to span days; with no usable timestamp (missing, unparseable, in the future) it is the
// replay time, as `started_at` is.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { MemorySpool } from "../cli/spool_memory.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

/** Synthetic, obviously fake caller values. */
const NAME = "Zorbo Testcaller";
const PHONE = "+14165550123";
const DAY_MS = 86_400_000;
const TWO_DAYS_AGO = new Date(START.getTime() - 2 * DAY_MS);

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
});
afterEach(async () => {
	await deps.close();
});

function record(recorded_at: unknown): SpoolRecord {
	const base = {
		spool_id: "00000000-0000-4000-8000-000000000701",
		call: {
			provider: "p",
			provider_call_id: "pc-ended-1",
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns: [{ role: "caller" as const, text: "hello" }],
		reason: "database_unavailable",
	};
	return (
		recorded_at === undefined ? base : { ...base, recorded_at }
	) as SpoolRecord;
}

async function replayed(recorded_at: unknown) {
	const spool = new MemorySpool();
	await spool.append(record(recorded_at));
	const report = await replaySpool(spool, deps);
	expect(report.failed).toEqual([]);
	expect(report.imported).toBe(1);
	const [row] = await deps.db
		.select()
		.from(calls)
		.where(eq(calls.providerCallId, "pc-ended-1"));
	if (row === undefined) throw new Error("no call row");
	return row;
}

describe("a replayed call ends at its own time (Task 13b smaller item 3)", () => {
	test("a record dated two days ago: started_at and ended_at are both that time", async () => {
		const call = await replayed(TWO_DAYS_AGO.toISOString());
		expect(call.startedAt.toISOString()).toBe(TWO_DAYS_AGO.toISOString());
		expect(call.endedAt?.toISOString()).toBe(TWO_DAYS_AGO.toISOString());
	});

	test.each([
		["missing", undefined],
		["unparseable", "not-a-date"],
		["in the future", new Date(START.getTime() + DAY_MS).toISOString()],
	])(
		"control: a record whose timestamp is %s ends at the replay time",
		async (_label, recorded_at) => {
			const call = await replayed(recorded_at);
			expect(call.startedAt.toISOString()).toBe(START.toISOString());
			expect(call.endedAt?.toISOString()).toBe(START.toISOString());
		},
	);
});
