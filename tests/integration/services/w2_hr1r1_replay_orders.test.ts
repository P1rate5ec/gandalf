// H1R-2 (High; fix round 1, the coordinator's ruling F2): after any replay order, no card digits
// are stored on a contact, and the callback task's "withdrawn" sentence is true. The reviewer's
// sequence is HR-4's (the fallback's bounded close takes twelve card digits as the phone, then the
// caller says the last group and the card is recognised across the turns), with a name answer that
// captures no name ("4"), so no contact exists after the first import. The spool records are
// replayed (a) in reverse order, (b) the latest attempt only and then all, (c) one at a time with
// the latest first; each under the shipped configuration (no default country) and with a default
// country. In every case: no run of the card's digits (eight or more consecutive) in any contact
// field, task title or body, audit payload or transcript row (every table is scanned, as OP-31a
// does); the call's callback task carries the fixed withdrawn sentence exactly once. The fix may
// take either way the review names; only outcomes are asserted. Card digits are assembled at run
// time.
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
import { CANADA, speakIn } from "./w2_13r4_support.js";
import { CONFIGS } from "./w2_13r5_support.js";
import {
	closeHarnesses,
	openHarnesses,
	replayRecords,
} from "./w2_hr1r1_support.js";

afterEach(closeHarnesses);

const TWELVE_DIGITS = CARD_TWELVE.replace(/\D/g, "");
const CARD_DIGITS = CARD.replace(/\D/g, "");

/** The reviewer's sequence, spooled from the start, with a name answer that captures no name. */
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
	expect(
		x.spool.records.length,
		"more than one attempt (precondition)",
	).toBeGreaterThan(1);
	return x;
}

const ORDERS = {
	"in reverse order": async (x: Harness, records: SpoolRecord[]) => {
		await replayRecords(x, [...records].reverse());
	},
	"the latest attempt only, then all": async (
		x: Harness,
		records: SpoolRecord[],
	) => {
		await replayRecords(x, [records.at(-1) as SpoolRecord]);
		await replayRecords(x, records);
	},
	"one at a time, the latest first": async (
		x: Harness,
		records: SpoolRecord[],
	) => {
		for (const record of [...records].reverse())
			await replayRecords(x, [record]);
	},
} as const;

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

describe("H1R-2: whatever the replay order, no card digits stay on a contact and the withdrawn sentence is true", () => {
	// With a default country the twelve digits do not parse and are never stored: pins.
	for (const [label, config] of CONFIGS)
		for (const [order, replay] of Object.entries(ORDERS))
			test(`F2${config === CANADA ? " PIN" : ""} ${label}, replayed ${order}: no card digits on a contact, task, audit payload or transcript row; the withdrawn sentence exactly once`, async () => {
				const x = await spooledSequence(config);
				await replay(x, [...x.spool.records]);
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
