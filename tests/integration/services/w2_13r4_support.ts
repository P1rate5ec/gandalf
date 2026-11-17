// Round 4 of the outage path's failing proofs (the ruling "turns carry their stored identity",
// review FR-1 to FR-3): shared helpers for the files named w2_13r4_*. Test support only. Every
// caller value is synthetic; card digits are assembled at run time, never written as a literal.
//
// THE SEAM (the coordinator's revised ruling on round 4): every turn gets its id when the session
// creates it (from the id port); the live write uses that id as the `call_turns` row id; a spool
// record in the new format carries it as `row_id` on EVERY turn, stored or not. Shape:
// `turns: { role, text, row_id?: string }[]`; `row_id` is absent only in older formats. It is
// kept when the turn's text is redacted in memory later. At replay:
// - an id that is a row of this call is that row: rewritten only if the record's text is a card
//   redaction of the stored text, otherwise left; never duplicated;
// - an id not in the database is inserted WITH that id (a later attempt of the turn finds it);
// - an id that is another call's row, or malformed, is not trusted: the turn is treated as having
//   no id, and nothing of the other call is touched;
// - a turn with no id is stored unless an identical turn (role and text) of the call exists.
import { asc, eq } from "drizzle-orm";
import { expect } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import type { Database } from "../../../src/db/client.js";
import { auditEvents, callTurns, contacts } from "../../../src/db/schema.js";
import { passesLuhn } from "../../../src/domain/safety/index.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { collect, type Harness } from "../../unit/receptionist/support.js";

/** A spool record turn with the seam's identity. */
export type SeamTurn = SpoolRecord["turns"][number] & { row_id?: string };
export type SeamRecord = Omit<SpoolRecord, "turns"> & { turns: SeamTurn[] };
/** A record built as a session now would (with identities), typed as today's record. */
export const asSpoolRecord = (record: SeamRecord): SpoolRecord =>
	record as SpoolRecord;
/** The identity a spool record's turn carries (undefined when none). */
export const rowIdOf = (turn: SpoolRecord["turns"][number]) =>
	(turn as SeamTurn).row_id;

/** A UUID of the fixtures (never a real row unless a test inserts it). */
export const uuid = (n: number) =>
	`00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/**
 * The turns as a session now writes them: each turn without an id gets a fresh one (from 0x70000
 * on, far above the ids the tests' sequential id port hands out).
 */
export function withIds(turns: SeamTurn[], base: number): SeamTurn[] {
	return turns.map((turn, index) =>
		turn.row_id === undefined
			? { ...turn, row_id: uuid(0x70000 + base + index) }
			: turn,
	);
}

/** The id of the stored row (role and text) the session's transcript entry names. */
export function entryIdOf(
	session: CallSession,
	role: "caller" | "assistant",
	text: string,
): string | undefined {
	const transcript = (
		session as unknown as {
			core: { transcript: { role: string; text: string; row_id?: string }[] };
		}
	).core.transcript;
	return transcript.find((e) => e.role === role && e.text === text)?.row_id;
}

/** A stated callback number (never the line's caller ID), spoken, as digits, and as E.164. */
export const NUMBER_SPOKEN = "it's 416 555 0177";
export const NUMBER_DIGITS = "4165550177";
export const NUMBER_E164 = "+14165550177";
/** The number a resumed session captures (never part of a card). */
export const CAPTURED_SPOKEN = "it's 416 555 0188";
export const CAPTURED_E164 = "+14165550188";
export const CAPTURED_DIGITS = "4165550188";

/** Business configuration with a default country, so a stated number is stored as E.164. */
export const CANADA = { locale: { default_country: "CA" } };

/**
 * A 16-digit number that passes the Luhn check and starts with `prefix` (a Visa-shaped test
 * value, built at run time; never a real card).
 */
export function luhnNumber(prefix: string, length = 16): string {
	for (let check = 0; check < 10; check++) {
		const candidate = `${prefix.padEnd(length - 1, "0")}${check}`;
		if (passesLuhn(candidate)) return candidate;
	}
	throw new Error("no check digit");
}

/** Model steps that fail, so a session with the database up runs the fallback machine. */
export const MODEL_DOWN = Array.from({ length: 8 }, () => ({
	error: "unavailable" as const,
}));

export const speakIn = (session: CallSession, text: string) =>
	collect(session.handleInput({ kind: "speech", text }));

/** The fallback machine's opening: a need (with the model down), a name, "not this line". */
export async function fallbackOpening(session: CallSession): Promise<void> {
	await speakIn(session, "I need a roofer");
	await speakIn(session, "my name is Zorbo Testcaller");
	await speakIn(session, "no");
}

/**
 * The fallback's bounded close: after the opening and five unclear answers, `text` is taken as
 * the callback number without a read-back and saved UNVERIFIED (database up).
 */
export async function boundedCloseWith(
	session: CallSession,
	text: string,
): Promise<void> {
	await fallbackOpening(session);
	for (let i = 0; i < 5; i++) await speakIn(session, "hmm let me think");
	await speakIn(session, text);
}

/** The fallback's read-back answered "yes": with a default country the number is CONFIRMED. */
export async function confirmedReadBack(
	session: CallSession,
	text: string,
): Promise<void> {
	await fallbackOpening(session);
	await speakIn(session, text);
	await speakIn(session, "yes");
}

export interface Row {
	id: string;
	seq: number;
	role: string;
	text: string;
}

/** The call's stored turns, oldest first. */
export async function rowsOf(db: Database, call_id: string): Promise<Row[]> {
	return db
		.select({
			id: callTurns.id,
			seq: callTurns.seq,
			role: callTurns.role,
			text: callTurns.text,
		})
		.from(callTurns)
		.where(eq(callTurns.callId, call_id))
		.orderBy(asc(callTurns.seq));
}

/** The one row of the call holding `text` (fails the test when there is not exactly one). */
export async function rowHolding(
	db: Database,
	call_id: string,
	text: string,
): Promise<Row> {
	const rows = (await rowsOf(db, call_id)).filter((r) => r.text === text);
	expect(rows, `one stored row: ${text}`).toHaveLength(1);
	const [row] = rows;
	if (row === undefined) throw new Error(`no row: ${text}`);
	return row;
}

/** The text of the row with `id` now (undefined when it is gone). */
export async function textOfRow(
	db: Database,
	id: string,
): Promise<string | undefined> {
	const [row] = await db
		.select({ text: callTurns.text })
		.from(callTurns)
		.where(eq(callTurns.id, id));
	return row?.text;
}

export interface PhoneState {
	e164: string | null;
	raw: string | null;
	verified: boolean;
	ownership: string | null;
}

/** The phone of every contact, in id order. */
export async function phonesOf(db: Database): Promise<PhoneState[]> {
	const rows = await db.select().from(contacts).orderBy(asc(contacts.id));
	return rows.map((c) => ({
		e164: c.phoneE164,
		raw: c.phoneRaw,
		verified: c.phoneVerifiedAt !== null,
		ownership: c.phoneOwnership,
	}));
}

/** How many times a phone was withdrawn as card digits. */
export async function withdrawalsOf(db: Database): Promise<number> {
	const rows = await db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.action, "contact_phone_withdrawn"));
	return rows.length;
}

/** Replays the harness's spool with the database up; nothing may fail. */
export async function replayUp(h: Harness): Promise<void> {
	h.outage.goUp();
	const report = await replaySpool(h.spool, h.services);
	expect(report.failed, "replay applied every record").toEqual([]);
}
