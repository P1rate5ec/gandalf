import { createHash } from "node:crypto";
import { z } from "zod";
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
	turns: z.array(
		z.object({ role: z.enum(["caller", "assistant"]), text: z.string() }),
	),
	reason: z.string(),
	// Task 13b Part I: optional; any value but a boolean makes the line corrupt.
	urgent: z.boolean().optional(),
	// Task 13b Part Q: optional; any value but a boolean makes the line corrupt.
	simulated: z.boolean().optional(),
	// Task 13c round 2 (OR-1): the session's attempt number for this spool_id (1, 2, ...).
	attempt: z.number().int().positive().optional(),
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

/**
 * Task 13c round 2 (OR-1): true when `later` is a newer attempt of the same session than
 * `earlier` and therefore replaces it. Each attempt carries the session's whole capture as it
 * then stood, so a value a later attempt no longer holds was withdrawn (a number that turned out
 * to be part of a card) or redacted, never lost. Both lines must carry an attempt number and
 * agree on the call, the simulated flag and urgency (an urgent earlier needs an urgent later);
 * anything else is decided by `covers` alone.
 */
export function supersedes(later: SpoolRecord, earlier: SpoolRecord): boolean {
	if (later.spool_id !== earlier.spool_id) return false;
	if (later.attempt === undefined || earlier.attempt === undefined)
		return false;
	if (later.attempt <= earlier.attempt) return false;
	if (JSON.stringify(later.call) !== JSON.stringify(earlier.call)) return false;
	if ((later.simulated === true) !== (earlier.simulated === true)) return false;
	return earlier.urgent !== true || later.urgent === true;
}
