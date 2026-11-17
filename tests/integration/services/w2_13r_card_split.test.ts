// Rebuild of task 13c (D-024, D-053), OP-4: card numbers split across inputs.
// - OP-4a (R13B-4): a card split across the outage boundary (the first half stored with the
//   database up, the second half said in spool mode) is redacted in every store at replay. Today
//   the stored first half is never rewritten.
// - OP-4b (R13B-5): a card split across two fallback answers (twelve digits accepted as the
//   callback number and read back, then the last group) is never kept as the callback phone, and
//   the read-back is redacted, in the spool record and in every store; in spool mode and with the
//   database up (model fallback). Today the capture and the read-back keep the digits.
// - OP-4c KNOWN LIMIT O-1 (wave 4): a card split over three inputs is not detected (the check is
//   pairwise). This pins TODAY's behaviour, so that a later change shows up here: the first part
//   stays in the stored transcript. It passes today by design.
//
// "Every store" is checked by digits, not by spelling: every string value of every row of every
// table, with everything but digits removed, must hold no eight-digit run of the card, so a
// read-back spelled "4 1 1, 1 1 1, ..." counts too.
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { Database } from "../../../src/db/client.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
	said,
	turnsOf,
} from "../../unit/receptionist/support.js";
import {
	CARD_FIRST_HALF,
	CARD_LAST_GROUP,
	CARD_SECOND_HALF,
	CARD_TWELVE,
	FileMirror,
	linesOf,
	NAME,
	spoolDir,
} from "./w2_13r_support.js";

/** Eight-digit runs of the Visa test number, as digits only. */
const CARD_DIGIT_RUNS = [`4${"1".repeat(7)}`, "1".repeat(8)];

let h: Harness | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	tmp?.remove();
	tmp = undefined;
});

function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text }));
}

function strings(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(strings);
	if (value !== null && typeof value === "object")
		return Object.values(value).flatMap(strings);
	return [];
}

/** Where card digits are, as "where: value" (digits only), in any string value of `value`. */
function cardDigitsIn(where: string, value: unknown): string[] {
	const found: string[] = [];
	for (const text of strings(value)) {
		const digits = text.replace(/\D/g, "");
		if (CARD_DIGIT_RUNS.some((run) => digits.includes(run)))
			found.push(`${where}: ${text}`);
	}
	return found;
}

/** Card digits in any string value of any row of any table. */
async function cardDigitsInDatabase(db: Database): Promise<string[]> {
	const tables = (await db.execute(
		sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`,
	)) as unknown as { rows: { table_name: string }[] };
	const found: string[] = [];
	for (const { table_name } of tables.rows) {
		const res = (await db.execute(
			sql.raw(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`),
		)) as unknown as { rows: { j: string }[] };
		for (const { j } of res.rows)
			found.push(...cardDigitsIn(table_name, JSON.parse(j)));
	}
	return found;
}

describe("OP-4: card numbers split across inputs", () => {
	test("OP-4a (R13B-4): a card split across the outage boundary is redacted in every store at replay", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }],
		});
		await collect(h.session.greet());
		expect(said(await speak(h, CARD_FIRST_HALF))).toEqual(["Okay."]);
		h.outage.goDown();
		await speak(h, CARD_SECOND_HALF);
		await h.session.end("caller_hangup");
		expect(cardDigitsIn("spool record", h.spool.records)).toEqual([]);
		h.outage.goUp();
		tmp = spoolDir("w2-13r-card-");
		const mirror = new FileMirror(h, tmp.dir);
		await mirror.sync();
		expect((await replaySpool(mirror.spool, h.services)).failed).toEqual([]);
		expect(await cardDigitsInDatabase(h.db)).toEqual([]);
		expect(cardDigitsIn("spool file", linesOf(tmp.file))).toEqual([]);
		// Not vacuous: the caller's own words around the card are still stored.
		const callerTexts = (await turnsOf(h.db, h.session.callId))
			.filter((t) => t.role === "caller")
			.map((t) => t.text);
		expect(callerTexts.filter((t) => t.includes("my card is"))).toHaveLength(1);
		expect(callerTexts.filter((t) => t.includes("thanks"))).toHaveLength(1);
	});

	test("OP-4b (R13B-5, spool mode): twelve card digits then the last group are never the callback phone, and the read-back is redacted", async () => {
		h = await openSession({ is_simulated: false });
		h.outage.goDown();
		await collect(h.session.greet());
		await speak(h, `my name is ${NAME}`);
		expect(said(await speak(h, "no")).at(-1)).toBe(LINES.fallback_ask_number);
		await speak(h, CARD_TWELVE);
		await speak(h, CARD_LAST_GROUP);
		await h.session.end("caller_hangup");
		const record = h.spool.records.at(-1);
		// The path ran: the record holds the name and the caller's turns.
		expect(record?.captured.name).toBe(NAME);
		expect(cardDigitsIn("captured", record?.captured)).toEqual([]);
		expect(cardDigitsIn("spool record", h.spool.records)).toEqual([]);
		h.outage.goUp();
		expect((await replaySpool(h.spool, h.services)).failed).toEqual([]);
		expect(await cardDigitsInDatabase(h.db)).toEqual([]);
	});

	test("OP-4b (R13B-5, database up, model fallback): the same answers are never stored as the phone, and the read-back is redacted", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [{ error: "unavailable" }, { error: "unavailable" }],
		});
		await collect(h.session.greet());
		expect(said(await speak(h, "I need a roofer")).at(-1)).toBe(
			LINES.fallback_ask_name,
		);
		await speak(h, `my name is ${NAME}`);
		expect(said(await speak(h, "no")).at(-1)).toBe(LINES.fallback_ask_number);
		await speak(h, CARD_TWELVE);
		await speak(h, CARD_LAST_GROUP);
		await h.session.end("caller_hangup");
		expect(await cardDigitsInDatabase(h.db)).toEqual([]);
	});

	test("OP-4c KNOWN LIMIT O-1 (wave 4): a card split over three inputs is not redacted today (pins today's behaviour)", async () => {
		h = await openSession({
			is_simulated: false,
			steps: [
				{ events: say("Okay.") },
				{ events: say("Go on.") },
				{ events: say("Thank you.") },
			],
		});
		await collect(h.session.greet());
		await speak(h, CARD_FIRST_HALF);
		await speak(h, CARD_LAST_GROUP);
		await speak(h, `${CARD_LAST_GROUP} thanks`);
		await h.session.end("caller_hangup");
		const callerTexts = (await turnsOf(h.db, h.session.callId))
			.filter((t) => t.role === "caller")
			.map((t) => t.text);
		// Today: the first part is kept as said. When wave 4 closes O-1, this pin must be replaced.
		expect(callerTexts[0]).toBe(CARD_FIRST_HALF);
		expect(callerTexts.slice(1)).toEqual([
			CARD_LAST_GROUP,
			`${CARD_LAST_GROUP} thanks`,
		]);
	});
});
