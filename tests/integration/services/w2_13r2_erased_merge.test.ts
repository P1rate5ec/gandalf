// OP-15 (review OR-5): a later spool attempt merged into a call whose data was erased (R-21,
// `contact:delete`) or whose transcript expired (the age purge) adds no words and no caller
// details back; the record is marked applied (it leaves the spool file and is not handed out
// again); and a later `contact:delete` behaves correctly (nothing of the caller is left
// anywhere). The two markers erasure writes are the ones in src/services/retention_markers.ts:
// DELETED (the contact erase) and EXPIRED (the transcript purge). Adopted from the reviewer's
// probe or_erasure.test.ts.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { callTurns, contacts } from "../../../src/db/schema.js";
import {
	deleteContactData,
	purgeExpiredTranscripts,
} from "../../../src/services/retention.js";
import { DELETED, EXPIRED } from "../../../src/services/retention_markers.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { callByProviderId, linesOf, spoolDir } from "./w2_13r_support.js";
import { rowsHolding } from "./w2_13r2_support.js";

let deps: TestDeps | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
	tmp?.remove();
	tmp = undefined;
});

const ADDRESS_WORDS = "I live at 12 Fake Street";
const LATE_WORDS = "and my dog is called Rex";
const CALLER_DATA = ["Zorbo", "Fake Street", "Rex", "4165550123"];

const first: SpoolRecord = {
	spool_id: "00000000-0000-4000-8000-0000000000e1",
	recorded_at: START.toISOString(),
	call: {
		provider: "testvoice",
		provider_call_id: "pc-erase",
		from_e164: "+14165550123",
		to_e164: null,
	},
	captured: { name: "Zorbo Testcaller", phone: "+14165550123" },
	turns: [
		{ role: "assistant", text: "Hello" },
		{ role: "caller", text: ADDRESS_WORDS },
	],
	reason: "database_unavailable",
};
/** The same call's later attempt (same spool_id): everything the first held, and more. */
const later: SpoolRecord = {
	...first,
	turns: [...first.turns, { role: "caller", text: LATE_WORDS }],
};

async function storedTexts(d: TestDeps, call_id: string): Promise<string[]> {
	return (
		await d.db.select().from(callTurns).where(eq(callTurns.callId, call_id))
	).map((t) => t.text);
}

/** The first attempt imported from a real spool file, then the later one written there. */
async function importedThenLater(): Promise<{
	spool: FileLeadSpool;
	call_id: string;
	d: TestDeps;
}> {
	tmp = spoolDir("w2-13r2-op15-");
	const d = await createTestDeps();
	deps = d;
	const spool = new FileLeadSpool(tmp.dir);
	await spool.append(first);
	const r1 = await replaySpool(spool, d);
	expect(r1.imported).toBe(1);
	const call = await callByProviderId(d.db, "pc-erase");
	return { spool, call_id: call.id, d };
}

/** The later attempt is applied without adding anything and is never handed out again. */
async function expectMarkedAppliedAddingNothing(
	spool: FileLeadSpool,
	d: TestDeps,
	call_id: string,
	marker: string,
): Promise<void> {
	await spool.append(later);
	const report = await replaySpool(spool, d);
	expect(report.failed).toEqual([]);
	expect(report.imported).toBe(0);
	expect(report.already_imported).toBe(1);
	const texts = await storedTexts(d, call_id);
	expect(texts.length, "no turn added").toBe(first.turns.length);
	expect(texts.every((t) => t === marker)).toBe(true);
	expect(linesOf(tmp?.file ?? ""), "the record left the spool file").toEqual(
		[],
	);
	const again = await replaySpool(spool, d);
	expect([again.imported, again.already_imported, again.failed]).toEqual([
		0,
		0,
		[],
	]);
}

describe("OP-15 (OR-5): a merge never undoes an erasure", () => {
	test("OP-15a the contact erase (DELETED): the later attempt adds no words or details, is marked applied, and a later contact:delete finds nothing left", async () => {
		const { spool, call_id, d } = await importedThenLater();
		const call = await callByProviderId(d.db, "pc-erase");
		const contact_id = call.contactId;
		expect(contact_id, "the import made a contact").not.toBeNull();
		expect((await deleteContactData(d, contact_id ?? "", "admin")).ok).toBe(
			true,
		);
		await expectMarkedAppliedAddingNothing(spool, d, call_id, DELETED);
		const live = (await d.db.select().from(contacts)).filter(
			(c) => c.deletedAt === null,
		);
		expect(live, "no contact made again from the record's details").toEqual([]);
		const repeat = await deleteContactData(d, contact_id ?? "", "admin");
		expect(repeat.ok).toBe(false);
		for (const data of CALLER_DATA)
			expect(await rowsHolding(d.db, data), data).toEqual([]);
	});

	test("OP-15b the transcript purge (EXPIRED): the later attempt adds no words, is marked applied, and a later contact:delete still erases everything", async () => {
		const { spool, call_id, d } = await importedThenLater();
		const days = d.config.retention.transcript_days;
		const now = new Date(START.getTime() + (days + 1) * 24 * 60 * 60 * 1000);
		d.clock.set(now);
		const purged = await purgeExpiredTranscripts(d, now);
		expect(purged.turns).toBe(first.turns.length);
		await expectMarkedAppliedAddingNothing(spool, d, call_id, EXPIRED);
		const call = await callByProviderId(d.db, "pc-erase");
		expect((await deleteContactData(d, call.contactId ?? "", "admin")).ok).toBe(
			true,
		);
		for (const data of CALLER_DATA)
			expect(await rowsHolding(d.db, data), data).toEqual([]);
	});
});
