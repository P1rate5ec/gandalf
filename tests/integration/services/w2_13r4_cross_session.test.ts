// OP-24 (final review FR-1, the reviewer's FR-A and FR-B), through real sessions of one call: a
// first session stores its turns with the database up and ends; a second session of the same call
// (the same provider call id: a resumed call) spools. The second session never knew the first
// session's rows (no session loads stored turns, see w2_13r4_known_limits.test.ts), so its record
// carries no identity for them, and by the ruling ("turns carry their stored identity", rules 2 to
// 4) nothing of the first session is rewritten, masked, matched or withdrawn for it:
// - OP-24a (FR-A): the second session's spooled card turn never rewrites the first session's
//   "it's 416 555 0177" row, nor withdraws the number saved from it; it is stored as a new turn.
// - OP-24b (FR-B): the second session's spooled phone turn is never dropped against the first
//   session's already redacted card row, and the number it just captured is not withdrawn.
// - OP-24c: when the second session itself stored the first half of a card (it knows that row)
//   and spools the rest, replay redacts THAT row, never the first session's row of the same text,
//   and only then withdraws the unconfirmed number made of the masked digits.
// Today replay matches by "one is a redaction of the other" across sessions, so each fails.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { CARD } from "./w2_13r_support.js";
import { cardDigitsInDatabase } from "./w2_13r2_support.js";
import {
	boundedCloseWith,
	CANADA,
	CAPTURED_DIGITS,
	CAPTURED_E164,
	CAPTURED_SPOKEN,
	luhnNumber,
	MODEL_DOWN,
	NUMBER_DIGITS,
	NUMBER_E164,
	NUMBER_SPOKEN,
	phonesOf,
	replayUp,
	rowHolding,
	rowsOf,
	speakIn,
	textOfRow,
	withdrawalsOf,
} from "./w2_13r4_support.js";

const CARD_TURN = `it's ${CARD}`;
const CARD_TURN_REDACTED = `it's ${CARD_REDACTION_MARK}`;

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

type Form = "e164" | "raw";
const FORMS: Form[] = ["e164", "raw"];
type Start = "database down" | "database up, then lost";
const STARTS: Start[] = ["database down", "database up, then lost"];

/** A second session of the call (same provider call id), started as `start` says. */
async function resumed(x: Harness, start: Start) {
	const s2 = x.another();
	if (start === "database down") {
		x.outage.goDown();
		await collect(s2.greet());
	} else {
		await collect(s2.greet());
		x.outage.goDown();
	}
	return s2;
}

