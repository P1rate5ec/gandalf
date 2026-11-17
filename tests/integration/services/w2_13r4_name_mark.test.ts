// OP-29 (found while probing round 4; the coordinator's ruling item 4): a caller turn that
// consists of, or contains, the card redaction mark is never taken as the caller's name, in the
// live fallback (the database up with the model down, and spool mode) and at replay (a record
// whose captured name holds the mark, as a session wrote it before this fix). No contact name
// ever contains the mark, in any capitalisation. Today the fallback takes "it's [card number
// removed]" as the name "[card Number Removed]" and replay saves it.
import { afterEach, describe, expect, test } from "vitest";
import { contacts } from "../../../src/db/schema.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { CARD, ListingSpool } from "./w2_13r_support.js";
import {
	CANADA,
	CAPTURED_E164,
	MODEL_DOWN,
	replayUp,
	speakIn,
	uuid,
} from "./w2_13r4_support.js";

const MARK = /card number removed/i;
const ANSWERS = [
	["consists of the mark", `it's ${CARD}`],
	["contains the mark", `my name is Zorbo Testcaller and my card is ${CARD}`],
] as const;

let h: Harness | undefined;
let deps: TestDeps | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	await deps?.close();
	deps = undefined;
});

async function contactNames(db: Harness["db"]): Promise<string[]> {
	return (await db.select().from(contacts)).flatMap((c) =>
		c.fullName === null ? [] : [c.fullName],
	);
}

describe("OP-29: the redaction mark is never a name", () => {
	for (const [label, answer] of ANSWERS) {
		test(`OP-29a spool mode, the answer to "your name" ${label}: neither the record nor, after replay, any contact holds the mark as a name`, async () => {
			const x = await openSession({ is_simulated: false, config: CANADA });
			h = x;
			x.outage.goDown();
			await collect(x.session.greet());
			await speakIn(x.session, answer);
			await speakIn(x.session, "no");
			await speakIn(x.session, "416 555 0188");
			await speakIn(x.session, "yes");
			await x.session.end("caller_hangup");
			expect(x.spool.records.length, "spooled (precondition)").toBeGreaterThan(
				0,
			);
			for (const record of x.spool.records)
				expect
					.soft(record.captured.name ?? "", "captured name")
					.not.toMatch(MARK);
			await replayUp(x);
			for (const name of await contactNames(x.db))
				expect.soft(name, "contact name").not.toMatch(MARK);
		});

		test(`OP-29b database up, model down (the live fallback), the answer to "your name" ${label}: no contact holds the mark as a name`, async () => {
			const x = await openSession({
				is_simulated: false,
				config: CANADA,
				steps: MODEL_DOWN,
			});
			h = x;
			await collect(x.session.greet());
			await speakIn(x.session, "I need a roofer");
			await speakIn(x.session, answer);
			await speakIn(x.session, "no");
			await speakIn(x.session, "416 555 0188");
			await speakIn(x.session, "yes");
			await x.session.end("caller_hangup");
			expect(
				(await x.db.select().from(contacts)).length,
				"a contact was saved (precondition)",
			).toBeGreaterThan(0);
			for (const name of await contactNames(x.db))
				expect.soft(name, "contact name").not.toMatch(MARK);
		});
	}

	for (const name of [
		"[card Number Removed]",
		`Zorbo ${CARD_REDACTION_MARK}`,
		CARD_REDACTION_MARK.toUpperCase(),
	])
		test(`OP-29c at replay, a record whose captured name is "${name}": no contact name holds the mark, and the rest of the record is applied`, async () => {
			const d = await createTestDeps(CANADA);
			deps = d;
			const report = await replaySpool(
				new ListingSpool([
					{
						spool_id: uuid(0x4290),
						recorded_at: START.toISOString(),
						call: {
							provider: "testvoice",
							provider_call_id: "pc-r4-name-mark",
							from_e164: null,
							to_e164: null,
						},
						captured: { name, phone: CAPTURED_E164 },
						turns: [{ role: "caller", text: "please call me back" }],
						reason: "database_unavailable",
					},
				]),
				d,
			);
			expect(report.failed).toEqual([]);
			expect(report.imported).toBe(1);
			const rows = await d.db.select().from(contacts);
			for (const row of rows)
				expect.soft(row.fullName ?? "", "contact name").not.toMatch(MARK);
			expect
				.soft(
					rows.map((r) => r.phoneE164),
					"the number is still saved",
				)
				.toEqual([CAPTURED_E164]);
		});
});
