import { asc, eq } from "drizzle-orm";
import type { SpoolRecord } from "../adapters/spool/port.js";
import { callTurns } from "../db/schema.js";
import {
	CARD_REDACTION_MARK,
	digitRunsOf,
	isCardRedactionOf,
	maskDigitRuns,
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
	/**
	 * OR-7: record turns the comparison budget left unchecked (0 when it was enough). Then every
	 * unmatched stored row of their role is masked by the cheap rule (`maskDigitRuns`), so no
	 * unredacted row is left beside a redacted copy.
	 */
	unchecked: number;
}

/** A turn's text as appendTurn would store it (clipped, card-redacted). */
export function storedForm(text: string): string {
	return redactCardNumbers(text.slice(0, MAX_TURN_TEXT)).text;
}

const hasMark = (text: string): boolean => text.includes(CARD_REDACTION_MARK);
/** Redaction checks one record may cost (each is linear in the texts). */
const MAX_REDACTION_COMPARISONS = 20_000;

const keyOf = (role: string, text: string) => `${role}\u0000${text}`;

/** Each stored row's index under `key(row)`, in order (a key may hold several rows). */
function indexBy(
	stored: readonly StoredTurn[],
	key: (row: StoredTurn) => string | undefined,
): Map<string, number[]> {
	const map = new Map<string, number[]>();
	stored.forEach((row, index) => {
		const k = key(row);
		if (k === undefined) return;
		const list = map.get(k);
		if (list === undefined) map.set(k, [index]);
		else list.push(index);
	});
	return map;
}

/** Pure: which record turns are new, and which stored turns the record redacts further. */
export function planTurnMerge(
	stored: readonly StoredTurn[],
	turns: SpoolRecord["turns"],
): TurnMergePlan {
	const wanted = turns.map((t) => ({ role: t.role, text: storedForm(t.text) }));
	const used = new Array<boolean>(stored.length).fill(false);
	const matched = new Array<boolean>(wanted.length).fill(false);
	const redact: TurnMergePlan["redact"] = [];
	const take = (i: number, j: number | undefined, text?: string): void => {
		if (j === undefined) return;
		used[j] = true;
		matched[i] = true;
		const row = stored[j];
		if (text !== undefined && row !== undefined)
			redact.push({ turn_id: row.id, text });
	};
	// Pass 1: equal text, each stored row used once (so a repeated "yes" is counted).
	const byText = indexBy(stored, (s) => keyOf(s.role, s.text));
	wanted.forEach((turn, i) => {
		take(i, byText.get(keyOf(turn.role, turn.text))?.shift());
	});
	// Pass 2: one of the two is the other with digit runs masked (the exact check). Bounded work:
	// a turn met with the budget spent is counted as unchecked.
	let budget = MAX_REDACTION_COMPARISONS;
	const unchecked = new Set<number>();
	wanted.forEach((turn, i) => {
		if (matched[i]) return;
		let spent = false;
		const j = stored.findIndex((s, k) => {
			if (used[k] || s.role !== turn.role) return false;
			if (!hasMark(turn.text) && !hasMark(s.text)) return false;
			if (budget <= 0) {
				spent = true;
				return false;
			}
			budget--;
			return (
				isCardRedactionOf(turn.text, s.text) ||
				isCardRedactionOf(s.text, turn.text)
			);
		});
		if (spent) unchecked.add(i);
		const row = stored[j];
		if (row === undefined) return;
		take(i, j, isCardRedactionOf(turn.text, row.text) ? turn.text : undefined);
	});
	// Pass 3 (OR-7), only for the turns the budget left unchecked: the cheap rule, the record
	// turn is the stored row with its digit runs masked (one mask per row, one lookup per turn).
	const byMasked =
		unchecked.size === 0
			? new Map<string, number[]>()
			: indexBy(stored, (s) => {
					const masked = maskDigitRuns(s.text);
					return masked.masked === 0 ? undefined : keyOf(s.role, masked.text);
				});
	wanted.forEach((turn, i) => {
		if (matched[i] || !unchecked.has(i) || !hasMark(turn.text)) return;
		const list = byMasked.get(keyOf(turn.role, turn.text));
		let j = list?.shift();
		while (j !== undefined && used[j]) j = list?.shift();
		take(i, j, turn.text);
	});
	// The budget ran out with a redacted record turn unmatched: no stored row of its role is left
	// holding digit runs beside it (fail closed toward masking).
	if (unchecked.size > 0) {
		const roles = new Set(
			wanted
				.filter((turn, i) => !matched[i] && hasMark(turn.text))
				.map((turn) => turn.role),
		);
		stored.forEach((row, k) => {
			if (used[k] || !roles.has(row.role as Role)) return;
			const masked = maskDigitRuns(row.text);
			if (masked.masked > 0)
				redact.push({ turn_id: row.id, text: masked.text });
		});
	}
	return {
		append: wanted.filter((_, i) => !matched[i]),
		redact,
		unchecked: unchecked.size,
	};
}

/** Applies the record's turns to the call (inside the caller's transaction, call row locked). */
export async function mergeRecordTurns(
	deps: ServiceDeps,
	call_id: string,
	record: SpoolRecord,
): Promise<TurnMerge> {
	const stored = await deps.db
		.select({ id: callTurns.id, role: callTurns.role, text: callTurns.text })
		.from(callTurns)
		.where(eq(callTurns.callId, call_id))
		.orderBy(asc(callTurns.seq));
	const plan = planTurnMerge(stored, record.turns);
	const before = new Map(stored.map((row) => [row.id, row.text]));
	let redacted = 0;
	const masked_digits: string[] = [];
	for (const step of plan.redact)
		if (await redactStoredTurn(deps, call_id, step.turn_id, step.text)) {
			redacted++;
			const old = before.get(step.turn_id) ?? "";
			const kept = new Set(digitRunsOf(step.text));
			masked_digits.push(...digitRunsOf(old).filter((d) => !kept.has(d)));
		}
	for (const turn of plan.append)
		await appendTurn(deps, call_id, {
			role: turn.role,
			kind: "speech",
			text: turn.text,
		});
	return {
		appended: plan.append.length,
		redacted,
		unchecked: plan.unchecked,
		masked_digits,
	};
}

export interface TurnMerge {
	appended: number;
	redacted: number;
	/** OR-7: record turns the comparison budget left unchecked (audited by the caller). */
	unchecked: number;
	/** OR-1: digit runs the redaction removed from stored rows (a number saved from them is withdrawn). */
	masked_digits: string[];
}
