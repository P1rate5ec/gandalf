import { createHash } from "node:crypto";
import { z } from "zod";
import {
	isCardRedactionOf,
	redactCardNumbers,
} from "../../domain/safety/index.js";
import type { SpoolRecord } from "./port.js";

/*
 * The spool file's lines (Task 13c, D-024). A line is a record only when it is whole (ends in a
 * line break) and matches the schema; anything else is a corrupt line, kept for a person. A
 * record's identity for "was it applied" is its CONTENT: the digest of its canonical form (the
 * schema's parse output, so key order, spacing and unknown keys do not matter).
 */

/** A longer line is reported corrupt without being parsed. */
export const MAX_LINE_CHARS = 16 * 1024 * 1024;

export const spoolRecordSchema = z.object({
	spool_id: z.uuid(),
	recorded_at: z.iso.datetime(),
	call: z.object({
		provider: z.string(),
		provider_call_id: z.string(),
		from_e164: z.string().nullable(),
		to_e164: z.string().nullable(),
	}),
	captured: z.object({
		name: z.string().optional(),
		phone: z.string().optional(),
		email: z.string().optional(),
		address: z.string().optional(),
		need_summary: z.string().optional(),
	}),
	// Round 4 (FR-1): a turn's identity is any string here (replay decides whether to trust it),
	// so a malformed id never makes the line corrupt.
	turns: z.array(
		z.object({
			role: z.enum(["caller", "assistant"]),
			text: z.string(),
			row_id: z.string().optional(),
		}),
	),
	reason: z.string(),
	// Task 13b Part I: optional; any value but a boolean makes the line corrupt.
	urgent: z.boolean().optional(),
	// Task 13b Part Q: optional; any value but a boolean makes the line corrupt.
	simulated: z.boolean().optional(),
	// Task 13c round 2 (OR-1): the session's attempt number for this spool_id (1, 2, ...).
	attempt: z.number().int().positive().optional(),
	// HR-4: optional; any value but a boolean makes the line corrupt.
	phone_withdrawn: z.boolean().optional(),
	// N-1: ids only; any string here (the import acts only on an action of the record's call).
	withdrawn_actions: z.array(z.string()).optional(),
	number_not_kept: z.boolean().optional(),
});

export type ParsedLine =
	| { ok: true; record: SpoolRecord; digest: string }
	| { ok: false; reason: string };

/** The digest of a record's canonical form (sha256, hex). */
export function digestOf(record: SpoolRecord): string {
	const canonical = spoolRecordSchema.parse(record);
	return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** One line's record and digest, or why it is corrupt. */
export function parseLine(line: string): ParsedLine {
	if (line.length > MAX_LINE_CHARS)
		return { ok: false, reason: "longer than the spool line limit" };
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return { ok: false, reason: "not valid JSON" };
	}
	const result = spoolRecordSchema.safeParse(parsed);
	if (!result.success) {
		const fields = result.error.issues.map(
			(i) => i.path.join(".") || "(record)",
		);
		return {
			ok: false,
			reason: `does not match the spool record schema: ${[...new Set(fields)].join(", ")}`,
		};
	}
	const record = result.data as SpoolRecord;
	return {
		ok: true,
		record,
		digest: createHash("sha256")
			.update(JSON.stringify(result.data))
			.digest("hex"),
	};
}

/** The record as one line, newline included (what append writes). */
export function lineOf(record: SpoolRecord): string {
	return `${JSON.stringify(spoolRecordSchema.parse(record))}\n`;
}

/**
 * The whole lines of `text` (each without its line break) with their 1-based numbers, and the
 * trailing part after the last line break (a line still being written, or torn), if any.
 */
export function wholeLines(text: string): {
	lines: { line_number: number; text: string }[];
	partial: string;
} {
	const parts = text.split("\n");
	const partial = parts.pop() ?? "";
	return {
		lines: parts.map((line, index) => ({ line_number: index + 1, text: line })),
		partial,
	};
}

/** Every read-back `earlier` withdrew is withdrawn by `later` too. */
function namesEveryWithdrawal(
	later: SpoolRecord,
	earlier: SpoolRecord,
): boolean {
	const named = new Set(later.withdrawn_actions);
	return (earlier.withdrawn_actions ?? []).every((id) => named.has(id));
}

function turnKey(turn: SpoolRecord["turns"][number]): string {
	return `${turn.role}\u0000${turn.text}`;
}

