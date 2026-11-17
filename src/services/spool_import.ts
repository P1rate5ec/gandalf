import { and, eq, sql } from "drizzle-orm";
import type { SpoolRecord } from "../adapters/spool/port.js";
import { auditEvents, calls } from "../db/schema.js";
import {
	normalizeEmail,
	normalizeName,
	normalizePhone,
} from "../domain/contact/index.js";
import { maskLongNumbers, redactCardNumbers } from "../domain/safety/index.js";
import { closeUnfinishedActions } from "./action_settle.js";
import { recordAudit } from "./audit.js";
import { endCall, markCallUrgent, startCall } from "./calls.js";
import {
	type CallerDetailsInput,
	saveUnverifiedCallerDetails,
} from "./contacts.js";
import { inTransaction, lockCall, type ServiceDeps, type Tx } from "./deps.js";
import { isErasedCall } from "./erased_call.js";
import { PRIORITY_HIGH, upsertTaskForCall } from "./intake.js";
import { withdrawCallPhone } from "./phone_withdrawal.js";
import { mergeRecordTurns, type TurnMerge } from "./spool_turns.js";

/*
 * Task 13c (D-024): one spool record applied in ONE transaction. Everything that decides
 * "imported or already imported" runs inside it, after a transaction-scoped advisory lock on the
 * record's spool_id (R13B-8): a second replay of the same record, in this process or another,
 * waits there and then sees the first one's import audit. Lock order: the spool_id's advisory
 * lock, then the call row. A record whose spool_id was already imported is merged into the call
 * that import made (its new turns, a pending redaction, the urgent step); it is never imported
 * twice and never counted as imported again.
 */

export const IMPORTED_ACTION = "spool_record_imported";
const MERGED_ACTION = "spool_record_merged";
const UNDATED_ACTION = "spool_replay_undated";
/** OR-5: a record met a call whose data was erased; nothing of it was applied. */
const ERASED_ACTION = "spool_record_skipped_erased";
export const OUTAGE_REASON = "database_unavailable";

/** A record that may not be applied; reported by a fixed code and the call id (no caller data). */
export class SpoolRecordRefused extends Error {
	constructor(
		/** simulated_row: a real call's record met a simulated row; real_row: the reverse. */
		readonly code: "simulated_row" | "real_row",
		readonly call_id: string,
	) {
		super("spool record refused");
		this.name = "SpoolRecordRefused";
	}
}

/** Task 13b Part B: what happened, by the record's reason code; "outage" only for an outage. */
function whatHappened(reason: string): string {
	switch (reason) {
		case OUTAGE_REASON:
			return `Captured during an outage (${reason})`;
		case "greeting_failed":
			return `Captured after the greeting could not be completed (${reason})`;
		case "finalize_failed":
			return `Captured after the call could not be closed normally (${reason})`;
		default:
			return `Captured by the fallback spool (reason code: ${reason})`;
	}
}

/**
 * Task 13b Part E: the record's own time, so a backlog does not count toward today's caps and
 * ages from its own date. Undefined (replay time is used) for a missing, unparseable or future
 * timestamp: fail closed toward counting the call now.
 */
function recordedAt(record: SpoolRecord, now: Date): Date | undefined {
	const raw: unknown = record.recorded_at;
	if (typeof raw !== "string") return undefined;
	const at = Date.parse(raw);
	if (Number.isNaN(at) || at > now.getTime()) return undefined;
	return new Date(at);
}

/**
 * Round 5 (GR-3, OP-32): every captured field of the record, card-redacted before anything reads
 * it, on the first import and on every later attempt alike (both read the capture through here).
 */
function redactedCapture(record: SpoolRecord): SpoolRecord["captured"] {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(record.captured))
		out[key] =
			typeof value === "string" ? redactCardNumbers(value).text : value;
	return out as SpoolRecord["captured"];
}

/**
 * Round 5 (GR-2, OP-31): captured digits live only in the transcript turn and the contact's
 * phone fields. A captured field that cannot be stored is named in the callback task by what it
 * was, never by its value; the task points to the call's transcript, which holds the words.
 */
