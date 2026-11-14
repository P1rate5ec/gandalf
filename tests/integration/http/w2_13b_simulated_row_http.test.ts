// Task 13b fix round 1, smaller item 2: a live call never attaches to a simulated or seeded
// row. When an HTTP start names a provider and provider call id whose existing row has a
// different `is_simulated`, the start is refused (fail closed) instead of inheriting the old
// row's flag and date. Today a start whose call row cannot be opened (startCall throws, not an
// outage) is answered 200 and spoken to through the greeting-failure path (Task 3c,
// w1_greeting_failure_http): the disclosure, the spool apology and the name question, the lead
// spooled with reason greeting_failed. That is the refusal required here, and the simulated row
// is left untouched. A start matching an existing REAL row resumes it as today (control).
// Fix round 2, Part Q: that refused call's spooled record is then NOT replayed onto the simulated
// row: replay counts it as failed (a code and the call id only), leaves the row, its turns and
// tasks as they were, and the record stays in the spool file.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import { calls, callTurns, tasks } from "../../../src/db/schema.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { startCall as openCallRow } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "./brain_support.js";

const DISCLOSURE = "You're speaking with an automated AI assistant.";
const PROVIDER_CALL_ID = "pc-seeded-1";

let fx: BrainFixture | undefined;
afterEach(async () => {
	await fx?.close();
	fx = undefined;
});

/** A row for the provider call id, opened as the simulator or the seed would (or as a real call). */
async function existingRow(fixture: BrainFixture, is_simulated: boolean) {
	const { call } = await openCallRow(fixture.deps, {
		provider: "testvoice",
		provider_call_id: PROVIDER_CALL_ID,
		from_e164: "+14165550123",
		to_e164: null,
		is_simulated,
		actor: "system",
	});
	return call;
}

async function rowNow(fixture: BrainFixture, id: string) {
	const [row] = await fixture.deps.db
		.select()
		.from(calls)
		.where(eq(calls.id, id));
	if (row === undefined) throw new Error("the row is gone");
	return row;
}

async function turnCount(fixture: BrainFixture, id: string): Promise<number> {
	return (
		await fixture.deps.db
			.select()
			.from(callTurns)
			.where(eq(callTurns.callId, id))
	).length;
}

async function spoolLines(fixture: BrainFixture): Promise<string[]> {
	return (await readFile(join(fixture.spoolDir, "leads.jsonl"), "utf8"))
		.split("\n")
		.filter((l) => l !== "");
}

async function tasksOn(fixture: BrainFixture, id: string) {
	return (await fixture.deps.db.select().from(tasks)).filter(
		(t) => t.callId === id,
	);
}

function spoken(lines: { type: string; text?: unknown }[]): unknown[] {
	return lines.filter((l) => l.type === "say").map((l) => l.text);
}

describe("an HTTP start never attaches to a simulated row (Task 13b smaller item 2)", () => {
	test("a start matching a simulated row is refused through the greeting-failure path; the row is untouched", async () => {
		fx = await createBrainFixture();
		const seeded = await existingRow(fx, true);
		const started = await startCall(fx.app, PROVIDER_CALL_ID);
		expect(started.res.statusCode).toBe(200);
		expect(spoken(started.lines)).toEqual([
			DISCLOSURE,
			LINES.spool_apology,
			LINES.fallback_ask_name,
		]);
		expect(started.callId).not.toBe(seeded.id);
		const ended = await fx.app.inject({
			method: "POST",
			url: `/v1/calls/${started.callId}/end`,
			headers: AUTH,
			payload: { reason: "caller_hangup" },
		});
		expect(ended.statusCode).toBe(200);
		const after = await rowNow(fx, seeded.id);
		expect(after).toEqual(seeded);
		expect(await turnCount(fx, seeded.id)).toBe(0);
		const lines = (await readFile(join(fx.spoolDir, "leads.jsonl"), "utf8"))
			.split("\n")
			.filter((l) => l !== "")
			.map((l) => JSON.parse(l) as { reason?: unknown });
		expect(lines.map((l) => l.reason)).toEqual(["greeting_failed"]);
	});

	test("control: a start matching a real row resumes that row as today", async () => {
		fx = await createBrainFixture();
		const real = await existingRow(fx, false);
		const started = await startCall(fx.app, PROVIDER_CALL_ID);
		expect(started.res.statusCode).toBe(200);
		expect(started.callId).toBe(real.id);
		const said = spoken(started.lines);
		expect(said[0]).toBe(DISCLOSURE);
		expect(said).not.toContain(LINES.spool_apology);
		expect((await rowNow(fx, real.id)).isSimulated).toBe(false);
	});
	test("Part Q: the refused start's record is not replayed onto the simulated row; it fails and stays in the file", async () => {
		fx = await createBrainFixture();
		const seeded = await existingRow(fx, true);
		const started = await startCall(fx.app, PROVIDER_CALL_ID);
		expect(spoken(started.lines)).toEqual([
			DISCLOSURE,
			LINES.spool_apology,
			LINES.fallback_ask_name,
		]);
		const ended = await fx.app.inject({
			method: "POST",
			url: `/v1/calls/${started.callId}/end`,
			headers: AUTH,
			payload: { reason: "caller_hangup" },
		});
		expect(ended.statusCode).toBe(200);
		const before = await spoolLines(fx);
		expect(before).toHaveLength(1);
		const spoolId = String(
			(JSON.parse(before[0] ?? "{}") as { spool_id?: unknown }).spool_id,
		);
		const tasksBefore = await tasksOn(fx, seeded.id);
		const report = await replaySpool(new FileLeadSpool(fx.spoolDir), fx.deps);
		expect(report.imported).toBe(0);
		expect(report.already_imported).toBe(0);
		expect(report.failed).toHaveLength(1);
		const [failure] = report.failed;
		expect(failure?.spool_id).toBe(spoolId);
		for (const key of Object.keys(failure ?? {}))
			expect(["spool_id", "error_class", "code", "call_id"]).toContain(key);
		const json = JSON.stringify(report);
		for (const value of ["+14165550123", "4165550123"])
			expect(json).not.toContain(value);
		expect(await rowNow(fx, seeded.id)).toEqual(seeded);
		expect(await turnCount(fx, seeded.id)).toBe(0);
		expect(await tasksOn(fx, seeded.id)).toEqual(tasksBefore);
		expect(await spoolLines(fx)).toEqual(before);
	});
});
