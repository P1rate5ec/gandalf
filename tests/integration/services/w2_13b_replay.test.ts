// Task 13b (carried in from wave 1), pnpm spool:replay.
// Part B: "outage" is said only for an outage. The recovered callback task names what
// happened by the record's reason; an unknown reason gets a neutral line naming the code. The
// title is "Callback (recovered call)" unless the reason is an outage (coordinator's ruling).
// Part E: a replayed call keeps its own date. started_at comes from the record's own
// timestamp, so a backlog from earlier days does not count toward today's call caps and
// ages from its own date; a record with no usable timestamp (missing, unparseable, or in
// the future) is imported with the replay time and audited spool_replay_undated (call id only).
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { auditEvents, calls, tasks } from "../../../src/db/schema.js";
import {
	loadSnapshot,
	planRecords,
} from "../../../src/services/retention_age_plan.js";
import { checkSpendCaps } from "../../../src/services/spend_caps.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { MemorySpool } from "../cli/spool_memory.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

/** Synthetic, obviously fake caller values; none may appear in task text or the audit. */
const NAME = "Zorbo Testcaller";
const PHONE = "+14165550123";
const DAY_MS = 86_400_000;
const TWO_DAYS_AGO = new Date(START.getTime() - 2 * DAY_MS);
const ONE_HOUR_AGO = new Date(START.getTime() - 3_600_000);
const UNDATED_ACTION = "spool_replay_undated";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
});
afterEach(async () => {
	await deps.close();
});

