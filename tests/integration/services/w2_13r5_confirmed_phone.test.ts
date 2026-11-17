// OP-30 (review GR-1): a confirmed phone, raw or E.164, is never overwritten by an unverified
// save and never withdrawn; an unverified phone is ALWAYS withdrawn when its digits prove to be
// part of a card, whether or not the contact also holds a confirmed phone (w2_13r5_support.ts).
// The reviewer's sequence, through real sessions: the caller confirms a number through the
// model's read-back, the model goes, the fallback's bounded close takes 12 card digits as the
// phone, the caller says the last group.
// - OP-30a: database up. Today the shipped configuration overwrites the confirmed raw number with
//   the card digits and keeps them; with a default country the digits stay beside the number.
// - OP-30b: the database goes after the confirmation and a replay runs in the middle of the call.
//   Today the shipped configuration's replay overwrites the confirmed raw number with the digits;
//   with a default country the digits never reach the contact (a regression pin; the task body
//   is OP-31's).
// - OP-30c: the number was confirmed on an EARLIER call. A later call reaches the same contact
//   only through the calling line (the caller confirmed "the number you're calling from"); there
//   the card digits stay today. A number confirmed only as stated does not link a later call
//   (that call makes its own contact): a regression pin.
// - OP-30d: a second, ordinary number after the confirmed one: the confirmed number survives; the
//   second is kept in the transcript turn (today, and by the ruling), never in a task.
// - OP-30e: the same rule at the services.
import { afterEach, describe, expect, test } from "vitest";
import { contacts } from "../../../src/db/schema.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { startCall } from "../../../src/services/calls.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import { withdrawCallPhone } from "../../../src/services/phone_withdrawal.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	CALLER,
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { createTestDeps, type TestDeps } from "./support.js";
import {
	CARD_LAST_GROUP,
	CARD_TWELVE,
	FileMirror,
	spoolDir,
} from "./w2_13r_support.js";
import { cardDigitsIn, cardDigitsInDatabase } from "./w2_13r2_support.js";
import {
	boundedCloseWith,
	CANADA,
	MODEL_DOWN,
	phonesOf,
	rowsOf,
	speakIn,
} from "./w2_13r4_support.js";
import {
	CONFIGS,
	CONFIRMED_SPOKEN,
	confirmByModel,
	confirmThenModelDown,
	digitsInTasksAndAudit,
	SECOND_DIGITS,
	SECOND_SPOKEN,
	tasksOf,
} from "./w2_13r5_support.js";

const TWELVE_DIGITS = CARD_TWELVE.replace(/\D/g, "");

let h: Harness | undefined;
let deps: TestDeps | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	await deps?.close();
	deps = undefined;
	tmp?.remove();
	tmp = undefined;
});

/** A row of the call now holds the redaction mark: the card was recognised (the path ran). */
async function expectCardRecognised(x: Harness, call_id: string) {
	expect(
		(await rowsOf(x.db, call_id)).some((r) =>
			r.text.includes(CARD_REDACTION_MARK),
		),
		"the card was recognised and its turn redacted (precondition)",
	).toBe(true);
}

async function contactDigits(x: Harness): Promise<string[]> {
	return cardDigitsIn("contacts", await x.db.select().from(contacts));
}

