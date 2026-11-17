// OP-33: regression pins for the code paths the last check of round 4 found untested (each passes
// today and fails under the mutation named; the retry with a fresh id is in
// w2_13r5_id_taken.test.ts, because it wraps a service).
// - OP-33a: a less redacted text never overwrites a more redacted row carrying the same id: the
//   row stored first, and two attempts in both orders (mutation: the rewrite without its check).
// - OP-33b: a repeated id inside a record: the first turn takes it, later ones are their own rows
//   (mutations: the repeat trusted; a turn with no id matched to a row another turn answers for).
// - OP-33c: an id in upper case is the row of that id (mutation: no lower-casing).
// - OP-33d: in the merge, an id naming this call's row of the OTHER role is not trusted: the turn
//   is its own row (mutation: the merge ignores the role).
// - OP-33e: appendTurn never returns a row of another call, or of this call with the other role,
//   as this turn (TurnIdTaken), and refuses a malformed id (mutations: the row check removed or
//   reduced to the call; the uuid check removed).
// - OP-33f: the confirmed check reads the phone fields: a confirmed save of the name alone does
//   not keep an unverified number made of card digits (mutation: any field counts).
// - OP-33g: an assistant turn stored again after a failed write keeps its id and is not stored
//   twice (mutation: a fresh id each time).
import { afterEach, describe, expect, test } from "vitest";
import { contacts } from "../../../src/db/schema.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import {
	appendTurn,
	startCall,
	TurnIdTaken,
} from "../../../src/services/calls.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import { ServiceError } from "../../../src/services/deps.js";
import { withdrawCallPhone } from "../../../src/services/phone_withdrawal.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	CARD_FIRST_HALF,
	CARD_TWELVE,
	callByProviderId,
	ListingSpool,
} from "./w2_13r_support.js";
import { cardDigitsIn, LostCommitReply } from "./w2_13r2_support.js";
import {
	asSpoolRecord,
	phonesOf,
	replayUp,
	rowIdOf,
	rowsOf,
	type SeamTurn,
	speakIn,
	uuid,
} from "./w2_13r4_support.js";

const HALF_REDACTED = `my card is ${CARD_REDACTION_MARK}`;

let deps: TestDeps | undefined;
let h: Harness | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

async function call(d: TestDeps, provider_call_id: string): Promise<string> {
	const { call } = await startCall(d, {
		provider: "testvoice",
		provider_call_id,
		from_e164: null,
		to_e164: null,
		is_simulated: false,
	});
	return call.id;
}

async function replay(
	d: TestDeps,
	provider_call_id: string,
	attempt: number,
	turns: SeamTurn[],
): Promise<void> {
	const report = await replaySpool(
		new ListingSpool([
			asSpoolRecord({
				spool_id: uuid(0x5330),
				attempt,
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
			}),
		]),
		d,
	);
	expect(report.failed, "applied").toEqual([]);
}

const pairs = async (d: TestDeps, call_id: string) =>
	(await rowsOf(d.db, call_id)).map((r) => ({
		id: r.id,
		role: r.role,
		text: r.text,
	}));

