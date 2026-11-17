// OP-20 (re-review ER-2), rewritten in round 4 for the ruling "turns carry their stored
// identity", by outcome. There is no budget any more: the budget-spent and budget-not-spent cases
// (OP-20a and OP-20b of round 3) are deleted and replaced by one case per kind of phone. A first
// session of the call stored rows holding ordinary numbers (a phone number spoken in a turn, a
// street address, an amount, a year, a unit and street number, an order number) and a phone; a
// resumed session stored the first twelve digits of a card (it knows that row), lost the
// database, and spooled a turn shaped like each ordinary row with its number masked, then the
// rest of the card. Its record is built as a session now writes it: `row_id` on every turn, its
// own stored row's id on that turn and fresh ids on the spooled turns. After replay:
// - every ordinary row is intact (the record has no identity for it), and each look-alike turn is
//   stored as a new turn;
// - the half card IS redacted (by its identity), no card digits stored anywhere;
// - a confirmed number (e164 or raw), the caller ID, and a stated number whose digits were never
//   masked in an identified row are never withdrawn; a stated number made of the digits masked
//   in the identified row is withdrawn.
// Today the look-alikes rewrite the first session's rows (content match across sessions) and the
// stated number is withdrawn.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { callTurns } from "../../../src/db/schema.js";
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
import {
	asSpoolRecord,
	CANADA,
	phonesOf,
	type SeamTurn,
	textOfRow,
	withdrawalsOf,
	withIds,
} from "./w2_13r4_support.js";

const M = CARD_REDACTION_MARK;
/** Rows of the first session that hold ordinary numbers, and the look-alike of each. */
const ORDINARY: [string, string][] = [
	["my number is 416 555 0101", `my number is ${M}`],
	["I live at 1234 Maple Street", `I live at ${M} Maple Street`],
	["the quote was 2500 dollars", `the quote was ${M} dollars`],
	["we built it in 1998", `we built it in ${M}`],
	["unit 12, 45 King St", `unit ${M}, ${M} King St`],
	["order 98765", `order ${M}`],
];
const TWELVE = [FIRST_GROUP, ONES, ONES].join(" ");
const HALF = () => `my card is ${TWELVE}`;
const HALF_REDACTED = `my card is ${M}`;
const LINE = "+14165550101";

type PhoneKind =
	| "confirmed e164"
	| "confirmed raw"
	| "stated, never masked in an identified row"
	| "caller ID"
	| "stated, made of the digits masked in the identified row";
const KINDS: PhoneKind[] = [
	"confirmed e164",
	"confirmed raw",
	"stated, never masked in an identified row",
	"caller ID",
	"stated, made of the digits masked in the identified row",
];

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

async function replayOver(kind: PhoneKind) {
	const d = await createTestDeps(CANADA);
	deps = d;
	const from = kind === "caller ID" ? LINE : null;
	const { call } = await startCall(d, {
		provider: "testvoice",
		provider_call_id: "pc-budget-numbers",
		from_e164: from,
		to_e164: null,
		is_simulated: false,
	});
	const say = (text: string) =>
		appendTurn(d, call.id, { role: "caller", kind: "speech", text });
	// Session 1.
	const ordinary: { id: string; text: string }[] = [];
	for (const [text] of ORDINARY)
		ordinary.push({ id: (await say(text)).id, text });
	switch (kind) {
		case "confirmed e164":
			await saveConfirmedCallerDetails(d, call.id, { phone_e164: LINE });
			break;
		case "confirmed raw":
			await saveConfirmedCallerDetails(d, call.id, {
				phone_raw: "416 555 0101",
			});
			break;
		case "stated, never masked in an identified row":
		case "caller ID":
			await saveUnverifiedCallerDetails(d, call.id, { phone_e164: LINE });
			break;
		case "stated, made of the digits masked in the identified row":
			break;
	}
	// Session 2 (resumed, database up): the first twelve digits of a card, stored.
	const half = await say(HALF());
	if (kind === "stated, made of the digits masked in the identified row")
		// The fallback's bounded close took the twelve digits as the callback number.
		await saveUnverifiedCallerDetails(d, call.id, {
			phone_raw: TWELVE.replace(/ /g, ""),
		});
	const phoneBefore = await phonesOf(d.db);
	expect(
		phoneBefore[0]?.e164 ?? phoneBefore[0]?.raw,
		"the phone was saved (precondition)",
	).toBeDefined();
	const turns: SeamTurn[] = [
		{ role: "caller", text: HALF_REDACTED, row_id: half.id },
		...ORDINARY.map(([, look]) => ({ role: "caller" as const, text: look })),
		{ role: "caller", text: `${M} thanks` },
	];
	const report = await replaySpool(
		new ListingSpool([
			asSpoolRecord({
				spool_id: "00000000-0000-4000-8000-0000000000c1",
				recorded_at: START.toISOString(),
				call: {
					provider: "testvoice",
					provider_call_id: "pc-budget-numbers",
					from_e164: from,
					to_e164: null,
				},
				captured: {},
				turns: withIds(turns, 0x2000),
				reason: "database_unavailable",
				attempt: 1,
			}),
		]),
		d,
	);
	expect(report.failed).toEqual([]);
	return { d, call_id: call.id, ordinary, half_id: half.id, phoneBefore };
}

describe("OP-20 (ER-2, round 4): only what the record identified is masked", () => {
	for (const kind of KINDS)
		test(`OP-20a phone ${kind}: ordinary numbers intact, the look-alikes stored, the known half redacted, the phone ${kind.startsWith("stated, made") ? "withdrawn" : "kept"}`, async () => {
			const { d, call_id, ordinary, half_id, phoneBefore } =
				await replayOver(kind);
			for (const row of ordinary)
				expect
					.soft(await textOfRow(d.db, row.id), `intact: ${row.text}`)
					.toBe(row.text);
			const texts = (
				await d.db.select().from(callTurns).where(eq(callTurns.callId, call_id))
			).map((t) => t.text);
			for (const [text, look] of ORDINARY) {
				expect
					.soft(
						texts.filter((t) => t === text),
						`once: ${text}`,
					)
					.toHaveLength(1);
				expect
					.soft(
						texts.filter((t) => t === look),
						`stored: ${look}`,
					)
					.toHaveLength(1);
			}
			expect
				.soft(await textOfRow(d.db, half_id), "the known half is redacted")
				.toBe(HALF_REDACTED);
			expect
				.soft(texts.filter((t) => t.startsWith("my card is")))
				.toEqual([HALF_REDACTED]);
			expect.soft(await cardDigitsInDatabase(d.db)).toEqual([]);
			if (kind === "stated, made of the digits masked in the identified row") {
				expect
					.soft(
						await phonesOf(d.db),
						"the number made of the card's digits is withdrawn",
					)
					.toEqual([
						{ e164: null, raw: null, verified: false, ownership: null },
					]);
				expect.soft(await withdrawalsOf(d.db)).toBe(1);
			} else {
				expect
					.soft(await phonesOf(d.db), "the phone is never withdrawn")
					.toEqual(phoneBefore);
				expect.soft(await withdrawalsOf(d.db)).toBe(0);
			}
		});
});
