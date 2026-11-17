// OP-27 (final review FR-3, the reviewer's FR-E): a number that was EVER confirmed for the contact
// is never withdrawn as card digits, whatever details saves follow (today the check reads only the
// latest save that names the phone, so a later unverified save of the same number unprotects a
// confirmed raw number).
// - OP-27a, at the service: a confirmed number, then unverified saves naming it again, then a
//   withdrawal with its digits. Raw fails today; E.164 is a regression pin (phone_verified_at).
// - OP-27b, on a resumed call through real sessions: session 1 confirms the number; session 2
//   (database up) takes the same digits at the fallback's bounded close (an unverified save), the
//   database goes, and the caller says the rest of a card that starts with those digits; replay
//   redacts session 2's row by its identity and must still keep the confirmed number. The raw
//   confirmation stands in for the model's confirmed save (the fallback confirms only E.164).
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import { withdrawCallPhone } from "../../../src/services/phone_withdrawal.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { createTestDeps, type TestDeps } from "./support.js";
import {
	boundedCloseWith,
	CANADA,
	confirmedReadBack,
	luhnNumber,
	MODEL_DOWN,
	NUMBER_DIGITS,
	NUMBER_E164,
	NUMBER_SPOKEN,
	phonesOf,
	replayUp,
	rowsOf,
	speakIn,
	withdrawalsOf,
} from "./w2_13r4_support.js";

let deps: TestDeps | undefined;
let h: Harness | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

describe("OP-27 (FR-3): a number ever confirmed is never withdrawn", () => {
	for (const form of ["raw", "e164"] as const)
		test(`OP-27a${form === "e164" ? " regression pin" : ""} (${form}, the reviewer's FR-E): confirmed, then saved unverified twice, then a withdrawal with its digits: kept`, async () => {
			const d = await createTestDeps(form === "e164" ? CANADA : {});
			deps = d;
			const { call } = await startCall(d, {
				provider: "testvoice",
				provider_call_id: `pc-r4-fr-e-${form}`,
				from_e164: null,
				to_e164: null,
				is_simulated: false,
			});
			await appendTurn(d, call.id, {
				role: "caller",
				kind: "speech",
				text: NUMBER_SPOKEN,
			});
			const phone =
				form === "raw"
					? [{ phone_raw: "416 555 0177" }, { phone_raw: NUMBER_DIGITS }]
					: [{ phone_e164: NUMBER_E164 }, { phone_e164: NUMBER_E164 }];
			await saveConfirmedCallerDetails(d, call.id, {
				full_name: "Ana Lima",
				...phone[0],
			});
			await saveUnverifiedCallerDetails(d, call.id, phone[0] ?? {});
			await saveUnverifiedCallerDetails(d, call.id, phone[1] ?? {});
			const before = await phonesOf(d.db);
			expect(
				before[0]?.raw ?? before[0]?.e164,
				"the number is stored (precondition)",
			).not.toBeNull();
			const removed = await withdrawCallPhone(d, call.id, [NUMBER_DIGITS]);
			expect.soft(removed, "nothing withdrawn").toBe(false);
			expect.soft(await phonesOf(d.db)).toEqual(before);
			expect.soft(await withdrawalsOf(d.db)).toBe(0);
		});

	for (const form of ["raw", "e164"] as const)
		test(`OP-27b${form === "e164" ? " regression pin" : ""} (${form}, a resumed call): confirmed in session 1, saved again unverified in session 2, then card digits masked in session 2's identified row at replay: kept`, async () => {
			const x = await openSession({
				is_simulated: false,
				...(form === "e164" ? { config: CANADA } : {}),
				steps:
					form === "raw"
						? [{ events: say("Okay.") }, ...MODEL_DOWN]
						: MODEL_DOWN,
			});
			h = x;
			await collect(x.session.greet());
			if (form === "raw") {
				await speakIn(x.session, NUMBER_SPOKEN);
				// The model's save_caller_details, committed after the caller confirmed it.
				await saveConfirmedCallerDetails(x.services, x.session.callId, {
					phone_raw: "416 555 0177",
				});
			} else await confirmedReadBack(x.session, NUMBER_SPOKEN);
			await x.session.end("caller_hangup");
			const confirmed = await phonesOf(x.db);
			expect(
				confirmed[0]?.raw ?? confirmed[0]?.e164,
				"session 1 stored the confirmed number (precondition)",
			).not.toBeNull();
			const s2 = x.another();
			await collect(s2.greet());
			await boundedCloseWith(s2, NUMBER_SPOKEN);
			const before = await phonesOf(x.db);
			x.outage.goDown();
			const card = luhnNumber(NUMBER_DIGITS);
			await speakIn(s2, `${card.slice(10, 12)} ${card.slice(12)} thanks`);
			await s2.end("caller_hangup");
			await replayUp(x);
			expect(
				(await rowsOf(x.db, x.session.callId)).some(
					(r) => r.text === `it's ${CARD_REDACTION_MARK}`,
				),
				"the card was recognised and a row redacted at replay (the path ran)",
			).toBe(true);
			expect
				.soft(await phonesOf(x.db), "the confirmed number is kept")
				.toEqual(before);
			expect.soft(await withdrawalsOf(x.db)).toBe(0);
		});
});
