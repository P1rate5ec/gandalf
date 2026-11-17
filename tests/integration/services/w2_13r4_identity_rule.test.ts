// OP-25: the ruling "turns carry their stored identity" itself, as revised by the coordinator
// after round 4 (every turn gets its id when the session creates it; the seam is described in
// w2_13r4_support.ts).
// - OP-25a, the seam: a session-built record carries an id on EVERY turn; a stored row's id is
//   the record's id for the same turn; after replay every turn is the row with its id.
// - OP-25b: within one session, the half card stored before the outage is redacted at replay by
//   its id, through a real spool file; a first session's row of the very same text is not (the
//   registered limit). OP-4a and OP-13b keep their own proofs, unchanged.
// - OP-25c: "yes" said live and "yes" said after the outage in one call stay two rows, each
//   matched by its own id (no doubling, no folding).
// - OP-25d: an id not in the database is inserted WITH that id (a stored look-alike is not
//   touched), and the next attempt of the turn finds it by that id; a malformed id is not
//   trusted (the turn is new unless identical) and never strands the record; an unknown id on a
//   turn whose text equals a stored row's is a separate turn.
// - OP-25e: an id that is ANOTHER call's row is not trusted: nothing of that call is touched,
//   and the record is applied for its own call.
// - OP-25f (was KL-3): a turn whose COMMIT reply was lost holds the first half of a card; the
//   record names the committed row by the turn's id, so the half IS redacted, nothing doubled.
// - OP-25g (retires OR-8 for new-format records): a resumed session's "yes" is not folded into
//   the first session's "yes".
// - OP-25h (regression pin): a turn with no id (an older-format record) is matched against the
//   call's rows one row per turn, so a repeated word is not folded into one stored row.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import { saveUnverifiedCallerDetails } from "../../../src/services/contacts.js";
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
} from "./w2_13r_support.js";
import { cardDigitsInDatabase, LostCommitReply } from "./w2_13r2_support.js";
import {
	asSpoolRecord,
	CANADA,
	NUMBER_E164,
	NUMBER_SPOKEN,
	phonesOf,
	type Row,
	replayUp,
	rowIdOf,
	rowsOf,
	type SeamRecord,
	type SeamTurn,
	speakIn,
	textOfRow,
	uuid,
	withdrawalsOf,
} from "./w2_13r4_support.js";

const M = CARD_REDACTION_MARK;
const LOOK_ALIKE = `it's ${M}`;
const HALF_REDACTED = `my card is ${M}`;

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

function record(
	provider_call_id: string,
	spool_n: number,
	turns: SeamTurn[],
	over: Partial<SeamRecord> = {},
): SeamRecord {
	return {
		spool_id: uuid(0x4250 + spool_n),
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id,
			from_e164: null,
			to_e164: null,
		},
		captured: {},
		turns,
		reason: "database_unavailable",
		...over,
	};
}

/** A live call holding "it's 416 555 0177" and the unverified number saved from it. */
async function liveCallWithNumber(d: TestDeps, provider_call_id: string) {
	const { call } = await startCall(d, {
		provider: "testvoice",
		provider_call_id,
		from_e164: null,
		to_e164: null,
		is_simulated: false,
	});
	const row = await appendTurn(d, call.id, {
		role: "caller",
		kind: "speech",
		text: NUMBER_SPOKEN,
	});
	await saveUnverifiedCallerDetails(d, call.id, { phone_e164: NUMBER_E164 });
	return { call_id: call.id, row_id: row.id };
}

const asPair = (t: { role: string; text: string }) => `${t.role}: ${t.text}`;
const byId = (rows: Row[]) => new Map(rows.map((r) => [r.id, asPair(r)]));

/** Every turn of the record is the stored row with its id (role and text). */
function expectEachTurnIsItsRow(
	rows: Row[],
	turns: readonly SpoolRecord["turns"][number][],
): void {
	const stored = byId(rows);
	for (const turn of turns)
		expect
			.soft(
				stored.get(rowIdOf(turn) ?? ""),
				`the row with the turn's id holds it: ${turn.text}`,
			)
			.toBe(asPair(turn));
}

