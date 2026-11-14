import { and, count, eq } from "drizzle-orm";
import type {
	CorruptSpoolLine,
	LeadSpool,
	SpoolRecord,
} from "../adapters/spool/port.js";
import { auditEvents, calls, callTurns } from "../db/schema.js";
import {
	normalizeEmail,
	normalizeName,
	normalizePhone,
} from "../domain/contact/index.js";
import { closeUnfinishedActions } from "./action_settle.js";
import { recordAudit } from "./audit.js";
import { appendTurn, endCall, markCallUrgent, startCall } from "./calls.js";
import {
	type CallerDetailsInput,
	saveUnverifiedCallerDetails,
} from "./contacts.js";
import { inTransaction, type ServiceDeps } from "./deps.js";
import { PRIORITY_HIGH, upsertTaskForCall } from "./intake.js";

const IMPORTED_ACTION = "spool_record_imported";
const UNDATED_ACTION = "spool_replay_undated";
const OUTAGE_REASON = "database_unavailable";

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
 * timestamp: fail closed toward counting the call now. Only the brain writes records, with its
 * own clock (buildSpoolRecord); nothing a caller or transport sends reaches this field.
 */
function recordedAt(record: SpoolRecord, now: Date): Date | undefined {
	const raw: unknown = record.recorded_at;
	if (typeof raw !== "string") return undefined;
	const at = Date.parse(raw);
	if (Number.isNaN(at) || at > now.getTime()) return undefined;
	return new Date(at);
}

export interface ReplayReport {
	imported: number;
	already_imported: number;
	/** A refused record also carries a fixed code and the call id it met (no caller data). */
	failed: {
		spool_id: string;
		error_class: string;
		code?: string;
		call_id?: string;
	}[];
	corrupt_lines: CorruptSpoolLine[];
	/** Replayed records removed from the spool file afterwards. */
	compacted: number;
	/** True when compaction was skipped because the file changed meanwhile. */
	compaction_skipped: boolean;
}

function capturedDetails(
	deps: ServiceDeps,
	record: SpoolRecord,
): { details: CallerDetailsInput; unparsed: string[] } {
	const details: CallerDetailsInput = {};
	const unparsed: string[] = [];
	const { captured } = record;
	if (captured.name !== undefined) {
		const name = normalizeName(captured.name);
		if (name.ok) details.full_name = name.value;
		else unparsed.push(`name: ${captured.name}`);
	}
	if (captured.phone !== undefined) {
		const phone = normalizePhone(
			captured.phone,
			deps.config.locale.default_country ?? null,
		);
		if (phone.ok) details.phone_e164 = phone.value.e164;
		else if (phone.error.digits !== undefined)
			details.phone_raw = phone.error.digits;
		else unparsed.push(`phone: ${captured.phone}`);
	}
	if (captured.email !== undefined) {
		const email = normalizeEmail(captured.email);
		if (email.ok) details.email = email.value;
		else unparsed.push(`email: ${captured.email}`);
	}
	if (captured.address !== undefined)
		details.address = captured.address.trim().slice(0, 300);
	return { details, unparsed };
}