function capturedDetails(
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

/** Task 13b Part I: the live path's urgent mark and task (fixed text, no caller data). */
async function markUrgentFromSpool(
	deps: ServiceDeps,
	call_id: string,
): Promise<void> {
	await markCallUrgent(deps, call_id);
	if (deps.config.emergency.notify_task)
		await upsertTaskForCall(deps, call_id, {
			kind: "urgent",
			title: "Urgent situation reported",
			body: "An emergency was reported on this call while it was captured by the fallback spool. Read the transcript.",
			priority: PRIORITY_HIGH,
			actor: "system",
		});
}

/** The import's own audit row for `spool_id`: `call_id` is the imported call. */
async function importOf(
	tx: Tx,
	spool_id: string,
): Promise<{ call_id: string | null } | undefined> {
	const [row] = await tx
		.select({ call_id: auditEvents.callId })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.action, IMPORTED_ACTION),
				eq(auditEvents.entityId, spool_id),
			),
		)
		.limit(1);
	return row;
}

/** Simulated and real never share a row (R13B-6), in either direction. */
function refuseMismatch(
	row: { id: string; isSimulated: boolean },
	record: SpoolRecord,
): void {
	const simulated = record.simulated === true;
	if (row.isSimulated === simulated) return;
	throw new SpoolRecordRefused(
		row.isSimulated ? "simulated_row" : "real_row",
		row.id,
	);
}

/** Under the call row's lock: the urgent step once (a call already urgent keeps its own task). */
async function urgentOnce(
	tx: Tx,
	deps: ServiceDeps,
	call_id: string,
	record: SpoolRecord,
): Promise<boolean> {
	if (record.urgent !== true) return false;
	const [call] = await tx
		.select({ urgent: calls.urgent })
		.from(calls)
		.where(eq(calls.id, call_id));
	if (call === undefined || call.urgent) return false;
	await markUrgentFromSpool(deps, call_id);
	return true;
}

/** OR-5: one audit row (the record's id, no caller data) for a record an erasure stops. */
async function auditErased(
	tx: Tx,
	deps: ServiceDeps,
	call_id: string,
	record: SpoolRecord,
): Promise<void> {
	await recordAudit(tx, {
		actor_type: "system",
		action: ERASED_ACTION,
		entity_type: "spool_record",
		entity_id: record.spool_id,
		call_id,
		data: { erased: true, turns: record.turns.length },
		at: deps.clock.now(),
	});
}

/**
 * OR-1, after the turns are merged: a saved phone made of digits that the redaction of a row
 * named by its id masked is withdrawn (it was a card's; withdrawCallPhone keeps a confirmed one).
 */
async function afterTurnMerge(
	deps: ServiceDeps,
	call_id: string,
	turns: TurnMerge,
): Promise<void> {
	if (turns.masked_digits.length > 0)
		await withdrawCallPhone(deps, call_id, turns.masked_digits);
}

/** A later attempt for a spool_id already imported: merged into that import's call. */
async function mergeIntoImported(
	tx: Tx,
	deps: ServiceDeps,
	call_id: string | null,
	record: SpoolRecord,
): Promise<void> {
	if (call_id === null) return;
	const [row] = await tx
		.select({
			id: calls.id,
			isSimulated: calls.isSimulated,
			contactId: calls.contactId,
		})
		.from(calls)
		.where(eq(calls.id, call_id));
	// The call was erased since (retention): its late words are not brought back.
	if (row === undefined) return;
	refuseMismatch(row, record);
	await lockCall(tx, row.id);
	// OR-5: an erased or expired call gets nothing back; the record still counts as applied.
	if (await isErasedCall(tx, row.id))
		return auditErased(tx, deps, row.id, record);
	const turns = await mergeRecordTurns(deps, row.id, record);
	const urgent = await urgentOnce(tx, deps, row.id, record);
	if (row.contactId === null) {
		const { details } = capturedDetails(deps, redactedCapture(record));
		await saveUnverifiedCallerDetails(deps, row.id, details, "system");
	}
	// Round 3: after the details are saved, so a phone made of card digits is withdrawn again.
	await afterTurnMerge(deps, row.id, turns);
	if (turns.appended > 0 || turns.redacted > 0 || urgent)
		await recordAudit(tx, {
			actor_type: "system",
			action: MERGED_ACTION,
			entity_type: "spool_record",
			entity_id: record.spool_id,
			call_id: row.id,
			data: {
				turns_added: turns.appended,
				turns_redacted: turns.redacted,
				urgent_raised: urgent,
			},
			at: deps.clock.now(),
		});
}

