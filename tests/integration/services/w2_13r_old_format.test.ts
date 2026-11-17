// Rebuild of task 13c (D-024, D-053), OP-6, the older record format (13c review, second gap,
// R13C-2). The older formats in this repository are today's record shape (SpoolRecord in
// src/adapters/spool/port.ts: a flat `turns` list that says nothing about which turns were
// already stored live) and the pre-task-13b shape (the same, without `urgent` and `simulated`).
// Spool lines in either shape can be in a spool file when the fix is deployed, and the fix may
// add fields of its own. A record in such a format is filed by what it says, never by its
// position in the file or its turns' positions: each of its turns is stored exactly once
// whether or not a stored row sits at the same position.
//
// The call row already holds turns stored live (a call resumed after a brain restart reuses the
// provider call id, as the 13c review describes). Today replay stores nothing from a record when
// the call has any turn (R13B-3), so OP-6c and OP-6d fail; OP-6e passes today (regression pin).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	expectEachTurnOnce,
	linesOf,
	NAME,
	type Pair,
	PHONE,
	pair,
	spoolDir,
	storedPairs,
} from "./w2_13r_support.js";

const GREETING = {
	role: "assistant" as const,
	text: "You're speaking with an automated assistant. How can I help?",
};
const STORED = { role: "caller" as const, text: "I need my gutters cleaned" };
const SPOOLED = {
	role: "caller" as const,
	text: "actually the downspout fell off the wall",
};
const LATER = { role: "caller" as const, text: "it happened in the storm" };

let deps: TestDeps;
let tmp: ReturnType<typeof spoolDir>;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
	tmp = spoolDir("w2-13r-old-format-");
});
afterEach(async () => {
	await deps.close();
	tmp.remove();
});

/** The call row with the greeting and one caller turn stored live. */
async function liveRow(): Promise<string> {
	const { call } = await startCall(deps, {
		provider: "testvoice",
		provider_call_id: "pc-old-1",
		from_e164: PHONE,
		to_e164: null,
		is_simulated: false,
		actor: "system",
	});
	await appendTurn(deps, call.id, { ...GREETING, kind: "speech" });
	await appendTurn(deps, call.id, { ...STORED, kind: "speech" });
	return call.id;
}

/** A record in the older shape: today's fields, without `urgent` and `simulated` (as before 13b). */
function oldRecord(turns: SpoolRecord["turns"]): SpoolRecord {
	return {
		spool_id: "00000000-0000-4000-8000-00000000e601",
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: "pc-old-1",
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns,
		reason: "database_unavailable",
	};
}

async function replayFile(record: SpoolRecord) {
	await new FileLeadSpool(tmp.dir).append(record);
	const report = await replaySpool(new FileLeadSpool(tmp.dir), deps);
	expect(report.failed).toEqual([]);
	expect(report.corrupt_lines).toEqual([]);
	return report;
}

describe("OP-6: an older-format record is filed by what it says", () => {
	test("OP-6c: a caller turn at the position of a different stored caller turn is stored, and neither is lost or doubled", async () => {
		const callId = await liveRow();
		await replayFile(oldRecord([GREETING, SPOOLED]));
		const stored = await storedPairs(deps.db, callId);
		const expected: Pair[] = [pair(GREETING), pair(STORED), pair(SPOOLED)];
		for (const turn of expected)
			expect(
				stored.filter((s) => s === turn),
				`stored exactly once: ${turn}`,
			).toHaveLength(1);
		expect(stored).toHaveLength(3);
		expect(linesOf(tmp.file)).toEqual([]);
	});

	test("OP-6d: a record that repeats the live turns and adds one: only the new one is added", async () => {
		const callId = await liveRow();
		const record = oldRecord([GREETING, STORED, SPOOLED, LATER]);
		await replayFile(record);
		await expectEachTurnOnce(deps.db, callId, [record]);
		expect(await storedPairs(deps.db, callId)).toEqual(record.turns.map(pair));
	});

	test("OP-6e (regression pin): a record that only repeats what is stored adds nothing", async () => {
		const callId = await liveRow();
		const record = oldRecord([GREETING, STORED]);
		await replayFile(record);
		expect(await storedPairs(deps.db, callId)).toEqual([
			pair(GREETING),
			pair(STORED),
		]);
	});
});