function record(
	n: number,
	options: { recorded_at?: unknown; reason?: string } = {},
): SpoolRecord {
	const base = {
		spool_id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`,
		call: {
			provider: "p",
			provider_call_id: `pc-${n}`,
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns: [{ role: "caller" as const, text: "hello" }],
		reason: options.reason ?? "database_unavailable",
	};
	if (!("recorded_at" in options))
		return { ...base, recorded_at: START.toISOString() };
	if (options.recorded_at === undefined) return base as unknown as SpoolRecord;
	return { ...base, recorded_at: options.recorded_at } as SpoolRecord;
}

async function replay(...records: SpoolRecord[]) {
	const spool = new MemorySpool();
	for (const r of records) await spool.append(r);
	const report = await replaySpool(spool, deps);
	expect(report.failed).toEqual([]);
	expect(report.imported).toBe(records.length);
	return report;
}

async function callOf(n: number) {
	const [row] = await deps.db
		.select()
		.from(calls)
		.where(eq(calls.providerCallId, `pc-${n}`));
	if (row === undefined) throw new Error(`no call row for pc-${n}`);
	return row;
}

async function callbackOf(callId: string) {
	const rows = (await deps.db.select().from(tasks)).filter(
		(t) => t.callId === callId && t.kind === "callback",
	);
	expect(rows).toHaveLength(1);
	const [row] = rows;
	if (row === undefined) throw new Error("no callback task");
	return { title: row.title, body: row.body ?? "", id: row.id };
}

async function undatedAudits() {
	return deps.db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.action, UNDATED_ACTION));
}

function expectNoCallerData(text: string): void {
	for (const value of [NAME, "Zorbo", PHONE, "4165550123", "hello"])
		expect(text).not.toContain(value);
}

describe("the recovered task names what happened by reason (Task 13b Part B)", () => {
	test("database_unavailable: an outage", async () => {
		await replay(record(1, { reason: "database_unavailable" }));
		const task = await callbackOf((await callOf(1)).id);
		expect(task.body.split("\n")).toHaveLength(1);
		expect(task.body).toContain("outage");
		expect(task.body).toContain("database_unavailable");
		expect(task.title).toBe("Callback (recovered from outage)");
		expectNoCallerData(`${task.title}\n${task.body}`);
	});

	test("greeting_failed: the greeting could not be completed, and no outage is claimed", async () => {
		await replay(record(2, { reason: "greeting_failed" }));
		const task = await callbackOf((await callOf(2)).id);
		expect(task.body.split("\n")).toHaveLength(1);
		expect(task.body).toContain("the greeting could not be completed");
		expect(task.body).toContain("greeting_failed");
		expect(task.title).toBe("Callback (recovered call)");
		expect(`${task.title}\n${task.body}`).not.toMatch(/outage/i);
		expectNoCallerData(`${task.title}\n${task.body}`);
	});

	test("finalize_failed: the call could not be closed normally, and no outage is claimed", async () => {
		await replay(record(3, { reason: "finalize_failed" }));
		const task = await callbackOf((await callOf(3)).id);
		expect(task.body.split("\n")).toHaveLength(1);
		expect(task.body).toContain("the call could not be closed normally");
		expect(task.body).toContain("finalize_failed");
		expect(task.title).toBe("Callback (recovered call)");
		expect(`${task.title}\n${task.body}`).not.toMatch(/outage/i);
		expectNoCallerData(`${task.title}\n${task.body}`);
	});

	test("an unknown reason: a neutral line that names the reason code only", async () => {
		await replay(record(4, { reason: "mystery_reason" }));
		const task = await callbackOf((await callOf(4)).id);
		expect(task.body.split("\n")).toHaveLength(1);
		expect(task.body).toContain("mystery_reason");
		expect(task.title).toBe("Callback (recovered call)");
		const text = `${task.title}\n${task.body}`;
		expect(text).not.toMatch(/outage/i);
		expect(text).not.toContain("the greeting could not be completed");
		expect(text).not.toContain("the call could not be closed normally");
		expectNoCallerData(text);
	});
});

describe("a replayed call keeps its own date (Task 13b Part E)", () => {
	test("a record dated two days ago: the call row carries that date, and no undated audit", async () => {
		await replay(record(5, { recorded_at: TWO_DAYS_AGO.toISOString() }));
		const call = await callOf(5);
		expect(call.startedAt.toISOString()).toBe(TWO_DAYS_AGO.toISOString());
		expect(await undatedAudits()).toEqual([]);
	});

	test("today's per-number and daily counts include the call from an hour ago and not the one from two days ago", async () => {
		await replay(
			record(6, { recorded_at: TWO_DAYS_AGO.toISOString() }),
			record(7, { recorded_at: ONE_HOUR_AGO.toISOString() }),
		);
		const verdict = await checkSpendCaps(deps, {
			call_id: "00000000-0000-4000-8000-0000000002ff",
			from_e164: PHONE,
			started_at: deps.clock.now(),
		});
		expect(verdict.calls_from_number).toBe(1);
		expect(verdict.calls_total).toBe(1);
		expect((await callOf(7)).startedAt.toISOString()).toBe(
			ONE_HOUR_AGO.toISOString(),
		);
	});

	test("the age purge's plan treats the replayed call by its own date", async () => {
		await replay(
			record(8, { recorded_at: TWO_DAYS_AGO.toISOString() }),
			record(9, { recorded_at: ONE_HOUR_AGO.toISOString() }),
		);
		const old = await callOf(8);
		const recent = await callOf(9);
		// Both callbacks are handled, so neither call number is held open by its work.
		await deps.db.update(tasks).set({ status: "done" });
		const cutoff = new Date(START.getTime() - DAY_MS);
		const plan = planRecords(await loadSnapshot(deps.db), new Set(), cutoff);
		expect(plan.blank.calls).toContain(old.id);
		expect(plan.blank.calls).not.toContain(recent.id);
	});

	test.each([
		["missing", undefined],
		["unparseable", "not-a-date"],
		["in the future", new Date(START.getTime() + DAY_MS).toISOString()],
	])(
		"a record whose timestamp is %s: replay time and the undated audit (call id only)",
		async (_label, recorded_at) => {
			await replay(record(10, { recorded_at }));
			const call = await callOf(10);
			expect(call.startedAt.toISOString()).toBe(START.toISOString());
			const audits = await undatedAudits();
			expect(audits).toHaveLength(1);
			const [audit] = audits;
			expect(audit?.callId).toBe(call.id);
			const data = (audit?.data ?? {}) as Record<string, unknown>;
			expect(Object.keys(data).filter((k) => k !== "call_id")).toEqual([]);
			expectNoCallerData(JSON.stringify(audit));
			// Counted today: fail closed toward counting it.
			const verdict = await checkSpendCaps(deps, {
				call_id: "00000000-0000-4000-8000-0000000002ff",
				from_e164: PHONE,
				started_at: deps.clock.now(),
			});
			expect(verdict.calls_from_number).toBe(1);
		},
	);
});
