import { asc, eq, sql } from "drizzle-orm";
import type { SpoolRecord } from "../adapters/spool/port.js";
import { callTurns } from "../db/schema.js";
import { digitRunsOf, redactCardNumbers } from "../domain/safety/index.js";
import { appendTurn, MAX_TURN_TEXT, TurnIdTaken } from "./calls.js";
import { isUuid, type ServiceDeps } from "./deps.js";
import { redactStoredTurn } from "./turn_redaction.js";

/*
 * Round 4 (FR-1, the coordinator's ruling "turns carry their stored identity"): a spool record's
 * turns are filed by the id each carries (the session gives every turn its id when it creates
 * it; the live write stores the row with it). Nothing is matched by what a turn resembles.
 * - An id that is a row of this call (same role) is that row: rewritten only when the record's
 *   text is a card redaction of the stored text (so a less redacted text never overwrites a more
 *   redacted row), otherwise left; never stored twice.
 * - An id not in the database is inserted with that id (a later attempt finds it).
 * - An id of another call's row, of this call's row of the other role, malformed, or repeated
 *   in the record (after its first turn) is not trusted: the turn has no id. Nothing of another
 *   call is read beyond the id lookup, and nothing of it is written.
 * - A turn with no id (an older record) is stored unless an identical turn (role and text) of
 *   the call is already there that no other turn of the record answers for: one row per turn.
 * New turns are appended in the record's order. Only the digits masked in a row rewritten by its
 * id may withdraw a saved number (OR-1; the caller withdraws it).
 */

type Role = SpoolRecord["turns"][number]["role"];

/** A turn's text as appendTurn would store it (clipped, card-redacted). */
export function storedForm(text: string): string {
	return redactCardNumbers(text.slice(0, MAX_TURN_TEXT)).text;
}

interface PlannedTurn {
	role: Role;
	text: string;
	/** The turn's trusted id (lower case), when it has one. */
	id: string | undefined;
	/** The stored row this turn is (by its id, or an identical row for a turn with no id). */
	row: { id: string; text: string } | undefined;
}

const keyOf = (role: string, text: string) => `${role}\u0000${text}`;

/** The id a record turn carries, when it has the shape of one (lower case). */
function shapedId(turn: SpoolRecord["turns"][number]): string | undefined {
	const id: unknown = turn.row_id;
	return typeof id === "string" && isUuid(id) ? id.toLowerCase() : undefined;
}

/** The stored turns named by `ids`, in ONE query (a single array parameter, however many). */
async function rowsNamed(
	deps: ServiceDeps,
	ids: readonly string[],
): Promise<Map<string, { call_id: string; role: string; text: string }>> {
	if (ids.length === 0) return new Map();
	const rows = await deps.db
		.select({
			id: callTurns.id,
			call_id: callTurns.callId,
			role: callTurns.role,
			text: callTurns.text,
		})
		.from(callTurns)
		.where(sql`${callTurns.id} = any(${`{${ids.join(",")}}`}::uuid[])`);
	return new Map(rows.map((r) => [r.id.toLowerCase(), r]));
}

/** Which record turns are stored rows, and which are new (inside the caller's transaction). */
async function planTurns(
	deps: ServiceDeps,
	call_id: string,
	record: SpoolRecord,
): Promise<PlannedTurn[]> {
	const seen = new Set<string>();
	const planned: PlannedTurn[] = record.turns.map((turn) => {
		let id = shapedId(turn);
		if (id !== undefined && seen.has(id)) id = undefined;
		if (id !== undefined) seen.add(id);
		return { role: turn.role, text: storedForm(turn.text), id, row: undefined };
	});
	const named = await rowsNamed(deps, [...seen]);
	const answered = new Set<string>();
	for (const turn of planned) {
		const row = turn.id === undefined ? undefined : named.get(turn.id);
		if (row === undefined || turn.id === undefined) continue;
		if (row.call_id !== call_id || row.role !== turn.role) turn.id = undefined;
		else {
			turn.row = { id: turn.id, text: row.text };
			answered.add(turn.id);
		}
	}
	if (planned.every((turn) => turn.id !== undefined)) return planned;
	// Turns with no id: an identical stored row of the call no other turn answers for.
	const stored = await deps.db
		.select({ id: callTurns.id, role: callTurns.role, text: callTurns.text })
		.from(callTurns)
		.where(eq(callTurns.callId, call_id))
		.orderBy(asc(callTurns.seq));
	const free = new Map<string, { id: string; text: string }[]>();
	for (const row of stored) {
		if (answered.has(row.id.toLowerCase())) continue;
		const list = free.get(keyOf(row.role, row.text)) ?? [];
		list.push(row);
		free.set(keyOf(row.role, row.text), list);
	}
	for (const turn of planned)
		if (turn.id === undefined)
			turn.row = free.get(keyOf(turn.role, turn.text))?.shift();
	return planned;
}

/** Stores a new turn with its id; an id another transaction took meanwhile is not reused. */
async function storeNew(
	deps: ServiceDeps,
	call_id: string,
	turn: PlannedTurn,
): Promise<void> {
	const input = { role: turn.role, kind: "speech" as const, text: turn.text };
	try {
		await appendTurn(
			deps,
			call_id,
			turn.id === undefined ? input : { ...input, id: turn.id },
		);
	} catch (error) {
		if (!(error instanceof TurnIdTaken)) throw error;
		await appendTurn(deps, call_id, input);
	}
}

/** Applies the record's turns to the call (inside the caller's transaction, call row locked). */
export async function mergeRecordTurns(
	deps: ServiceDeps,
	call_id: string,
	record: SpoolRecord,
): Promise<TurnMerge> {
	const planned = await planTurns(deps, call_id, record);
	let appended = 0;
	let redacted = 0;
	const masked_digits: string[] = [];
	let caller_digits = "";
	for (const turn of planned) {
		if (turn.row === undefined) {
			await storeNew(deps, call_id, turn);
			appended++;
			continue;
		}
		// Only a row named by the turn's own id is ever rewritten.
		if (turn.id === undefined || turn.text === turn.row.text) continue;
		if (!(await redactStoredTurn(deps, call_id, turn.row.id, turn.text)))
			continue;
		redacted++;
		const kept = new Set(digitRunsOf(turn.text));
		const masked = digitRunsOf(turn.row.text).filter((d) => !kept.has(d));
		masked_digits.push(...masked);
		if (turn.role === "caller") caller_digits += masked.join("");
	}
	return { appended, redacted, masked_digits, caller_digits };
}

export interface TurnMerge {
	appended: number;
	redacted: number;
	/** OR-1: digit runs the redaction by id removed from stored rows (a number saved from them is withdrawn). */
	masked_digits: string[];
	/** The same of the caller's turns only, joined as given (a card in parts). */
	caller_digits: string;
}
