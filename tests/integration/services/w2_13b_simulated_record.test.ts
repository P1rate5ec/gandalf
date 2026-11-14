// Task 13b fix round 2, Part Q at the record level: a real call's record never lands on a
// simulated row. A record without `simulated` (a real call; every old record) that meets an
// existing simulated row is NOT imported: it is counted as failed (a code and the call id only,
// no caller data), the row is untouched, and the record stays in the spool file. The same record
// onto a REAL row imports as today (control). A malformed `simulated` value is refused as the
// reader refuses any other malformed field: reported as a corrupt line naming the field, kept,
// not imported.
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls, callTurns, tasks } from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { expectPresent } from "../../support/narrow.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

/** Synthetic, obviously fake caller values; none may appear in the replay report. */
const NAME = "Zorbo Testcaller";
const PHONE = "+14165550123";
const SAID = "I need a quote for a new deck";

let deps: TestDeps;
let dir: string;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
	dir = mkdtempSync(join(tmpdir(), "w2-13b-simulated-record-"));
});
afterEach(async () => {
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
});

function record(extra: Record<string, unknown> = {}): SpoolRecord {
	return {
		spool_id: "00000000-0000-4000-8000-000000000a01",
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: "pc-q-1",
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns: [{ role: "caller", text: SAID }],
		reason: "greeting_failed",
		...extra,
	} as SpoolRecord;
}

function appendLine(value: unknown): string {
	const line = JSON.stringify(value);
	appendFileSync(join(dir, "leads.jsonl"), `${line}\n`);
	return line;
}

function remainingLines(): string[] {
	return readFileSync(join(dir, "leads.jsonl"), "utf8")
		.split("\n")
		.filter((l) => l !== "");
}

async function existingRow(is_simulated: boolean) {
	const { call } = await startCall(deps, {
		provider: "testvoice",
		provider_call_id: "pc-q-1",
		from_e164: PHONE,
		to_e164: null,
		is_simulated,
		actor: "system",
	});
	return call;
}

async function rowOf(id: string) {
	const [row] = await deps.db.select().from(calls).where(eq(calls.id, id));
	return row;
}

async function turnsOn(id: string) {
	return deps.db.select().from(callTurns).where(eq(callTurns.callId, id));
}

async function tasksOn(id: string) {
	return (await deps.db.select().from(tasks)).filter((t) => t.callId === id);
}

describe("a real call's record never lands on a simulated row (Task 13b Part Q)", () => {
	test("a record without the flag meets a simulated row: failed (code and call id only), row untouched, record kept", async () => {
		const seeded = await existingRow(true);
		const line = appendLine(record());
		const report = await replaySpool(new FileLeadSpool(dir), deps);
		expect(report.imported).toBe(0);
		expect(report.failed).toHaveLength(1);
		const [failure] = report.failed;
		expect(failure?.spool_id).toBe(record().spool_id);
		for (const key of Object.keys(failure ?? {}))
			expect(["spool_id", "error_class", "code", "call_id"]).toContain(key);
		const json = JSON.stringify(report);
		for (const value of [NAME, "Zorbo", PHONE, "4165550123", SAID])
			expect(json).not.toContain(value);
		expect(await rowOf(seeded.id)).toEqual(seeded);
		expect(await turnsOn(seeded.id)).toEqual([]);
		expect(await tasksOn(seeded.id)).toEqual([]);
		expect(remainingLines()).toEqual([line]);
	});

	test("control: an old record without the flag onto a REAL row imports as today", async () => {
		const real = await existingRow(false);
		appendLine(record());
		const report = await replaySpool(new FileLeadSpool(dir), deps);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		const row = await rowOf(real.id);
		expect(row?.isSimulated).toBe(false);
		expect(expectPresent(row).endedAt).not.toBeNull();
		expect(
			(await tasksOn(real.id)).filter((t) => t.kind === "callback"),
		).toHaveLength(1);
	});

	test.each([
		["a string", "yes"],
		["a number", 1],
		["null", null],
	])(
		"a malformed simulated value (%s): a corrupt line naming the field, kept, not imported",
		async (_label, value) => {
			const line = appendLine(record({ simulated: value }));
			const report = await replaySpool(new FileLeadSpool(dir), deps);
			expect(report.imported).toBe(0);
			expect(report.corrupt_lines).toHaveLength(1);
			expect(report.corrupt_lines[0]?.line_number).toBe(1);
			expect(report.corrupt_lines[0]?.reason).toContain("simulated");
			expect(
				await deps.db
					.select()
					.from(calls)
					.where(eq(calls.providerCallId, "pc-q-1")),
			).toEqual([]);
			expect(remainingLines()).toEqual([line]);
		},
	);
});