describe("OP-25: turns carry their stored identity", () => {
	test("OP-25a the seam: an id on every turn; a stored row's id is the record's id for the turn; after replay each turn is the row with its id", async () => {
		const x = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }],
		});
		h = x;
		await collect(x.session.greet());
		await speakIn(x.session, "I need my gutters cleaned");
		const stored = await rowsOf(x.db, x.session.callId);
		expect(stored, "greeting, caller turn, reply (precondition)").toHaveLength(
			3,
		);
		x.outage.goDown();
		await speakIn(x.session, "and the downspout fell off");
		await x.session.end("caller_hangup");
		const turns = x.spool.records.at(-1)?.turns ?? [];
		expect(
			turns.length,
			"the record holds more than the stored turns",
		).toBeGreaterThan(3);
		const ids = turns.map((t) => rowIdOf(t));
		for (const [i, id] of ids.entries())
			expect
				.soft(
					typeof id === "string" && id !== "",
					`turn ${i} has an id: ${turns[i]?.text}`,
				)
				.toBe(true);
		expect.soft(new Set(ids).size, "the ids are distinct").toBe(ids.length);
		for (const row of stored)
			expect
				.soft(
					turns.filter((t) => rowIdOf(t) === row.id).map(asPair),
					`the record names row ${row.seq} by its id, once`,
				)
				.toEqual([asPair(row)]);
		await replayUp(x);
		const after = await rowsOf(x.db, x.session.callId);
		expect.soft(after).toHaveLength(turns.length);
		expectEachTurnIsItsRow(after, turns);
	});

	test("OP-25b within one session, through a spool file: the stored half card is redacted by its id, and a first session's row of the same text is not", async () => {
		const x = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }, { events: say("Okay.") }],
		});
		h = x;
		await collect(x.session.greet());
		// Session 1 said a half card and hung up (the registered limit: it is never completed).
		await speakIn(x.session, CARD_FIRST_HALF);
		await x.session.end("caller_hangup");
		const call_id = x.session.callId;
		const s2 = x.another();
		await collect(s2.greet());
		await speakIn(s2, CARD_FIRST_HALF);
		const halves = (await rowsOf(x.db, call_id)).filter(
			(r) => r.text === CARD_FIRST_HALF,
		);
		expect(halves, "one half per session (precondition)").toHaveLength(2);
		const [first, own] = halves;
		x.outage.goDown();
		await speakIn(s2, CARD_SECOND_HALF);
		await s2.end("caller_hangup");
		x.outage.goUp();
		tmp = spoolDir("w2-13r4-op25b-");
		const mirror = new FileMirror(x, tmp.dir);
		await mirror.sync();
		const report = await replaySpool(mirror.spool, x.services);
		expect(report.failed).toEqual([]);
		expect
			.soft(
				await textOfRow(x.db, own?.id ?? ""),
				"the session's own half is redacted",
			)
			.toBe(HALF_REDACTED);
		expect
			.soft(
				await textOfRow(x.db, first?.id ?? ""),
				"the first session's half is not touched (it was never identified)",
			)
			.toBe(CARD_FIRST_HALF);
		expect
			.soft(
				(await rowsOf(x.db, call_id)).filter((r) => r.text === HALF_REDACTED),
				"no copy of the redacted half",
			)
			.toHaveLength(1);
	});

	test('OP-25c "yes" said live and "yes" said after the outage stay two rows, each matched by its own id (through a spool file, replayed twice)', async () => {
		const x = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }, { events: say("Sure.") }],
		});
		h = x;
		await collect(x.session.greet());
		await speakIn(x.session, "I need my gutters cleaned");
		await speakIn(x.session, "yes");
		const before = await rowsOf(x.db, x.session.callId);
		x.outage.goDown();
		await speakIn(x.session, "yes");
		await x.session.end("caller_hangup");
		x.outage.goUp();
		tmp = spoolDir("w2-13r4-op25c-");
		const mirror = new FileMirror(x, tmp.dir);
		await mirror.sync();
		for (let run = 0; run < 2; run++)
			expect((await replaySpool(mirror.spool, x.services)).failed).toEqual([]);
		const after = await rowsOf(x.db, x.session.callId);
		expect(after.slice(0, before.length), "rows kept as they were").toEqual(
			before,
		);
		const turns = x.spool.records.at(-1)?.turns ?? [];
		expect(after.map(asPair), "one row per turn, in order").toEqual(
			turns.map(asPair),
		);
		const yes = turns.filter((t) => t.role === "caller" && t.text === "yes");
		expect(yes, "two yes turns in the record").toHaveLength(2);
		expect
			.soft(
				after.filter((r) => r.text === "yes").map((r) => r.id),
				"each yes is the row with its own id",
			)
			.toEqual(yes.map((t) => rowIdOf(t)));
	});

	test("OP-25d an id not in the database: inserted with that id, the stored look-alike untouched; the next attempt of the turn finds it by that id", async () => {
		const d = await createTestDeps(CANADA);
		deps = d;
		const { call_id, row_id } = await liveCallWithNumber(d, "pc-r4-stale");
		const before = await phonesOf(d.db);
		const U = uuid(0xdead);
		tmp = spoolDir("w2-13r4-op25d-");
		const spool = new FileLeadSpool(tmp.dir);
		const first = record(
			"pc-r4-stale",
			1,
			[{ role: "caller", text: LOOK_ALIKE, row_id: U }],
			{ attempt: 1 },
		);
		await spool.append(asSpoolRecord(first));
		const report = await replaySpool(spool, d);
		expect(report.failed, "nothing failed").toEqual([]);
		expect(report.corrupt_lines, "no corrupt line").toEqual([]);
		expect(linesOf(tmp.file), "the record was applied").toEqual([]);
		expect
			.soft(await textOfRow(d.db, row_id), "the stored row is not rewritten")
			.toBe(NUMBER_SPOKEN);
		expect.soft(await phonesOf(d.db), "no number withdrawn").toEqual(before);
		expect.soft(await withdrawalsOf(d.db)).toBe(0);
		expect
			.soft(await textOfRow(d.db, U), "the turn is stored with its id")
			.toBe(LOOK_ALIKE);
		// The next attempt of the same turn (and one more turn): matched by its id.
		await spool.append(
			asSpoolRecord({
				...first,
				attempt: 2,
				turns: [
					{ role: "caller", text: LOOK_ALIKE, row_id: U },
					{ role: "caller", text: "and that is all", row_id: uuid(0xdeae) },
				],
			}),
		);
		expect((await replaySpool(spool, d)).failed).toEqual([]);
		expect
			.soft(
				(await rowsOf(d.db, call_id)).map((r) => `${r.id} ${r.text}`),
				"the turn once, by its id; nothing doubled",
			)
			.toEqual([
				`${row_id} ${NUMBER_SPOKEN}`,
				`${U} ${LOOK_ALIKE}`,
				`${uuid(0xdeae)} and that is all`,
			]);
	});

	test("OP-25d an id not in the database, then the next attempt with the turn further redacted: the row with that id is rewritten, no copy, no card digits", async () => {
		const d = await createTestDeps();
		deps = d;
		const U = uuid(0xd0d0);
		const V = uuid(0xd0d1);
		tmp = spoolDir("w2-13r4-op25d2-");
		const spool = new FileLeadSpool(tmp.dir);
		const first = record(
			"pc-r4-next",
			2,
			[{ role: "caller", text: CARD_FIRST_HALF, row_id: U }],
			{ attempt: 1 },
		);
		await spool.append(asSpoolRecord(first));
		expect((await replaySpool(spool, d)).imported).toBe(1);
		await spool.append(
			asSpoolRecord({
				...first,
				attempt: 2,
				turns: [
					{ role: "caller", text: HALF_REDACTED, row_id: U },
					{ role: "caller", text: `${M} thanks`, row_id: V },
				],
			}),
		);
		expect((await replaySpool(spool, d)).failed).toEqual([]);
		const call = await callByProviderId(d.db, "pc-r4-next");
		expect
			.soft((await rowsOf(d.db, call.id)).map((r) => `${r.id} ${r.text}`))
			.toEqual([`${U} ${HALF_REDACTED}`, `${V} ${M} thanks`]);
		expect.soft(await cardDigitsInDatabase(d.db)).toEqual([]);
	});

	test("OP-25d a malformed id is not trusted: rewrites nothing, withdraws nothing, the turn is stored as new; the record is applied (no corrupt line, nothing failed)", async () => {
		const d = await createTestDeps(CANADA);
		deps = d;
		const { call_id, row_id } = await liveCallWithNumber(d, "pc-r4-bad-id");
		const before = await phonesOf(d.db);
		tmp = spoolDir("w2-13r4-op25d3-");
		const spool = new FileLeadSpool(tmp.dir);
		await spool.append(
			asSpoolRecord(
				record("pc-r4-bad-id", 3, [
					{ role: "caller", text: LOOK_ALIKE, row_id: "row 7 of the call" },
				]),
			),
		);
		const report = await replaySpool(spool, d);
		expect(report.failed, "nothing failed").toEqual([]);
		expect(report.corrupt_lines, "no corrupt line").toEqual([]);
		expect(linesOf(tmp.file), "the record was applied").toEqual([]);
		expect.soft(await textOfRow(d.db, row_id)).toBe(NUMBER_SPOKEN);
		expect.soft(await phonesOf(d.db)).toEqual(before);
		expect.soft(await withdrawalsOf(d.db)).toBe(0);
		expect
			.soft(
				(await rowsOf(d.db, call_id)).filter((r) => r.text === LOOK_ALIKE),
				"the turn is stored as a new turn",
			)
			.toHaveLength(1);
	});

	test("OP-25d an id not in the database on a turn whose text equals a stored row's: a separate turn, stored with its id", async () => {
		const d = await createTestDeps(CANADA);
		deps = d;
		const { call_id, row_id } = await liveCallWithNumber(d, "pc-r4-stale-same");
		const U = uuid(0xbeef);
		const report = await replaySpool(
			new ListingSpool([
				asSpoolRecord(
					record("pc-r4-stale-same", 4, [
						{ role: "caller", text: NUMBER_SPOKEN, row_id: U },
					]),
				),
			]),
			d,
		);
		expect(report.failed).toEqual([]);
		expect
			.soft((await rowsOf(d.db, call_id)).map((r) => `${r.id} ${r.text}`))
			.toEqual([`${row_id} ${NUMBER_SPOKEN}`, `${U} ${NUMBER_SPOKEN}`]);
	});

	for (const path of ["a new call", "an imported call (a later attempt)"])
		test(`OP-25e (${path}): an id that is another call's row is not trusted, nothing of that call is touched, and the record is applied for its own call`, async () => {
			const d = await createTestDeps(CANADA);
			deps = d;
			const other = await liveCallWithNumber(d, "pc-r4-other");
			const before = await phonesOf(d.db);
			const R1 = uuid(0xe001);
			const base = record("pc-r4-own", 5, [
				{ role: "caller", text: "the roof leaks", row_id: R1 },
			]);
			if (path !== "a new call")
				expect(
					(
						await replaySpool(
							new ListingSpool([asSpoolRecord({ ...base, attempt: 1 })]),
							d,
						)
					).imported,
				).toBe(1);
			const hostile: SeamRecord = {
				...base,
				...(path === "a new call" ? {} : { attempt: 2 }),
				turns: [
					{ role: "caller", text: "the roof leaks", row_id: R1 },
					{ role: "caller", text: LOOK_ALIKE, row_id: other.row_id },
				],
			};
			const report = await replaySpool(
				new ListingSpool([asSpoolRecord(hostile)]),
				d,
			);
			expect(report.failed).toEqual([]);
			expect
				.soft(await textOfRow(d.db, other.row_id), "the other call's row")
				.toBe(NUMBER_SPOKEN);
			expect
				.soft(await phonesOf(d.db), "the other call's number")
				.toEqual(before);
			expect.soft(await withdrawalsOf(d.db)).toBe(0);
			const own = await callByProviderId(d.db, "pc-r4-own");
			const rows = await rowsOf(d.db, own.id);
			expect
				.soft(
					rows.map((r) => r.text),
					"the record's turns are stored for its own call, each once",
				)
				.toEqual(["the roof leaks", LOOK_ALIKE]);
			expect.soft(rows[0]?.id, "the own turn has its id").toBe(R1);
			expect
				.soft(rows[1]?.id, "the untrusted id is not reused")
				.not.toBe(other.row_id);
		});

	test("OP-25f (was KL-3): a half card in a turn whose COMMIT reply was lost, the rest after: the committed row is redacted by the turn's id, nothing doubled, no word lost", async () => {
		const x = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }],
		});
		h = x;
		const lost = new LostCommitReply(x);
		await collect(x.session.greet());
		lost.arm("call_turns");
		await speakIn(x.session, CARD_FIRST_HALF);
		expect(lost.fired, "the turn's transaction committed").toContain(
			"call_turns",
		);
		// A look at storage only (the session stays in spool mode: it never reads the switch).
		x.outage.goUp();
		const [committed] = (await rowsOf(x.db, x.session.callId)).filter(
			(r) => r.text === CARD_FIRST_HALF,
		);
		x.outage.goDown();
		expect(committed, "the half is stored (precondition)").toBeDefined();
		await speakIn(x.session, CARD_SECOND_HALF);
		await x.session.end("caller_hangup");
		const halfTurn = (x.spool.records.at(-1)?.turns ?? []).find(
			(t) => t.text === HALF_REDACTED,
		);
		expect
			.soft(
				halfTurn === undefined ? undefined : rowIdOf(halfTurn),
				"the record names the committed row",
			)
			.toBe(committed?.id);
		await replayUp(x);
		const rows = await rowsOf(x.db, x.session.callId);
		expect
			.soft(await textOfRow(x.db, committed?.id ?? ""), "the half is redacted")
			.toBe(HALF_REDACTED);
		expect.soft(rows.filter((r) => r.text === HALF_REDACTED)).toHaveLength(1);
		expect.soft(rows.filter((r) => r.text === `${M} thanks`)).toHaveLength(1);
		expect.soft(await cardDigitsInDatabase(x.db)).toEqual([]);
	});

	test('OP-25g (retires OR-8 for new-format records): a resumed session\'s "yes" is not folded into the first session\'s "yes"', async () => {
		const x = await openSession({
			is_simulated: false,
			steps: [
				{ events: say("Is that for today?") },
				{ events: say("Okay.") },
				{ events: say("Is it about the roof?") },
			],
		});
		h = x;
		await collect(x.session.greet());
		await speakIn(x.session, "can you help me");
		await speakIn(x.session, "yes");
		await x.session.end("caller_hangup");
		const call_id = x.session.callId;
		const s2 = x.another();
		await collect(s2.greet());
		await speakIn(s2, "I have a question");
		x.outage.goDown();
		await speakIn(s2, "yes");
		await s2.end("caller_hangup");
		await replayUp(x);
		const yes = (await rowsOf(x.db, call_id)).filter(
			(r) => r.role === "caller" && r.text === "yes",
		);
		expect.soft(yes, "one yes per session").toHaveLength(2);
		const spooledYes = (x.spool.records.at(-1)?.turns ?? []).find(
			(t) => t.role === "caller" && t.text === "yes",
		);
		expect
			.soft(
				yes.map((r) => r.id),
				"the resumed session's yes is the row with its own id",
			)
			.toContain(spooledYes === undefined ? "" : rowIdOf(spooledYes));
	});

	test('OP-25h regression pin (an older-format record, no ids): each stored row answers for one turn only, so "yes" twice against one stored "yes" stores the second', async () => {
		const d = await createTestDeps();
		deps = d;
		const { call } = await startCall(d, {
			provider: "testvoice",
			provider_call_id: "pc-r4-old-format",
			from_e164: null,
			to_e164: null,
			is_simulated: false,
		});
		await appendTurn(d, call.id, {
			role: "caller",
			kind: "speech",
			text: "yes",
		});
		const report = await replaySpool(
			new ListingSpool([
				asSpoolRecord(
					record("pc-r4-old-format", 40, [
						{ role: "caller", text: "yes" },
						{ role: "caller", text: "yes" },
						{ role: "caller", text: "thanks" },
					]),
				),
			]),
			d,
		);
		expect(report.failed).toEqual([]);
		expect(
			(await rowsOf(d.db, call.id)).map((r) => `${r.role}: ${r.text}`),
		).toEqual(["caller: yes", "caller: yes", "caller: thanks"]);
	});
});