/** The import's own audit row for `spool_id`, if it was imported: `call_id` is the imported call. */
async function importOf(
	deps: ServiceDeps,
	spool_id: string,
): Promise<{ call_id: string | null } | undefined> {
	const [row] = await deps.db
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

/**
 * Task 13b Part I: an emergency is not downgraded by the spool. The live path's urgent mark and
 * task (same kind, title and priority; only when `notify_task` is on, as live); fixed text, no
 * caller data.
 */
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

/**
 * Task 13b Part N: an urgent record whose id was already imported (an earlier, emptier record
 * for the call) marks the imported call urgent, once: a call already urgent is left as it is.
 */
async function urgentAfterImport(
	deps: ServiceDeps,
	call_id: string,
): Promise<void> {
	await inTransaction(deps, async (tx, txDeps) => {
		const [call] = await tx
			.select({ urgent: calls.urgent })
			.from(calls)
			.where(eq(calls.id, call_id));
		if (call !== undefined && !call.urgent)
			await markUrgentFromSpool(txDeps, call_id);
	});
}

/**
 * Task 13b Part Q: a real call's record (no `simulated: true`; old records are real) that meets a
 * simulated call row is not imported. It is reported for a person by a fixed code and the call id.
 */
export class SpoolRecordRefused extends Error {
	constructor(
		readonly code: "simulated_row",
		readonly call_id: string,
	) {
		super("spool record refused");
		this.name = "SpoolRecordRefused";
	}
}

async function importRecord(
	deps: ServiceDeps,
	record: SpoolRecord,
): Promise<void> {
	await inTransaction(deps, async (tx, txDeps) => {
		const [row] = await tx
			.select({ id: calls.id, isSimulated: calls.isSimulated })
			.from(calls)
			.where(
				and(
					eq(calls.provider, record.call.provider),
					eq(calls.providerCallId, record.call.provider_call_id),
				),
			);
		if (row?.isSimulated === true && record.simulated !== true)
			throw new SpoolRecordRefused("simulated_row", row.id);
		const { call, created } = await startCall(txDeps, {
			provider: record.call.provider,
			provider_call_id: record.call.provider_call_id,
			from_e164: record.call.from_e164,
			to_e164: record.call.to_e164,
			// Part Q: a simulated session's record creates a simulated row, never a real one.
			is_simulated: record.simulated === true,
			actor: "system",
			// Part Q: only a record a simulated session wrote may resume a simulated row.
			allow_simulated_row: record.simulated === true,
		});
		const at = recordedAt(record, txDeps.clock.now());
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
					at: txDeps.clock.now(),
				});
		}
		const [existingTurns] = await tx
			.select({ n: count() })
			.from(callTurns)
			.where(eq(callTurns.callId, call.id));
		// Turns are appended only when the database has none, so a partial earlier record is not doubled.
		if ((existingTurns?.n ?? 0) === 0) {
			for (const turn of record.turns) {
				await appendTurn(txDeps, call.id, {
					role: turn.role,
					kind: "speech",
					text: turn.text,
				});
			}
		}
		const { details, unparsed } = capturedDetails(txDeps, record);
		await saveUnverifiedCallerDetails(txDeps, call.id, details, "system");
		const body = [
			record.captured.need_summary
				? `Need: ${record.captured.need_summary}`
				: undefined,
			`${whatHappened(record.reason)}; details are unverified.`,
			...unparsed.map((line) => `Unparsed ${line}`),
		]
			.filter((line) => line !== undefined)
			.join("\n");
		await upsertTaskForCall(txDeps, call.id, {
			kind: "callback",
			title:
				record.reason === OUTAGE_REASON
					? "Callback (recovered from outage)"
					: "Callback (recovered call)",
			body,
			actor: "system",
		});
		// Task 13b Part I. A call the live path already marked urgent keeps its own task.
		if (record.urgent === true && !call.urgent)
			await markUrgentFromSpool(txDeps, call.id);
		// Task 13b Part J: nothing is left pending on the call replay ends; on the transaction's
		// own deps (the outer deps.db would deadlock on the call row).
		await closeUnfinishedActions(txDeps, call.id);
		await endCall(txDeps, call.id, "internal_failure");
		// Smaller item 3: a call replay ends closes at the record's own time (the capture ended
		// then), never before it started.
		const startedAt = created && at !== undefined ? at : call.startedAt;
		if (call.endedAt === null && at !== undefined && at >= startedAt)
			await tx.update(calls).set({ endedAt: at }).where(eq(calls.id, call.id));
		await recordAudit(tx, {
			actor_type: "system",
			action: IMPORTED_ACTION,
			entity_type: "spool_record",
			entity_id: record.spool_id,
			call_id: call.id,
			data: { call_created: created, turns: record.turns.length },
			at: txDeps.clock.now(),
		});
	});
}

/** R-13: imports each pending spool record exactly once, keyed by spool_id, then marks them replayed. */
export async function replaySpool(
	spool: LeadSpool,
	deps: ServiceDeps,
): Promise<ReplayReport> {
	const pending = await spool.readPending();
	const report: ReplayReport = {
		imported: 0,
		already_imported: 0,
		failed: [],
		corrupt_lines: pending.corrupt_lines,
		compacted: 0,
		compaction_skipped: false,
	};
	const done: string[] = [];
	for (const record of pending.records) {
		const imported = await importOf(deps, record.spool_id);
		try {
			if (imported !== undefined) {
				// Smaller item 3: counted after its urgent step, so a failure counts once (failed).
				if (record.urgent === true && imported.call_id !== null)
					await urgentAfterImport(deps, imported.call_id);
				report.already_imported++;
			} else {
				await importRecord(deps, record);
				report.imported++;
			}
			done.push(record.spool_id);
		} catch (error) {
			// Not marked done: the record stays in the file for the next run or a person.
			report.failed.push({
				spool_id: record.spool_id,
				error_class:
					error instanceof Error ? error.constructor.name : typeof error,
				...(error instanceof SpoolRecordRefused
					? { code: error.code, call_id: error.call_id }
					: {}),
			});
		}
	}
	if (done.length > 0) await spool.markReplayed(done);
	// Last step, after the imports are committed and marked: drop replayed records
	// from disk. Also runs when nothing new was replayed, so a run that crashed
	// before compacting is finished by the next one.
	if (spool.compact !== undefined) {
		const compaction = await spool.compact();
		report.compacted = compaction.removed;
		report.compaction_skipped = compaction.skipped;
	}
	return report;
}