describe("OP-30 (GR-1): a confirmed phone is kept, an unverified one made of card digits is withdrawn", () => {
	for (const [label, config] of CONFIGS) {
		test(`OP-30a database up (${label}): confirmed, then 12 card digits at the bounded close, then the last group: the confirmed number is kept as it was and no card digit is stored`, async () => {
			const x = await openSession({
				is_simulated: false,
				config,
				steps: confirmThenModelDown(CONFIRMED_SPOKEN),
			});
			h = x;
			await confirmByModel(x.session, x);
			const confirmed = await phonesOf(x.db);
			await boundedCloseWith(x.session, CARD_TWELVE);
			await speakIn(x.session, CARD_LAST_GROUP);
			await x.session.end("caller_hangup");
			await expectCardRecognised(x, x.session.callId);
			expect
				.soft(await phonesOf(x.db), "the confirmed number, nothing else")
				.toEqual(confirmed);
			expect.soft(await cardDigitsInDatabase(x.db)).toEqual([]);
		});

		test(`OP-30b${config === CANADA ? " regression pin" : ""} a replay in the middle of the call (${label}): confirmed, the database goes, 12 card digits at the bounded close, replay, the last group, replay: the confirmed number is kept and the contact holds no card digit`, async () => {
			const x = await openSession({
				is_simulated: false,
				config,
				steps: confirmThenModelDown(CONFIRMED_SPOKEN),
			});
			h = x;
			await confirmByModel(x.session, x);
			const confirmed = await phonesOf(x.db);
			x.outage.goDown();
			await boundedCloseWith(x.session, CARD_TWELVE);
			x.outage.goUp();
			tmp = spoolDir("w2-13r5-op30b-");
			const mirror = new FileMirror(x, tmp.dir);
			await mirror.sync();
			const first = await replaySpool(mirror.spool, x.services);
			expect(first.failed).toEqual([]);
			expect(first.imported, "the mid-call replay imported").toBe(1);
			x.outage.goDown();
			await speakIn(x.session, CARD_LAST_GROUP);
			await x.session.end("caller_hangup");
			x.outage.goUp();
			await mirror.sync();
			expect((await replaySpool(mirror.spool, x.services)).failed).toEqual([]);
			await expectCardRecognised(x, x.session.callId);
			expect
				.soft(await phonesOf(x.db), "the confirmed number, nothing else")
				.toEqual(confirmed);
			expect.soft(await contactDigits(x)).toEqual([]);
		});

		test(`OP-30c a number confirmed on an EARLIER call as the calling line (${label}): the later call's 12 card digits at the bounded close, then the last group: the line number is kept and no card digit is stored`, async () => {
			const x = await openSession({
				is_simulated: false,
				config,
				steps: [...MODEL_DOWN, ...MODEL_DOWN],
			});
			h = x;
			await collect(x.session.greet());
			await speakIn(x.session, "I need a roofer");
			await speakIn(x.session, "my name is Zorbo Testcaller");
			// "Is the number you're calling from the best one to reach you?"
			await speakIn(x.session, "yes");
			await x.session.end("caller_hangup");
			const first = await phonesOf(x.db);
			expect(first, "call 1 confirmed the line (precondition)").toEqual([
				{ e164: CALLER, raw: null, verified: true, ownership: "caller_id" },
			]);
			const later = x.another({ provider_call_id: "call-2" });
			await collect(later.greet());
			await boundedCloseWith(later, CARD_TWELVE);
			await speakIn(later, CARD_LAST_GROUP);
			await later.end("caller_hangup");
			await expectCardRecognised(x, later.callId);
			expect
				.soft(await phonesOf(x.db), "the line number, nothing else")
				.toEqual(first);
			expect.soft(await cardDigitsInDatabase(x.db)).toEqual([]);
		});

		if (config !== CANADA)
			test(`OP-30c a RAW number confirmed on an earlier call that also confirmed the calling line (${label}): the later call's 12 card digits, then the last group: both confirmed numbers are kept and no card digit is stored`, async () => {
				const x = await openSession({
					is_simulated: false,
					config,
					steps: [...confirmThenModelDown(CONFIRMED_SPOKEN), ...MODEL_DOWN],
				});
				h = x;
				await confirmByModel(x.session, x);
				await speakIn(x.session, "I need a roofer");
				await speakIn(x.session, "my name is Zorbo Testcaller");
				await speakIn(x.session, "yes");
				await x.session.end("caller_hangup");
				const first = await phonesOf(x.db);
				expect(first, "call 1 confirmed both (precondition)").toEqual([
					{
						e164: CALLER,
						raw: CONFIRMED_SPOKEN.replace(/\D/g, ""),
						verified: true,
						ownership: "caller_id",
					},
				]);
				const later = x.another({ provider_call_id: "call-2" });
				await collect(later.greet());
				await boundedCloseWith(later, CARD_TWELVE);
				await speakIn(later, CARD_LAST_GROUP);
				await later.end("caller_hangup");
				await expectCardRecognised(x, later.callId);
				expect
					.soft(await phonesOf(x.db), "both confirmed numbers, nothing else")
					.toEqual(first);
				expect.soft(await cardDigitsInDatabase(x.db)).toEqual([]);
			});

		test(`OP-30c regression pin, a number confirmed on an earlier call as stated only (${label}): the later call makes its own contact; the earlier one is untouched and the later one's card digits are withdrawn`, async () => {
			const x = await openSession({
				is_simulated: false,
				config,
				steps: [...confirmThenModelDown(CONFIRMED_SPOKEN), ...MODEL_DOWN],
			});
			h = x;
			await confirmByModel(x.session, x);
			await x.session.end("caller_hangup");
			const first = await phonesOf(x.db);
			const later = x.another({ provider_call_id: "call-2" });
			await collect(later.greet());
			await boundedCloseWith(later, CARD_TWELVE);
			await speakIn(later, CARD_LAST_GROUP);
			await later.end("caller_hangup");
			await expectCardRecognised(x, later.callId);
			const after = await phonesOf(x.db);
			expect.soft(after[0], "the earlier contact").toEqual(first[0]);
			expect
				.soft(after.slice(1), "the later call's own contact")
				.toEqual([{ e164: null, raw: null, verified: false, ownership: null }]);
			expect.soft(await cardDigitsInDatabase(x.db)).toEqual([]);
		});

		test(`OP-30d${config === CANADA ? " regression pin" : ""} a second, ordinary number after the confirmed one (${label}): the confirmed number survives; the second is in the transcript turn, never in a task`, async () => {
			const x = await openSession({
				is_simulated: false,
				config,
				steps: confirmThenModelDown(CONFIRMED_SPOKEN),
			});
			h = x;
			await confirmByModel(x.session, x);
			const [confirmed] = await phonesOf(x.db);
			await boundedCloseWith(x.session, SECOND_SPOKEN);
			await x.session.end("caller_hangup");
			const [after] = await phonesOf(x.db);
			if (config === CANADA)
				// With a default country the confirmed number is the E.164 one; the raw field may keep
				// the second number unverified.
				expect
					.soft(
						{
							e164: after?.e164,
							verified: after?.verified,
							ownership: after?.ownership,
						},
						"the confirmed number",
					)
					.toEqual({
						e164: confirmed?.e164,
						verified: confirmed?.verified,
						ownership: confirmed?.ownership,
					});
			else expect.soft(after, "the confirmed raw number").toEqual(confirmed);
			expect
				.soft(
					(await rowsOf(x.db, x.session.callId)).filter(
						(r) => r.role === "caller" && r.text === SECOND_SPOKEN,
					),
					"the transcript turn holds the second number",
				)
				.toHaveLength(1);
			expect.soft(await digitsInTasksAndAudit(x.db, SECOND_DIGITS)).toEqual([]);
			expect
				.soft(
					(await tasksOf(x.db)).filter((t) => t.kind === "callback"),
					"the callback task (the lead)",
				)
				.toHaveLength(1);
		});
	}
});