/**
 * True when applying `later` also applies everything `earlier` says (both for one spool_id):
 * the same call, reason and flags (an urgent earlier needs an urgent later), every captured
 * value of `earlier` equal in `later`, and every turn of `earlier` in `later` (as many times).
 * Exact comparison only: anything else is applied on its own in a later run.
 */
export function covers(later: SpoolRecord, earlier: SpoolRecord): boolean {
	if (later.spool_id !== earlier.spool_id) return false;
	if (JSON.stringify(later.call) !== JSON.stringify(earlier.call)) return false;
	if (later.reason !== earlier.reason) return false;
	if ((later.simulated === true) !== (earlier.simulated === true)) return false;
	if (earlier.urgent === true && later.urgent !== true) return false;
	if (earlier.phone_withdrawn === true && later.phone_withdrawn !== true)
		return false;
	if (!namesEveryWithdrawal(later, earlier)) return false;
	const keys = Object.keys(
		earlier.captured,
	) as (keyof SpoolRecord["captured"])[];
	if (keys.some((key) => earlier.captured[key] !== later.captured[key]))
		return false;
	const counts = new Map<string, number>();
	for (const turn of later.turns) {
		const key = turnKey(turn);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	for (const turn of earlier.turns) {
		const key = turnKey(turn);
		const left = counts.get(key) ?? 0;
		if (left === 0) return false;
		counts.set(key, left - 1);
	}
	return true;
}

/** Turns one check may compare (each comparison is linear in the texts); more fails safe. */
const MAX_HOLD_COMPARISONS = 20_000;

/** `later` holds `earlier`: the same text, or it with digit runs redacted (a card number). */
function holdsTurn(
	later: SpoolRecord["turns"][number],
	earlier: SpoolRecord["turns"][number],
): boolean {
	if (later.role !== earlier.role) return false;
	if (later.text === earlier.text) return true;
	return (
		later.text === redactCardNumbers(earlier.text).text ||
		isCardRedactionOf(later.text, earlier.text)
	);
}

/**
 * Round 3 (ER-8): every turn of `earlier` is held by its own turn of `later` (equal, or more
 * redacted). Exact matches are taken first; then each remaining earlier turn takes the first
 * free later turn that holds it. Bounded: past the comparison budget the answer is false, so
 * both attempts are applied (each turn is stored once by the merge), never one lost unseen.
 */
export function holdsEveryTurn(
	later: SpoolRecord,
	earlier: SpoolRecord,
): boolean {
	if (earlier.turns.length > later.turns.length) return false;
	const free = new Map<string, number[]>();
	later.turns.forEach((turn, index) => {
		const list = free.get(turnKey(turn)) ?? [];
		list.push(index);
		free.set(turnKey(turn), list);
	});
	const used = new Array<boolean>(later.turns.length).fill(false);
	const rest: SpoolRecord["turns"] = [];
	for (const turn of earlier.turns) {
		const index = free.get(turnKey(turn))?.shift();
		if (index === undefined) rest.push(turn);
		else used[index] = true;
	}
	let budget = MAX_HOLD_COMPARISONS;
	for (const turn of rest) {
		let found = false;
		for (const [index, candidate] of later.turns.entries()) {
			if (used[index]) continue;
			if (--budget < 0) return false;
			if (holdsTurn(candidate, turn)) {
				used[index] = true;
				found = true;
				break;
			}
		}
		if (!found) return false;
	}
	return true;
}

/**
 * Task 13c round 2 (OR-1): true when `later` is a newer attempt of the same session than
 * `earlier` and therefore replaces it. Each attempt carries the session's whole capture as it
 * then stood, so a value a later attempt no longer holds was withdrawn (a number that turned out
 * to be part of a card) or redacted, never lost. Both lines must carry an attempt number and
 * agree on the call, the simulated flag and urgency (an urgent earlier needs an urgent later);
 * round 3 (ER-8): the later must also hold every turn of the earlier, allowing for redaction.
 * Anything else is decided by `covers` alone.
 */
export function supersedes(later: SpoolRecord, earlier: SpoolRecord): boolean {
	if (later.spool_id !== earlier.spool_id) return false;
	if (later.attempt === undefined || earlier.attempt === undefined)
		return false;
	if (later.attempt <= earlier.attempt) return false;
	if (JSON.stringify(later.call) !== JSON.stringify(earlier.call)) return false;
	if ((later.simulated === true) !== (earlier.simulated === true)) return false;
	if (earlier.urgent === true && later.urgent !== true) return false;
	if (earlier.phone_withdrawn === true && later.phone_withdrawn !== true)
		return false;
	if (!namesEveryWithdrawal(later, earlier)) return false;
	return holdsEveryTurn(later, earlier);
}
