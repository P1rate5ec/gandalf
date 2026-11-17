// OP-17 (review OR-7), rewritten in round 4 for the ruling "turns carry their stored identity"
// (as revised by the coordinator: every turn has its id from the moment the session creates it).
// There is no comparison budget any more, so its cases (the planner's spent budget, the budget
// event) are deleted. What stays is the outcome: the half of a card is redacted in every store,
// one row for it, however many look-alike rows and turns the call holds. Records are built as a
// session now writes them (w2_13r4_support.ts: `row_id` on every turn).
// - OP-17a (regression pin): 200 stored rows of an earlier session holding a redaction mark and
//   100 spooled turns, the known half among them.
// - OP-17b: a call spooled from its start, a replay in the middle of the call (the half said but
//   not yet recognised), the rest of the card said later, replayed again: the half IS redacted in
//   every store (the row the first replay wrote carries the turn's id), no word lost or doubled.
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	CARD_FIRST_HALF,
	CARD_SECOND_HALF,
	callByProviderId,
	FileMirror,
	ListingSpool,
	linesOf,
	spoolDir,
	storedPairs,
} from "./w2_13r_support.js";
import {
	cardDigitsIn,
	cardDigitsInDatabase,
	FIRST_GROUP,
	ONES,
} from "./w2_13r2_support.js";
import {
	asSpoolRecord,
	CAPTURED_SPOKEN,
	rowIdOf,
	rowsOf,
	speakIn,
	textOfRow,
	withIds,
} from "./w2_13r4_support.js";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HALF = () => `my card is ${FIRST_GROUP} ${ONES}`;
const HALF_REDACTED = `my card is ${CARD_REDACTION_MARK}`;
const EARLIER = (k: number) => `earlier ${k} ${CARD_REDACTION_MARK}`;
const NEW_WORDS = (k: number) => `new words ${k}`;

let deps: TestDeps | undefined;
let h: Harness | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	tmp?.remove();
	tmp = undefined;
});

const base: Omit<SpoolRecord, "turns"> = {
	spool_id: id(0xb17),
	recorded_at: START.toISOString(),
	call: {
		provider: "testvoice",
		provider_call_id: "pc-budget",
		from_e164: null,
		to_e164: null,
	},
	captured: {},
	reason: "database_unavailable",
};

describe("OP-17 (OR-7, round 4): the half is redacted whatever else the call holds", () => {
	test("OP-17a regression pin: 200 look-alike stored rows and 100 spooled turns: the half the session knew is redacted, one row for it, no card digits, nothing else changed", async () => {
		const d = await createTestDeps();
		deps = d;
		const { call } = await startCall(d, {
			provider: "testvoice",
			provider_call_id: "pc-budget",
			from_e164: null,
			to_e164: null,
			is_simulated: false,
		});
		const say = (text: string) =>
			appendTurn(d, call.id, { role: "caller", kind: "speech", text });
		const earlier: { id: string; text: string }[] = [];
		for (let k = 0; k < 200; k++)
			earlier.push({ id: (await say(EARLIER(k))).id, text: EARLIER(k) });
		// The resumed session stored the half before the outage: its record names that row.
		const half = await say(HALF());
		const report = await replaySpool(
			new ListingSpool([
				asSpoolRecord({
					...base,
					attempt: 1,
					turns: withIds(
						[
							{ role: "caller", text: HALF_REDACTED, row_id: half.id },
							...Array.from({ length: 100 }, (_, k) => ({
								role: "caller" as const,
								text: NEW_WORDS(k),
							})),
						],
						0x1700,
					),
				}),
			]),
			d,
		);
		expect(report.failed).toEqual([]);
		expect(await textOfRow(d.db, half.id)).toBe(HALF_REDACTED);
		const stored = await storedPairs(d.db, call.id);
		expect(cardDigitsIn("call_turns", stored)).toEqual([]);
		expect(
			stored.filter((p) => p.startsWith("caller: my card is")),
			"one row for the half",
		).toHaveLength(1);
		expect(stored).toHaveLength(301);
		for (const row of earlier)
			expect(await textOfRow(d.db, row.id), row.text).toBe(row.text);
	});

	test("OP-17b a replay in the middle of a spooled call, then the rest of the card: the half IS redacted in every store, no word lost or doubled", async () => {
		const x = await openSession({ is_simulated: false });
		h = x;
		x.outage.goDown();
		await collect(x.session.greet());
		await speakIn(x.session, "my name is Zorbo Testcaller");
		await speakIn(x.session, "no");
		await speakIn(x.session, CAPTURED_SPOKEN);
		await speakIn(x.session, "yes");
		// After the fallback's goodbye the caller goes on: the first half of a card.
		await speakIn(x.session, CARD_FIRST_HALF);
		expect(
			x.spool.records.at(-1)?.turns.some((t) => t.text === CARD_FIRST_HALF),
			"a record holding the unrecognised half was written (precondition)",
		).toBe(true);
		// The operator replays while the call is still going.
		x.outage.goUp();
		tmp = spoolDir("w2-13r2-op17b-");
		const mirror = new FileMirror(x, tmp.dir);
		await mirror.sync();
		expect((await replaySpool(mirror.spool, x.services)).failed).toEqual([]);
		// A session spooled from its start never had the call row: replay made it.
		const call = await callByProviderId(x.db, "call-1");
		const [replayedHalf] = (await rowsOf(x.db, call.id)).filter(
			(r) => r.text === CARD_FIRST_HALF,
		);
		expect(
			replayedHalf,
			"the first replay stored the half (precondition)",
		).toBeDefined();
		x.outage.goDown();
		await speakIn(x.session, CARD_SECOND_HALF);
		await x.session.end("caller_hangup");
		x.outage.goUp();
		await mirror.sync();
		expect((await replaySpool(mirror.spool, x.services)).failed).toEqual([]);
		const last = x.spool.records.at(-1)?.turns ?? [];
		const halfTurn = last.find((t) => t.text === HALF_REDACTED);
		expect
			.soft(
				halfTurn === undefined ? undefined : rowIdOf(halfTurn),
				"the record names the replayed half's row",
			)
			.toBe(replayedHalf?.id);
		expect
			.soft(
				await textOfRow(x.db, replayedHalf?.id ?? ""),
				"the half is redacted",
			)
			.toBe(HALF_REDACTED);
		expect.soft(await cardDigitsInDatabase(x.db)).toEqual([]);
		expect.soft(cardDigitsIn("spool file", linesOf(tmp.file))).toEqual([]);
		const rows = await rowsOf(x.db, call.id);
		const stored = rows.map((r) => `${r.role}: ${r.text}`);
		for (const turn of last)
			expect
				.soft(
					stored.filter((p) => p === `${turn.role}: ${turn.text}`),
					`stored once: ${turn.text}`,
				)
				.toHaveLength(
					last.filter((t) => t.role === turn.role && t.text === turn.text)
						.length,
				);
		expect.soft(rows, "nothing else stored").toHaveLength(last.length);
	});
});