/** The first import's caller details, callback task and urgent step (never on an erased call). */
async function addCapturedWork(
	tx: Tx,
	deps: ServiceDeps,
	call_id: string,
	record: SpoolRecord,
): Promise<void> {
	const captured = redactedCapture(record);
	const { details, unreadable } = capturedDetails(deps, captured);
	await saveUnverifiedCallerDetails(deps, call_id, details, "system");
	const body = [
		captured.need_summary
			? `Need: ${maskLongNumbers(captured.need_summary)}`
			: undefined,
		`${whatHappened(record.reason)}; details are unverified.`,
		...unreadable.map(
			(what) =>
				`${what} was given that could not be read; see the call's transcript.`,
		),
	]
		.filter((line) => line !== undefined)
		.join("\n");
	await upsertTaskForCall(deps, call_id, {
		kind: "callback",
		title:
			record.reason === OUTAGE_REASON
				? "Callback (recovered from outage)"
				: "Callback (recovered call)",
		body,
		// F1: never the registry's "request did not go through" task, nor another writer's.
		match: "kind_and_title",
		actor: "system",
	});
	// Task 13b Part I. A call the live path already marked urgent keeps its own task.
	await urgentOnce(tx, deps, call_id, record);
}

/** The first import of a spool_id: the call row (found or made), its turns, details and tasks. */
async function importNew(
	tx: Tx,
	deps: ServiceDeps,
	record: SpoolRecord,
): Promise<void> {
	const [existing] = await tx
		.select({ id: calls.id, isSimulated: calls.isSimulated })
		.from(calls)
		.where(
			and(
				eq(calls.provider, record.call.provider),
				eq(calls.providerCallId, record.call.provider_call_id),
			),
		);
	if (existing !== undefined) refuseMismatch(existing, record);
	const { call, created } = await startCall(deps, {
		provider: record.call.provider,
		provider_call_id: record.call.provider_call_id,
		from_e164: record.call.from_e164,
		to_e164: record.call.to_e164,
		// Part Q: a simulated session's record makes a simulated row, never a real one.
		is_simulated: record.simulated === true,
		actor: "system",
	});
	await lockCall(tx, call.id);
	// OR-5: a call row the live path made and an erasure blanked since gets nothing back.
	const erased = !created && (await isErasedCall(tx, call.id));
	if (erased) await auditErased(tx, deps, call.id, record);
	const at = recordedAt(record, deps.clock.now());
	if (created) {
		if (at !== undefined)
			await tx
				.update(calls)
				.set({ startedAt: at })
				.where(eq(calls.id, call.id));
		else
			await recordAudit(tx, {
				actor_type: "system",
				action: UNDATED_ACTION,
				entity_type: "call",
				entity_id: call.id,
				call_id: call.id,
				data: {},
				at: deps.clock.now(),
			});
	}
	const turns = erased
		? undefined
		: await mergeRecordTurns(deps, call.id, record);
	if (turns !== undefined) await addCapturedWork(tx, deps, call.id, record);
	// Round 3: after the details are saved, so a phone made of card digits is withdrawn again.
	if (turns !== undefined) await afterTurnMerge(deps, call.id, turns);
	// Task 13b Part J: nothing is left pending on the call replay ends.
	await closeUnfinishedActions(deps, call.id);
	await endCall(deps, call.id, "internal_failure");
	// A call replay ends closes at the record's own time, never before it started.
	const startedAt = created && at !== undefined ? at : call.startedAt;
	if (call.endedAt === null && at !== undefined && at >= startedAt)
		await tx.update(calls).set({ endedAt: at }).where(eq(calls.id, call.id));
	await recordAudit(tx, {
		actor_type: "system",
		action: IMPORTED_ACTION,
		entity_type: "spool_record",
		entity_id: record.spool_id,
		call_id: call.id,
		data: {
			call_created: created,
			turns: record.turns.length,
			turns_added: turns?.appended ?? 0,
		},
		at: deps.clock.now(),
	});
}

/**
 * Applies one record exactly once: "imported" the first time its spool_id is seen,
 * "already_imported" after (its new content merged). Throws, with nothing written, on a refusal
 * or a database failure.
 */
export function applyRecord(
	deps: ServiceDeps,
	record: SpoolRecord,
): Promise<"imported" | "already_imported"> {
	return inTransaction(deps, async (tx, txDeps) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext(${`spool_record:${record.spool_id}`}))`,
		);
		const imported = await importOf(tx, record.spool_id);
		if (imported !== undefined) {
			await mergeIntoImported(tx, txDeps, imported.call_id, record);
			return "already_imported";
		}
		await importNew(tx, txDeps, record);
		return "imported";
	});
}
