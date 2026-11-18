// Fix round 1 check of the lane HR-1 to HR-5 (H1C-2, mutation R12): PIN that a replay keeps the
// HIGHEST session attempt already applied (`appliedAttempt`, spool_capture.ts), so an earlier
// attempt met after a later one is stale whatever came before it. The reviewer's A10 shape: three
// attempts of one session (one spool_id): attempt 1 an early record with nothing captured (as the
// model-turn spool write can produce), attempt 2 the record that holds the twelve card digits as
// the phone, attempt 3 the record that withdrew them; replayed in the order 1, 3, 2, under the
// shipped configuration (no default country) and with a default country. No run of the card's
// digits (the twelve, the full card, or eight in a row) on any contact, nor anywhere in the
// database (tasks, audit payloads and transcript rows included, as OP-31a scans); the call's
// callback task carries the fixed withdrawn sentence exactly once. With the lowest attempt kept,
// attempt 2 is not seen as stale after 1 and 3, and the twelve digits are saved on a contact.
// Card digits are assembled at run time.
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { contacts, tasks } from "../../../src/db/schema.js";
import { WITHDRAWN_PHONE_LINE } from "../../../src/services/withdrawn_phone_note.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import {
	CARD,
	CARD_LAST_GROUP,
	CARD_TWELVE,
	callByProviderId,
} from "./w2_13r_support.js";
import { cardDigitsIn, cardDigitsInDatabase } from "./w2_13r2_support.js";
import { speakIn } from "./w2_13r4_support.js";
import { CONFIGS } from "./w2_13r5_support.js";
import {
	closeHarnesses,
	openHarnesses,
	replayRecords,
} from "./w2_hr1r1_support.js";

afterEach(closeHarnesses);

const TWELVE_DIGITS = CARD_TWELVE.replace(/\D/g, "");
const CARD_DIGITS = CARD.replace(/\D/g, "");

/** HR-4's sequence, spooled from the start, with a name answer that captures no name. */
async function spooledSequence(config: unknown): Promise<Harness> {
	const x = await openSession({ is_simulated: false, config });
	openHarnesses.push(x);
	x.outage.goDown();
	await collect(x.session.greet());
	await speakIn(x.session, "4");
	await speakIn(x.session, "no");
	for (let i = 0; i < 5; i++) await speakIn(x.session, "hmm let me think");
	await speakIn(x.session, CARD_TWELVE);
	await speakIn(x.session, CARD_LAST_GROUP);
	await x.session.end("caller_hangup");
	x.outage.goUp();
	return x;
}

/** Each contact field holding the twelve digits, the full card, or eight card digits in a row. */
async function cardDigitsOnContacts(x: Harness): Promise<string[]> {
	const found: string[] = [];
	for (const c of await x.db.select().from(contacts)) {
		const fields = Object.entries(c).filter(
			(e): e is [string, string] => typeof e[1] === "string",
		);
		for (const [field, value] of fields) {
			const digits = value.replace(/\D/g, "");
			if (digits.includes(TWELVE_DIGITS) || digits.includes(CARD_DIGITS))
				found.push(`contact ${field}`);
		}
		found.push(...cardDigitsIn("contact", c));
	}
	return found;
}

/** How many times the fixed withdrawn sentence appears in the call's callback tasks. */
async function withdrawnSentences(x: Harness): Promise<number> {
	const call = await callByProviderId(x.db, "call-1");
	const callbacks = (await x.db.select().from(tasks)).filter(
		(t) => t.kind === "callback" && t.callId === call.id,
	);
	expect
		.soft(callbacks.length, "a callback task for the call")
		.toBeGreaterThan(0);
	return callbacks
		.flatMap((t) => (t.body ?? "").split("\n"))
		.filter((line) => line === WITHDRAWN_PHONE_LINE).length;
}

describe("H1C-2 PIN (R12): the highest attempt applied decides what is stale", () => {
	for (const [label, config] of CONFIGS)
		test(`PIN (R12) ${label}: three attempts of one session, the first with nothing captured, replayed 1, 3, 2: no card digits on a contact, in a task, audit payload or transcript row; the withdrawn sentence exactly once`, async () => {
			const x = await spooledSequence(config);
			const written = [...x.spool.records];
			expect(
				written.map((r) => r.attempt),
				"the session wrote two attempts (precondition)",
			).toEqual([1, 2]);
			const [holding, withdrew] = written as [SpoolRecord, SpoolRecord];
			expect(
				JSON.stringify(holding.captured).replace(/\D/g, ""),
				"the earlier attempt holds the twelve digits (precondition)",
			).toContain(TWELVE_DIGITS);
			const first: SpoolRecord = {
				...holding,
				captured: {},
				turns: holding.turns.slice(0, 3),
				attempt: 1,
			};
			const second: SpoolRecord = { ...holding, attempt: 2 };
			const third: SpoolRecord = { ...withdrew, attempt: 3 };
			for (const record of [first, third, second])
				await replayRecords(x, [record]);
			expect
				.soft(await cardDigitsOnContacts(x), "card digits on a contact")
				.toEqual([]);
			expect
				.soft(await cardDigitsInDatabase(x.db), "card digits stored")
				.toEqual([]);
			expect
				.soft(await withdrawnSentences(x), "the withdrawn sentence")
				.toBe(1);
		});
});
