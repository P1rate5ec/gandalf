import { and, eq, inArray } from "drizzle-orm";
import type { SpoolRecord } from "../adapters/spool/port.js";
import { auditEvents } from "../db/schema.js";
import {
	normalizeEmail,
	normalizeName,
	normalizePhone,
} from "../domain/contact/index.js";
import { redactCardsInNormalForm } from "../domain/safety/index.js";
import type { CallerDetailsInput } from "./contacts.js";
import type { ServiceDeps, Tx } from "./deps.js";

/*
 * A spool record's capture as the import reads it (split from spool_import.ts, 400-line rule):
 * card-redacted, turned into caller details, and (H1R-2) applied only when no later attempt of
 * the same session was applied before it.
 */

/**
 * H1R-5 (fix round 1, F5): the need line is built from this many characters of the captured
 * need summary at most; card redaction and then the long-number rule run on what is kept only.
 * Four times the task text (tasks.ts MAX_TEXT), so the visible task text is the whole summary's
 * whenever its number sequences do not shrink it below a quarter.
 */
export const NEED_SUMMARY_BOUND = 8_192;

/** The first `bound` characters, never ending on the first half of a surrogate pair. */
function prefix(text: string, bound: number): string {
	if (text.length <= bound) return text;
	const cut = text.slice(0, bound);
	const last = cut.charCodeAt(cut.length - 1);
	return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * Round 5 (GR-3, OP-32): every captured field of the record, card-redacted before anything reads
 * it, on the first import and on every later attempt alike (both read the capture through here).
 * F5: the need summary is cut to NEED_SUMMARY_BOUND first, so redaction is handed the kept prefix.
 */
export function redactedCapture(record: SpoolRecord): SpoolRecord["captured"] {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(record.captured)) {
		if (typeof value !== "string") out[key] = value;
		else {
			const kept =
				key === "need_summary" ? prefix(value, NEED_SUMMARY_BOUND) : value;
			// D-137: counted in the digit normal form (fail closed).
			out[key] = redactCardsInNormalForm(kept).text;
		}
	}
	return out as SpoolRecord["captured"];
}

/**
 * Round 5 (GR-2, OP-31): captured digits live only in the transcript turn and the contact's
 * phone fields. A captured field that cannot be stored is named in the callback task by what it
 * was, never by its value; the task points to the call's transcript, which holds the words.
 */
export function capturedDetails(
	deps: ServiceDeps,
	captured: SpoolRecord["captured"],
): { details: CallerDetailsInput; unreadable: string[] } {
	const details: CallerDetailsInput = {};
	const unreadable: string[] = [];
	if (captured.name !== undefined) {
		const name = normalizeName(captured.name);
		if (name.ok) details.full_name = name.value;
		else unreadable.push("A name");
	}
	if (captured.phone !== undefined) {
		const phone = normalizePhone(
			captured.phone,
			deps.config.locale.default_country ?? null,
		);
		if (phone.ok) details.phone_e164 = phone.value.e164;
		else if (phone.error.digits !== undefined)
			details.phone_raw = phone.error.digits;
		else unreadable.push("A phone number");
	}
	if (captured.email !== undefined) {
		const email = normalizeEmail(captured.email);
		if (email.ok) details.email = email.value;
		else unreadable.push("An email address");
	}
	if (captured.address !== undefined)
		details.address = captured.address.trim().slice(0, 300);
	return { details, unreadable };
}

/**
 * H1R-2 (fix round 1, F2): the highest session attempt already applied for `spool_id`, read
 * from the import's and the merges' own audit rows (`attempt`, a small integer the session
 * counts; never caller data), or undefined when none carried one (older records).
 */
export async function appliedAttempt(
	tx: Tx,
	spool_id: string,
	actions: readonly string[],
): Promise<number | undefined> {
	const rows = await tx
		.select({ data: auditEvents.data })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.entityId, spool_id),
				inArray(auditEvents.action, [...actions]),
			),
		);
	let highest: number | undefined;
	for (const { data } of rows) {
		const attempt = (data as { attempt?: unknown } | null)?.attempt;
		if (typeof attempt !== "number" || !Number.isInteger(attempt)) continue;
		if (highest === undefined || attempt > highest) highest = attempt;
	}
	return highest;
}

/**
 * A session counts its attempts from 1; a hand-made spool line could carry any integer, so the
 * audit row keeps at most six digits (never a run the digit rules would call a number).
 */
const MAX_RECORDED_ATTEMPT = 999_999;

/** The record's attempt for its audit row's data (absent on older records). */
export function attemptData(record: SpoolRecord): { attempt?: number } {
	return record.attempt === undefined
		? {}
		: { attempt: Math.min(record.attempt, MAX_RECORDED_ATTEMPT) };
}
