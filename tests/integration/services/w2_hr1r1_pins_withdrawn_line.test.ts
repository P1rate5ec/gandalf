// Fix round 1 of the lane HR-1 to HR-5: pins for review mutations M23 and M24 (survived), on the
// HR-4 withdrawn sentence, through the spool import (a record that says `phone_withdrawn`).
// - M23 (decision 6, accepted): the sentence goes only on an OPEN or in-progress callback task; a
//   done or cancelled callback task (the team already acted) is left as it is. The task is closed
//   in the set-up the way the owner's side closes one (its status column).
// - M24: with a callback task body at the 2,000-character cap, the sentence still fits whole, the
//   need line (the first line) is not dropped, the body stays within the cap, and no digit appears.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { tasks } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { MAX_TEXT } from "../../../src/services/tasks.js";
import { WITHDRAWN_PHONE_LINE } from "../../../src/services/withdrawn_phone_note.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { callByProviderId, ListingSpool } from "./w2_13r_support.js";
import { uuid } from "./w2_13r4_support.js";

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

const PROVIDER_CALL_ID = "pc-hr1r1-pin-line";

function record(
	attempt: number,
	captured: SpoolRecord["captured"],
	phone_withdrawn?: true,
): SpoolRecord {
	return {
		spool_id: uuid(0x7701),
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: PROVIDER_CALL_ID,
			from_e164: null,
			to_e164: null,
		},
		captured,
		turns: [
			{ role: "caller", text: "please call me back", row_id: uuid(0x7710) },
			...(attempt > 1
				? [{ role: "caller" as const, text: "thanks", row_id: uuid(0x7711) }]
				: []),
		],
		reason: "database_unavailable",
		attempt,
		...(phone_withdrawn ? { phone_withdrawn } : {}),
	};
}

async function importAll(d: TestDeps, records: SpoolRecord[]): Promise<void> {
	const report = await replaySpool(new ListingSpool(records), d);
	expect(report.failed, "nothing failed").toEqual([]);
}

async function callbacksOf(d: TestDeps) {
	const call = await callByProviderId(d.db, PROVIDER_CALL_ID);
	return (
		await d.db.select().from(tasks).where(eq(tasks.callId, call.id))
	).filter((t) => t.kind === "callback");
}

describe("M23 PIN: the withdrawn sentence is not added to a done or cancelled callback task", () => {
	test("PIN (control) an open callback task gets the sentence once", async () => {
		const d = await createTestDeps();
		deps = d;
		await importAll(d, [record(1, { name: "Zorbo Testcaller" })]);
		await importAll(d, [record(2, { name: "Zorbo Testcaller" }, true)]);
		const lines = (await callbacksOf(d)).flatMap((t) =>
			(t.body ?? "").split("\n"),
		);
		expect(lines.filter((l) => l === WITHDRAWN_PHONE_LINE)).toHaveLength(1);
	});

	for (const status of ["done", "cancelled"] as const)
		test(`PIN (M23) a ${status} callback task is left as it is`, async () => {
			const d = await createTestDeps();
			deps = d;
			await importAll(d, [record(1, { name: "Zorbo Testcaller" })]);
			const [task] = await callbacksOf(d);
			if (task === undefined)
				throw new Error("no callback task (precondition)");
			await d.db.update(tasks).set({ status }).where(eq(tasks.id, task.id));
			await importAll(d, [record(2, { name: "Zorbo Testcaller" }, true)]);
			const [after] = (await callbacksOf(d)).filter((t) => t.id === task.id);
			expect(after?.status).toBe(status);
			expect(after?.body, `the ${status} task's body`).toBe(task.body);
		});
});

describe("M24 PIN: the sentence fits whole in a body at the cap", () => {
	test("PIN (M24) a need line that fills the body: the sentence is whole and last, the need line first, the body within the cap, no digit", async () => {
		const d = await createTestDeps();
		deps = d;
		const need = "the roof over the back porch leaks ".repeat(80);
		await importAll(d, [
			record(1, { name: "Zorbo Testcaller", need_summary: need }, true),
		]);
		const [task, ...rest] = await callbacksOf(d);
		expect(rest, "one callback task").toEqual([]);
		const body = task?.body ?? "";
		const lines = body.split("\n");
		expect.soft(body.length, "within the cap").toBeLessThanOrEqual(MAX_TEXT);
		expect
			.soft(lines[0]?.startsWith("Need: the roof"), "the need line first")
			.toBe(true);
		expect
			.soft(lines.at(-1), "the sentence whole and last")
			.toBe(WITHDRAWN_PHONE_LINE);
		expect
			.soft(
				lines.filter((l) => l === WITHDRAWN_PHONE_LINE),
				"once",
			)
			.toHaveLength(1);
		expect.soft(body.match(/\d/g) ?? [], "digits").toEqual([]);
	});
});
