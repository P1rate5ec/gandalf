// Rebuild of task 13c (D-024, D-053), OP-5 (R13B-6): simulated and real calls never share a call
// row, in either direction. The direction already refused today (a real record or a real start
// meeting a simulated row) is covered by w2_13b_simulated_record.test.ts and the startCall check
// in src/services/calls.ts; this file proves the reverse:
// - OP-5a: a simulated session's record (`simulated: true`) that meets a REAL row is refused at
//   replay: counted as failed with a fixed code and the call id only, the real row untouched, the
//   record kept in the file. Today it is imported onto the real row.
// - OP-5b: a simulated start that meets a REAL row is refused by the call service. Today the real
//   row is returned and used.
// - OP-5c: a simulated session whose provider call id meets a real row never writes to that row;
//   the caller still gets the controlled spool capture (not silence). Today the simulated
//   session's turns land on the real row.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls, callTurns, tasks } from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
	said,
} from "../../unit/receptionist/support.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { linesOf, NAME, PHONE, spoolDir } from "./w2_13r_support.js";

const SAID = "SIMULATED TEXT for a test call";

async function realRow(
	deps: TestDeps | Harness["services"],
	provider: string,
	id: string,
) {
	const { call } = await startCall(deps, {
		provider,
		provider_call_id: id,
		from_e164: PHONE,
		to_e164: null,
		is_simulated: false,
		actor: "system",
	});
	return call;
}

describe("OP-5: a simulated call never lands on a real row", () => {
	let deps: TestDeps;
	let tmp: ReturnType<typeof spoolDir>;
	beforeEach(async () => {
		deps = await createTestDeps({ locale: { default_country: "CA" } });
		tmp = spoolDir("w2-13r-sim-real-");
	});
	afterEach(async () => {
		await deps.close();
		tmp.remove();
	});

	test("OP-5a (R13B-6): a simulated record meeting a real row is refused (code and call id only), the row untouched, the record kept", async () => {
		const real = await realRow(deps, "testvoice", "pc-sim-1");
		const record: SpoolRecord = {
			spool_id: "00000000-0000-4000-8000-00000000f501",
			recorded_at: START.toISOString(),
			call: {
				provider: "testvoice",
				provider_call_id: "pc-sim-1",
				from_e164: PHONE,
				to_e164: null,
			},
			captured: { name: NAME, phone: PHONE },
			turns: [{ role: "caller", text: SAID }],
			reason: "database_unavailable",
			simulated: true,
		};
		await new FileLeadSpool(tmp.dir).append(record);
		const before = linesOf(tmp.file);
		const report = await replaySpool(new FileLeadSpool(tmp.dir), deps);
		expect(report.imported).toBe(0);
		expect(report.failed).toHaveLength(1);
		const [failure] = report.failed;
		expect(failure?.spool_id).toBe(record.spool_id);
		expect(failure?.call_id).toBe(real.id);
		expect(typeof failure?.code).toBe("string");
		for (const key of Object.keys(failure ?? {}))
			expect(["spool_id", "error_class", "code", "call_id"]).toContain(key);
		const json = JSON.stringify(report);
		for (const value of [NAME, PHONE, SAID]) expect(json).not.toContain(value);
		const [row] = await deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, real.id));
		expect(row).toEqual(real);
		expect(
			await deps.db
				.select()
				.from(callTurns)
				.where(eq(callTurns.callId, real.id)),
		).toEqual([]);
		expect(
			(await deps.db.select().from(tasks)).filter((t) => t.callId === real.id),
		).toEqual([]);
		expect(linesOf(tmp.file)).toEqual(before);
	});

	test("OP-5b (R13B-6): a simulated start meeting a real row is refused, and the row is unchanged", async () => {
		const real = await realRow(deps, "testvoice", "pc-sim-2");
		await expect(
			startCall(deps, {
				provider: "testvoice",
				provider_call_id: "pc-sim-2",
				from_e164: PHONE,
				to_e164: null,
				is_simulated: true,
				actor: "system",
			}),
		).rejects.toThrow();
		const [row] = await deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, real.id));
		expect(row).toEqual(real);
	});
});

describe("OP-5c: a simulated session on a real row's key", () => {
	let h: Harness | undefined;
	afterEach(async () => {
		h?.outage.goUp();
		await h?.close();
		h = undefined;
	});

	test("OP-5c (R13B-6): the session never writes to the real row; the caller gets the controlled capture", async () => {
		h = await openSession({ is_simulated: true });
		// The harness's session uses provider "sim" and provider call id "call-1".
		const real = await realRow(h.services, "sim", "call-1");
		const spoken = said(await collect(h.session.greet()));
		expect(spoken.length).toBeGreaterThan(0);
		await collect(h.session.handleInput({ kind: "speech", text: SAID }));
		await h.session.end("caller_hangup");
		expect(h.session.callId).not.toBe(real.id);
		expect(
			await h.db.select().from(callTurns).where(eq(callTurns.callId, real.id)),
		).toEqual([]);
		const [row] = await h.db.select().from(calls).where(eq(calls.id, real.id));
		expect(row?.isSimulated).toBe(false);
		expect(row?.endedAt).toBeNull();
		// Not silence: the words were captured somewhere a person will see them.
		const kept =
			h.spool.records.some((r) => r.turns.some((t) => t.text === SAID)) ||
			(await h.db.select().from(callTurns)).some((t) => t.text === SAID);
		expect(kept).toBe(true);
	});
});