describe("OP-33: pins for the untested paths of round 4", () => {
	test("OP-33a regression pin: a row stored redacted, then a record naming it with the half card: the row stays redacted", async () => {
		const d = await createTestDeps();
		deps = d;
		const call_id = await call(d, "pc-r5-guard-1");
		const X = uuid(0x5a01);
		await appendTurn(d, call_id, {
			id: X,
			role: "caller",
			kind: "speech",
			text: HALF_REDACTED,
		});
		await replay(d, "pc-r5-guard-1", 1, [
			{ role: "caller", text: CARD_FIRST_HALF, row_id: X },
		]);
		expect(await pairs(d, call_id)).toEqual([
			{ id: X, role: "caller", text: HALF_REDACTED },
		]);
	});

	for (const order of ["less redacted first", "more redacted first"] as const)
		test(`OP-33a regression pin: two attempts of one turn id, ${order}: one row, ending redacted`, async () => {
			const d = await createTestDeps();
			deps = d;
			const X = uuid(0x5a02);
			const attempts = [
				{ attempt: 1, text: CARD_FIRST_HALF },
				{ attempt: 2, text: HALF_REDACTED },
			];
			if (order === "more redacted first") attempts.reverse();
			for (const a of attempts)
				await replay(d, "pc-r5-guard-2", a.attempt, [
					{ role: "caller", text: a.text, row_id: X },
				]);
			expect(
				await pairs(d, (await callByProviderId(d.db, "pc-r5-guard-2")).id),
			).toEqual([{ id: X, role: "caller", text: HALF_REDACTED }]);
		});

	test("OP-33b regression pin: a repeated id naming a stored row: the first turn is that row, the repeat is its own row", async () => {
		const d = await createTestDeps();
		deps = d;
		const call_id = await call(d, "pc-r5-repeat-1");
		const X = uuid(0x5b01);
		await appendTurn(d, call_id, {
			id: X,
			role: "caller",
			kind: "speech",
			text: "yes",
		});
		await replay(d, "pc-r5-repeat-1", 1, [
			{ role: "caller", text: "yes", row_id: X },
			{ role: "caller", text: "yes", row_id: X },
		]);
		const rows = await pairs(d, call_id);
		expect(rows.map((r) => r.text)).toEqual(["yes", "yes"]);
		expect(rows[0]?.id).toBe(X);
		expect(rows[1]?.id).not.toBe(X);
	});

	test("OP-33b regression pin: a repeated id not in the database: the first turn is stored with it, the repeat as its own row, no words lost", async () => {
		const d = await createTestDeps();
		deps = d;
		const call_id = await call(d, "pc-r5-repeat-2");
		const X = uuid(0x5b02);
		await replay(d, "pc-r5-repeat-2", 1, [
			{ role: "caller", text: "the roof leaks", row_id: X },
			{ role: "caller", text: "and the gutters", row_id: X },
		]);
		const rows = await pairs(d, call_id);
		expect(rows.map((r) => r.text)).toEqual([
			"the roof leaks",
			"and the gutters",
		]);
		expect(rows[0]?.id).toBe(X);
		expect(rows[1]?.id).not.toBe(X);
	});

	test("OP-33c regression pin: an id written in upper case is the row of that id (rewritten when redacted, never doubled)", async () => {
		const d = await createTestDeps();
		deps = d;
		const call_id = await call(d, "pc-r5-upper");
		const X = uuid(0xabcdef);
		await appendTurn(d, call_id, {
			id: X,
			role: "caller",
			kind: "speech",
			text: CARD_FIRST_HALF,
		});
		await replay(d, "pc-r5-upper", 1, [
			{ role: "caller", text: HALF_REDACTED, row_id: X.toUpperCase() },
		]);
		expect(await pairs(d, call_id)).toEqual([
			{ id: X, role: "caller", text: HALF_REDACTED },
		]);
	});

	test("OP-33d regression pin: an id naming this call's row of the other role: the caller's turn is its own row, the assistant's row untouched", async () => {
		const d = await createTestDeps();
		deps = d;
		const call_id = await call(d, "pc-r5-role");
		const X = uuid(0x5d01);
		await appendTurn(d, call_id, {
			id: X,
			role: "assistant",
			kind: "speech",
			text: "Anything else?",
		});
		await replay(d, "pc-r5-role", 1, [
			{ role: "caller", text: "the gutters too", row_id: X },
		]);
		const rows = await pairs(d, call_id);
		expect(rows.map((r) => `${r.role}: ${r.text}`)).toEqual([
			"assistant: Anything else?",
			"caller: the gutters too",
		]);
		expect(rows[0]?.id).toBe(X);
	});

	test("OP-33e regression pin: appendTurn with the id of ANOTHER call's row: TurnIdTaken, nothing stored, the other row untouched", async () => {
		const d = await createTestDeps();
		deps = d;
		const other = await call(d, "pc-r5-other");
		const mine = await call(d, "pc-r5-mine");
		const X = uuid(0x5e01);
		await appendTurn(d, other, {
			id: X,
			role: "caller",
			kind: "speech",
			text: "the other call's words",
		});
		await expect(
			appendTurn(d, mine, {
				id: X,
				role: "caller",
				kind: "speech",
				text: "my words",
			}),
		).rejects.toBeInstanceOf(TurnIdTaken);
		expect(await pairs(d, mine)).toEqual([]);
		expect(await pairs(d, other)).toEqual([
			{ id: X, role: "caller", text: "the other call's words" },
		]);
	});

	test("OP-33e regression pin: appendTurn with the id of this call's row of the other role: TurnIdTaken, nothing stored", async () => {
		const d = await createTestDeps();
		deps = d;
		const mine = await call(d, "pc-r5-role-ct");
		const X = uuid(0x5e02);
		await appendTurn(d, mine, {
			id: X,
			role: "assistant",
			kind: "speech",
			text: "Anything else?",
		});
		await expect(
			appendTurn(d, mine, {
				id: X,
				role: "caller",
				kind: "speech",
				text: "my words",
			}),
		).rejects.toBeInstanceOf(TurnIdTaken);
		expect(await pairs(d, mine)).toEqual([
			{ id: X, role: "assistant", text: "Anything else?" },
		]);
	});

	test("OP-33e regression pin: appendTurn with a malformed id (32 hex digits, no hyphens) is refused as a service error, nothing stored", async () => {
		const d = await createTestDeps();
		deps = d;
		const mine = await call(d, "pc-r5-malformed");
		const bad = uuid(0x5e03).replace(/-/g, "");
		const attempt = appendTurn(d, mine, {
			id: bad,
			role: "caller",
			kind: "speech",
			text: "my words",
		});
		await expect(attempt).rejects.toBeInstanceOf(ServiceError);
		await expect(attempt).rejects.not.toBeInstanceOf(TurnIdTaken);
		expect(await pairs(d, mine)).toEqual([]);
	});

	test("OP-33f regression pin: a confirmed save of the name alone, then an unverified number made of card digits: withdrawn", async () => {
		const d = await createTestDeps();
		deps = d;
		const call_id = await call(d, "pc-r5-name-only");
		const twelve = CARD_TWELVE.replace(/\D/g, "");
		await saveConfirmedCallerDetails(d, call_id, { full_name: "Ana Lima" });
		await saveUnverifiedCallerDetails(d, call_id, { phone_raw: twelve });
		expect.soft(await withdrawCallPhone(d, call_id, [twelve])).toBe(true);
		expect
			.soft(cardDigitsIn("contacts", await d.db.select().from(contacts)))
			.toEqual([]);
		expect
			.soft(await phonesOf(d.db))
			.toEqual([{ e164: null, raw: null, verified: false, ownership: null }]);
	});

	test("OP-33g regression pin: the greeting's write commits but its reply is lost; the turn is stored again in spool mode with the same id: one row for it after replay", async () => {
		const x = await openSession({ is_simulated: false });
		h = x;
		const lost = new LostCommitReply(x);
		lost.arm("call_turns");
		await collect(x.session.greet());
		expect(lost.fired, "the greeting's write committed").toContain(
			"call_turns",
		);
		await speakIn(x.session, "my name is Zorbo Testcaller");
		await x.session.end("caller_hangup");
		x.outage.goUp();
		const [greeting] = await rowsOf(x.db, x.session.callId);
		expect(greeting?.role, "the committed greeting row").toBe("assistant");
		// The turn stored again holds the greeting and the fallback's first words after it.
		const opens = (text: string) => text.startsWith(greeting?.text ?? "\u0000");
		const turn = x.spool.records
			.at(-1)
			?.turns.find((t) => t.role === "assistant" && opens(t.text));
		expect
			.soft(
				turn === undefined ? undefined : rowIdOf(turn),
				"the record names the committed row",
			)
			.toBe(greeting?.id);
		await replayUp(x);
		expect
			.soft(
				(await rowsOf(x.db, x.session.callId)).filter(
					(r) => r.role === "assistant" && opens(r.text),
				),
				"the greeting stored once",
			)
			.toHaveLength(1);
	});
});
