import { asc, eq } from "drizzle-orm";
import type { SpoolRecord } from "../adapters/spool/port.js";
import { callTurns } from "../db/schema.js";
import {
	CARD_REDACTION_MARK,
	isCardRedactionOf,
	redactCardNumbers,
} from "../domain/safety/index.js";
import { appendTurn, MAX_TURN_TEXT } from "./calls.js";
import type { ServiceDeps } from "./deps.js";
import { redactStoredTurn } from "./turn_redaction.js";

/*
 * Task 13c (D-024, R13B-1, R13B-3, R13B-4, R13C-2): a spool record's turns are filed by what they
 * say, never by their position. Every (role, text) of the record is stored exactly once: a turn
 * already stored (live, or by an earlier record of the call) is matched to its row, as many
 * times as it occurs; every other turn is appended, in the record's order. A record turn that is
 * a more redacted form of a stored one (a card number split across the outage boundary: the
 * stored first half was never rewritten) is matched to it and the stored text is redacted; a
 * stored turn already more redacted than the record's (an earlier attempt) is kept as it is.
 */

type Role = SpoolRecord["turns"][number]["role"];

export interface StoredTurn {
	id: string;
	/** A stored role the record cannot hold (a system turn) simply never matches. */
	role: string;
	text: string;
}

export interface TurnMergePlan {
	/** Record turns not stored yet, in the record's order, in their stored form. */
	append: { role: Role; text: string }[];
	/** Stored turns to replace with the record's more redacted text. */
	redact: { turn_id: string; text: string }[];
}

/** A turn's text as appendTurn would store it (clipped, card-redacted). */
export function storedForm(text: string): string {
	return redactCardNumbers(text.slice(0, MAX_TURN_TEXT)).text;
}

const hasMark = (text: string): boolean => text.includes(CARD_REDACTION_MARK);
/** Redaction checks one record may cost (each is linear in the texts). */
const MAX_REDACTION_COMPARISONS = 20_000;

/** Pure: which record turns are new, and which stored turns the record redacts further. */
export function planTurnMerge(
	stored: readonly StoredTurn[],
	turns: SpoolRecord["turns"],
): TurnMergePlan {
	const wanted = turns.map((t) => ({ role: t.role, text: storedForm(t.text) }));
	const used = new Array<boolean>(stored.length).fill(false);
	const matched = new Array<boolean>(wanted.length).fill(false);
	// Pass 1: equal text, each stored row used once (so a repeated "yes" is counted).
	const byText = new Map<string, number[]>();
	stored.forEach((s, k) => {
		const key = `${s.role}\u0000${s.text}`;
		const list = byText.get(key);
		if (list === undefined) byText.set(key, [k]);
		else list.push(k);
	});
	wanted.forEach((turn, i) => {
		const j = byText.get(`${turn.role}\u0000${turn.text}`)?.shift();
		if (j === undefined) return;
		used[j] = true;
		matched[i] = true;
	});
	// Pass 2: one of the two is the other with digit runs masked. Bounded work: past the budget
	// a turn is appended (a redacted copy next to the stored one, never a loss).
	const redact: TurnMergePlan["redact"] = [];
	let budget = MAX_REDACTION_COMPARISONS;
	wanted.forEach((turn, i) => {
		if (matched[i]) return;
		const j = stored.findIndex((s, k) => {
			if (used[k] || s.role !== turn.role) return false;
			if (!hasMark(turn.text) && !hasMark(s.text)) return false;
			if (budget-- <= 0) return false;
			return (
				isCardRedactionOf(turn.text, s.text) ||
				isCardRedactionOf(s.text, turn.text)
			);
		});
		const row = stored[j];
		if (row === undefined) return;
		used[j] = true;
		matched[i] = true;
		if (isCardRedactionOf(turn.text, row.text))
			redact.push({ turn_id: row.id, text: turn.text });
	});
	return { append: wanted.filter((_, i) => !matched[i]), redact };
}

/** Applies the record's turns to the call (inside the caller's transaction, call row locked). */
export async function mergeRecordTurns(
	deps: ServiceDeps,
	call_id: string,
	record: SpoolRecord,
): Promise<{ appended: number; redacted: number }> {
	const stored = await deps.db
		.select({ id: callTurns.id, role: callTurns.role, text: callTurns.text })
		.from(callTurns)
		.where(eq(callTurns.callId, call_id))
		.orderBy(asc(callTurns.seq));
	const plan = planTurnMerge(stored, record.turns);
	let redacted = 0;
	for (const step of plan.redact)
		if (await redactStoredTurn(deps, call_id, step.turn_id, step.text))
			redacted++;
	for (const turn of plan.append)
		await appendTurn(deps, call_id, {
			role: turn.role,
			kind: "speech",
			text: turn.text,
		});
	return { appended: plan.append.length, redacted };
}
