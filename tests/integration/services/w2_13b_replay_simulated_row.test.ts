// Task 13b fix round 1, smaller item 2 narrowed (coordinator's ruling): the refusal of a start
// onto a row with a different `is_simulated` applies to a LIVE start only. Replay is exempt: a
// record replayed onto an existing row created by a simulated call imports as today and leaves
// that row's flag as it is. Control pinning that the exemption exists.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls, tasks } from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { MemorySpool } from "../cli/spool_memory.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

/** Synthetic, obviously fake caller values. */
const NAME = "Zorbo Testcaller";
const PHONE = "+14165550123";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
});
afterEach(async () => {
	await deps.close();
});

const RECORD: SpoolRecord = {
	spool_id: "00000000-0000-4000-8000-000000000801",
	recorded_at: START.toISOString(),
	call: {
		provider: "sim",
		provider_call_id: "pc-sim-1",
		from_e164: PHONE,
		to_e164: null,
	},
	captured: { name: NAME, phone: PHONE },
	turns: [{ role: "caller", text: "hello" }],
	reason: "database_unavailable",
};

describe("replay is exempt from the live-start refusal (Task 13b smaller item 2, narrowed)", () => {
	test("control: a record replayed onto a row a simulated call created imports as today; the row stays simulated", async () => {
		const { call: row } = await startCall(deps, {
			provider: "sim",
			provider_call_id: "pc-sim-1",
			from_e164: PHONE,
			to_e164: null,
			is_simulated: true,
			actor: "system",
		});
		const spool = new MemorySpool();
		await spool.append(RECORD);
		const report = await replaySpool(spool, deps);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		const rows = await deps.db
			.select()
			.from(calls)
			.where(eq(calls.providerCallId, "pc-sim-1"));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).toBe(row.id);
		expect(rows[0]?.isSimulated).toBe(true);
		expect(rows[0]?.endedAt).not.toBeNull();
		const callbacks = (await deps.db.select().from(tasks)).filter(
			(t) => t.callId === row.id && t.kind === "callback",
		);
		expect(callbacks).toHaveLength(1);
	});
});
