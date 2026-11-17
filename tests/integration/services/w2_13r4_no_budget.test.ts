// OP-26 (final review FR-2): there is no comparison budget to spend. A first session left 300
// stored rows that look like a card read (half of them a redaction pair of the turns that follow,
// half only of the same shape); a resumed session stored the first half of a card (it knows that
// row) and spooled 300 look-alike turns, then the rest of the card. Built as that session's
// record now is: its own row carries the row's id; the look-alikes carry fresh ids (no row
// has them). After replay:
// - the session's half card is redacted (its digits are in no store);
// - not one of the first session's 300 rows is rewritten (the record has no identity for them);
// - every look-alike turn is stored (none dropped against a row it only resembles);
// - nothing is audited as a spent budget.
// Today the look-alikes spend the budget (an audited budget event) and rewrite the 150 paired
// rows of the first session. The half is redacted today only because its turn comes first in the
// record, as a session writes it; the reviewer's FR-D, with it last, shows it left unredacted (the
// cheap rule also masks the unit number beside it). Under the ruling its position cannot matter.
import { afterEach, describe, expect, test } from "vitest";
import { auditEvents } from "../../../src/db/schema.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { ListingSpool } from "./w2_13r_support.js";
import { cardDigitsInDatabase, FIRST_GROUP, ONES } from "./w2_13r2_support.js";
import {
	asSpoolRecord,
	rowsOf,
	type SeamTurn,
	textOfRow,
	uuid,
	withIds,
} from "./w2_13r4_support.js";

const M = CARD_REDACTION_MARK;
const LOOKS = 150;
/** Same shape, not a redaction pair of the look-alike turns (the punctuation differs). */
const shapeOnly = (k: number) =>
	`it's for unit ${1000 + k}, my card is ${2000 + k}?`;
/** A redaction pair of the look-alike turn (digit runs masked, nothing else changed). */
const paired = (k: number) =>
	`it's for unit ${3000 + k}, my card is ${4000 + k}!`;
const LOOK_ALIKE = `it's for unit ${M}, my card is ${M}!`;
const HALF = `it's for unit 1200, my card is ${[FIRST_GROUP, ONES, ONES].join(" ")}`;
const HALF_REDACTED = `it's for unit 1200, my card is ${M}`;

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

describe("OP-26 (FR-2): no budget to spend", () => {
	test("OP-26a 300 look-alike rows and turns: the known half is redacted, no unidentified row is touched, every turn is stored, no budget event", async () => {
		const d = await createTestDeps();
		deps = d;
		const { call } = await startCall(d, {
			provider: "testvoice",
			provider_call_id: "pc-r4-nobudget",
			from_e164: null,
			to_e164: null,
			is_simulated: false,
		});
		const say = (text: string) =>
			appendTurn(d, call.id, { role: "caller", kind: "speech", text });
		// Session 1.
		const first: { id: string; text: string }[] = [];
		for (let k = 0; k < LOOKS; k++) {
			const row = await say(shapeOnly(k));
			first.push({ id: row.id, text: shapeOnly(k) });
		}
		for (let k = 0; k < LOOKS; k++) {
			const row = await say(paired(k));
			first.push({ id: row.id, text: paired(k) });
		}
		// Session 2, database up: the first half of the card, stored; then the outage.
		const half = await say(HALF);
		const turns: SeamTurn[] = [
			{ role: "caller", text: HALF_REDACTED, row_id: half.id },
			...Array.from({ length: 2 * LOOKS }, () => ({
				role: "caller" as const,
				text: LOOK_ALIKE,
			})),
			{ role: "caller", text: `${M} and that is all` },
		];
		const report = await replaySpool(
			new ListingSpool([
				asSpoolRecord({
					spool_id: uuid(0x4260),
					recorded_at: START.toISOString(),
					call: {
						provider: "testvoice",
						provider_call_id: "pc-r4-nobudget",
						from_e164: null,
						to_e164: null,
					},
					captured: {},
					turns: withIds(turns, 0x2600),
					reason: "database_unavailable",
					attempt: 1,
				}),
			]),
			d,
		);
		expect(report.failed).toEqual([]);
		expect
			.soft(await textOfRow(d.db, half.id), "the known half is redacted")
			.toBe(HALF_REDACTED);
		expect.soft(await cardDigitsInDatabase(d.db)).toEqual([]);
		const rewritten: string[] = [];
		for (const row of first)
			if ((await textOfRow(d.db, row.id)) !== row.text)
				rewritten.push(row.text);
		expect
			.soft(rewritten, "no row without an identity is rewritten")
			.toEqual([]);
		const stored = (await rowsOf(d.db, call.id)).map((r) => r.text);
		expect
			.soft(
				stored.filter((t) => t === LOOK_ALIKE).length,
				"the look-alike turns are stored, none dropped against a row they resemble",
			)
			.toBe(2 * LOOKS);
		expect
			.soft(stored.filter((t) => t === `${M} and that is all`))
			.toHaveLength(1);
		const budget = (await d.db.select().from(auditEvents)).filter((a) =>
			a.action.includes("budget"),
		);
		expect.soft(budget, "no budget event").toEqual([]);
	});
});