describe("OP-30e (GR-1) at the services", () => {
	async function callOn(d: TestDeps, n: string) {
		const { call } = await startCall(d, {
			provider: "testvoice",
			provider_call_id: `pc-r5-op30e-${n}`,
			from_e164: null,
			to_e164: null,
			is_simulated: false,
		});
		return call.id;
	}

	test("OP-30e (shipped config) a confirmed raw number, then an unverified save of another number: the confirmed one is not overwritten", async () => {
		const d = await createTestDeps();
		deps = d;
		const call_id = await callOn(d, "1");
		await saveConfirmedCallerDetails(d, call_id, {
			full_name: "Ana Lima",
			phone_raw: CONFIRMED_SPOKEN,
		});
		const confirmed = await phonesOf(d.db);
		await saveUnverifiedCallerDetails(d, call_id, { phone_raw: SECOND_DIGITS });
		expect(await phonesOf(d.db)).toEqual(confirmed);
	});

	test("OP-30e (shipped config) a confirmed raw number, then an unverified save of 12 card digits, then their withdrawal: the confirmed number is kept and no card digit is stored", async () => {
		const d = await createTestDeps();
		deps = d;
		const call_id = await callOn(d, "2");
		await saveConfirmedCallerDetails(d, call_id, {
			full_name: "Ana Lima",
			phone_raw: CONFIRMED_SPOKEN,
		});
		const confirmed = await phonesOf(d.db);
		await saveUnverifiedCallerDetails(d, call_id, { phone_raw: TWELVE_DIGITS });
		await withdrawCallPhone(d, call_id, [TWELVE_DIGITS]);
		expect.soft(await phonesOf(d.db)).toEqual(confirmed);
		expect
			.soft(cardDigitsIn("contacts", await d.db.select().from(contacts)))
			.toEqual([]);
	});

	test("OP-30e (a default country) a confirmed E.164 number, then an unverified raw save of 12 card digits, then their withdrawal: the raw digits are withdrawn, the confirmed number kept", async () => {
		const d = await createTestDeps(CANADA);
		deps = d;
		const call_id = await callOn(d, "3");
		await saveConfirmedCallerDetails(d, call_id, {
			full_name: "Ana Lima",
			phone_e164: "+14165550177",
		});
		const confirmed = await phonesOf(d.db);
		await saveUnverifiedCallerDetails(d, call_id, { phone_raw: TWELVE_DIGITS });
		expect(
			(await phonesOf(d.db))[0]?.raw,
			"the digits were saved (precondition)",
		).toBe(TWELVE_DIGITS);
		expect
			.soft(await withdrawCallPhone(d, call_id, [TWELVE_DIGITS]))
			.toBe(true);
		expect.soft(await phonesOf(d.db)).toEqual(confirmed);
	});

	test("OP-30e regression pin: nothing confirmed, an unverified raw save of 12 card digits, then their withdrawal: withdrawn", async () => {
		const d = await createTestDeps();
		deps = d;
		const call_id = await callOn(d, "4");
		await saveUnverifiedCallerDetails(d, call_id, {
			full_name: "Ana Lima",
			phone_raw: TWELVE_DIGITS,
		});
		expect
			.soft(await withdrawCallPhone(d, call_id, [TWELVE_DIGITS]))
			.toBe(true);
		expect
			.soft(await phonesOf(d.db))
			.toEqual([{ e164: null, raw: null, verified: false, ownership: null }]);
	});
});
