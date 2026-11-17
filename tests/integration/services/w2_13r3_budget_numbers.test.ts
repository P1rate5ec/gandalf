// OP-20 (re-review ER-2), by outcome, not by algorithm: when a spool record spends the turn
// merge's comparison budget, ordinary numbers in every other stored row are intact after replay
// (a phone number spoken in a turn, a street address, an amount, a year, an order number, a
// unit and street number); a confirmed number and a caller ID are never withdrawn, nor a stated
// number whose digits were never proven part of a card; and the stored half of a card IS still
// redacted in every store, one row for it. The same checks for a record that does not spend the
// budget are regression pins. The setup is the reviewer's probe er_outage.test.ts (ER-O2): a
// call with about 100 stored caller rows and a phone, then a second session's record of the same
// call with 200 redacted caller turns, none stored.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { callTurns, contacts } from "../../../src/db/schema.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { ListingSpool } from "./w2_13r_support.js";
import { cardDigitsInDatabase, FIRST_GROUP, ONES } from "./w2_13r2_support.js";

/** Rows that hold ordinary numbers: none may change. */
const ORDINARY = [
	"my number is 416 555 0101",
	"I live at 1234 Maple Street",
	"the quote was 2500 dollars",
	"we built it in 1998",
	"unit 12, 45 King St",
	"order 98765",
];
const HALF = () => `my card is ${FIRST_GROUP} ${ONES}`;
const HALF_REDACTED = `my card is ${CARD_REDACTION_MARK}`;
const LINE = "+14165550101";

type PhoneKind =
	| "confirmed e164"
	| "confirmed raw"
	| "stated, never part of a card"
	| "caller ID";
const KINDS: PhoneKind[] = [
	"confirmed e164",
	"confirmed raw",
	"stated, never part of a card",
	"caller ID",
];

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

async function phoneOf(d: TestDeps) {
	const [contact] = await d.db.select().from(contacts);
	return {
		e164: contact?.phoneE164 ?? null,
		raw: contact?.phoneRaw ?? null,
		verified: contact?.phoneVerifiedAt !== null,
		ownership: contact?.phoneOwnership ?? null,
	};
}

/**
 * A live call: the ordinary rows, the stored half of a card, `filler` more caller rows, and a
 * phone of `kind`. Then a second session's record of the call: `redacted` caller turns holding
 * a redaction mark (none stored), the half's redacted form LAST, so a spent budget reaches it
 * unchecked. Returns the call id and the phone as stored before the replay.
 */
async function replayOver(
	kind: PhoneKind,
	filler: number,
	redacted: number,
): Promise<{
	call_id: string;
	phoneBefore: Awaited<ReturnType<typeof phoneOf>>;
}> {
	const d = await createTestDeps({ locale: { default_country: "CA" } });
	deps = d;
	const { call } = await startCall(d, {
		provider: "testvoice",
		provider_call_id: "pc-budget-numbers",
		from_e164: kind === "caller ID" ? LINE : null,
		to_e164: null,
		is_simulated: false,
	});
	const say = (text: string) =>
		appendTurn(d, call.id, { role: "caller", kind: "speech", text });
	for (const text of ORDINARY) await say(text);
	await say(HALF());
	for (let i = 0; i < filler; i++) await say(`earlier words ${i}`);
	switch (kind) {
		case "confirmed e164":
			await saveConfirmedCallerDetails(d, call.id, {
				full_name: "Ana Lima",
				phone_e164: LINE,
			});
			break;
		case "confirmed raw":
			await saveConfirmedCallerDetails(d, call.id, {
				full_name: "Ana Lima",
				phone_raw: "416 555 0101",
			});
			break;
		case "stated, never part of a card":
			await saveUnverifiedCallerDetails(d, call.id, {
				full_name: "Ana Lima",
				phone_e164: LINE,
			});
			break;
		case "caller ID":
			await saveUnverifiedCallerDetails(d, call.id, {
				full_name: "Ana Lima",
				phone_e164: LINE,
			});
			break;
	}
	const phoneBefore = await phoneOf(d);
	expect(
		phoneBefore.e164 ?? phoneBefore.raw,
		"the phone was saved (precondition)",
	).not.toBeNull();
	const record: SpoolRecord = {
		spool_id: "00000000-0000-4000-8000-0000000000c1",
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: "pc-budget-numbers",
			from_e164: kind === "caller ID" ? LINE : null,
			to_e164: null,
		},
		captured: {},
		turns: [
			...Array.from({ length: redacted }, (_, k) => ({
				role: "caller" as const,
				text: `item ${"x".repeat(k % 7)}${k} ${CARD_REDACTION_MARK}`,
			})),
			{ role: "caller", text: HALF_REDACTED },
		],
		reason: "database_unavailable",
	};
	const report = await replaySpool(new ListingSpool([record]), d);
	expect(report.failed).toEqual([]);
	return { call_id: call.id, phoneBefore };
}

async function expectOutcome(
	call_id: string,
	phoneBefore: Awaited<ReturnType<typeof phoneOf>>,
): Promise<void> {
	const d = deps;
	if (d === undefined) throw new Error("no deps");
	const texts = (
		await d.db.select().from(callTurns).where(eq(callTurns.callId, call_id))
	).map((t) => t.text);
	for (const text of ORDINARY)
		expect
			.soft(
				texts.filter((t) => t === text),
				`intact, once: ${text}`,
			)
			.toHaveLength(1);
	expect
		.soft(
			texts.filter((t) => t.startsWith("my card is")),
			"one row for the half card",
		)
		.toEqual([HALF_REDACTED]);
	expect.soft(await cardDigitsInDatabase(d.db)).toEqual([]);
	expect
		.soft(await phoneOf(d), "the phone is never withdrawn")
		.toEqual(phoneBefore);
}

describe("OP-20 (ER-2): a spent comparison budget masks only what was proven a card", () => {
	for (const kind of KINDS)
		test(`OP-20a budget spent (108 stored caller rows, 201 redacted record turns), phone ${kind}: ordinary numbers intact, the phone kept, the half card redacted once`, async () => {
			const { call_id, phoneBefore } = await replayOver(kind, 100, 200);
			await expectOutcome(call_id, phoneBefore);
		});

	for (const kind of KINDS)
		test(`OP-20b regression pin, budget NOT spent (12 stored caller rows, 6 redacted record turns), phone ${kind}: ordinary numbers intact, the phone kept, the half card redacted once`, async () => {
			const { call_id, phoneBefore } = await replayOver(kind, 5, 5);
			await expectOutcome(call_id, phoneBefore);
		});
});