describe("OP-24 (FR-1): a second session's spooled turns never touch the first session's rows", () => {
	for (const form of FORMS)
		for (const start of STARTS)
			test(`OP-24a (FR-A, ${form}, second session ${start}): its card turn rewrites no first-session row and withdraws no number; it is stored as a new turn`, async () => {
				const x = await openSession({
					is_simulated: false,
					...(form === "e164" ? { config: CANADA } : {}),
					steps: MODEL_DOWN,
				});
				h = x;
				await collect(x.session.greet());
				// Session 1: the bounded close saves the stated number, unverified.
				await boundedCloseWith(x.session, NUMBER_SPOKEN);
				await x.session.end("caller_hangup");
				const call_id = x.session.callId;
				const row = await rowHolding(x.db, call_id, NUMBER_SPOKEN);
				const before = await phonesOf(x.db);
				expect(before, "session 1 saved the number (precondition)").toEqual([
					form === "e164"
						? {
								e164: NUMBER_E164,
								raw: null,
								verified: false,
								ownership: "stated",
							}
						: {
								e164: null,
								raw: NUMBER_DIGITS,
								verified: false,
								ownership: null,
							},
				]);
				// Session 2 of the same call: the caller reads a card; it is spooled.
				const s2 = await resumed(x, start);
				await speakIn(s2, CARD_TURN);
				await s2.end("caller_hangup");
				await replayUp(x);
				expect
					.soft(
						await textOfRow(x.db, row.id),
						"the first session's row is never rewritten",
					)
					.toBe(NUMBER_SPOKEN);
				expect
					.soft(await phonesOf(x.db), "its number is never withdrawn")
					.toEqual(before);
				expect.soft(await withdrawalsOf(x.db)).toBe(0);
				expect
					.soft(
						(await rowsOf(x.db, call_id)).filter(
							(r) => r.text === CARD_TURN_REDACTED,
						),
						"the second session's card turn is stored, once, as a new turn",
					)
					.toHaveLength(1);
				expect.soft(await cardDigitsInDatabase(x.db)).toEqual([]);
			});

	for (const form of FORMS)
		test(`OP-24b (FR-B, ${form}): a spooled phone turn is not dropped against the first session's redacted card row, and the number just captured is not withdrawn`, async () => {
			const x = await openSession({
				is_simulated: false,
				...(form === "e164" ? { config: CANADA } : {}),
				steps: [{ events: say("Okay.") }],
			});
			h = x;
			await collect(x.session.greet());
			// Session 1 (database up): the caller reads a card; it is stored redacted.
			await speakIn(x.session, CARD_TURN);
			await x.session.end("caller_hangup");
			const call_id = x.session.callId;
			const cardRow = await rowHolding(x.db, call_id, CARD_TURN_REDACTED);
			// Session 2, spooled from its start: the fallback captures a callback number.
			const s2 = await resumed(x, "database down");
			await speakIn(s2, "my name is Zorbo Testcaller");
			await speakIn(s2, "no");
			await speakIn(s2, CAPTURED_SPOKEN);
			await speakIn(s2, "yes");
			await s2.end("caller_hangup");
			await replayUp(x);
			expect
				.soft(
					(await rowsOf(x.db, call_id)).filter(
						(r) => r.text === CAPTURED_SPOKEN,
					),
					"the phone turn is stored, once",
				)
				.toHaveLength(1);
			expect
				.soft(
					await textOfRow(x.db, cardRow.id),
					"the card row is left as it is",
				)
				.toBe(CARD_TURN_REDACTED);
			expect
				.soft(await phonesOf(x.db), "the number just captured is kept")
				.toEqual([
					form === "e164"
						? {
								e164: CAPTURED_E164,
								raw: null,
								verified: false,
								ownership: "stated",
							}
						: {
								e164: null,
								raw: CAPTURED_DIGITS,
								verified: false,
								ownership: null,
							},
				]);
			expect.soft(await withdrawalsOf(x.db)).toBe(0);
		});

	for (const form of FORMS)
		test(`OP-24c (${form}): the resumed session's own half-card row is the one redacted (by its identity), never the first session's row of the same text; the unconfirmed number made of the masked digits is withdrawn`, async () => {
			const x = await openSession({
				is_simulated: false,
				...(form === "e164" ? { config: CANADA } : {}),
				steps: MODEL_DOWN,
			});
			h = x;
			await collect(x.session.greet());
			await boundedCloseWith(x.session, NUMBER_SPOKEN);
			await x.session.end("caller_hangup");
			const call_id = x.session.callId;
			// Session 2, database up: the same words at its own bounded close (its own row).
			const s2 = x.another();
			await collect(s2.greet());
			await boundedCloseWith(s2, NUMBER_SPOKEN);
			const both = (await rowsOf(x.db, call_id)).filter(
				(r) => r.text === NUMBER_SPOKEN,
			);
			expect(both, "one row per session (precondition)").toHaveLength(2);
			const [first, own] = both;
			// The database goes; the caller says the rest of a card that starts with those digits.
			x.outage.goDown();
			const card = luhnNumber(NUMBER_DIGITS);
			await speakIn(s2, `${card.slice(10, 12)} ${card.slice(12)} thanks`);
			await s2.end("caller_hangup");
			await replayUp(x);
			expect
				.soft(
					await textOfRow(x.db, own?.id ?? ""),
					"the resumed session's own row is redacted",
				)
				.toBe(CARD_TURN_REDACTED);
			expect
				.soft(
					await textOfRow(x.db, first?.id ?? ""),
					"the first session's row of the same text is never touched",
				)
				.toBe(NUMBER_SPOKEN);
			expect
				.soft(
					await phonesOf(x.db),
					"the unconfirmed number made of the masked digits is withdrawn",
				)
				.toEqual([{ e164: null, raw: null, verified: false, ownership: null }]);
		});
});
