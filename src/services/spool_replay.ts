import { and, count, eq } from "drizzle-orm";
import type {
	CorruptSpoolLine,
	LeadSpool,
	SpoolRecord,
} from "../adapters/spool/port.js";
import { auditEvents, callTurns } from "../db/schema.js";
import {
	normalizeEmail,
	normalizeName,
	normalizePhone,
} from "../domain/contact/index.js";
import { recordAudit } from "./audit.js";
import { appendTurn, endCall, startCall } from "./calls.js";
import {
	type CallerDetailsInput,
	saveUnverifiedCallerDetails,
} from "./contacts.js";
import { inTransaction, type ServiceDeps } from "./deps.js";
import { upsertTaskForCall } from "./intake.js";

const IMPORTED_ACTION = "spool_record_imported";

export interface ReplayReport {
	imported: number;
	already_imported: number;
	failed: { spool_id: string; error_class: string }[];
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

async function alreadyImported(
	deps: ServiceDeps,
	spool_id: string,
): Promise<boolean> {
	const [row] = await deps.db
		.select({ n: count() })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.action, IMPORTED_ACTION),
				eq(auditEvents.entityId, spool_id),
			),
		);
	return (row?.n ?? 0) > 0;
}

async function importRecord(
	deps: ServiceDeps,
	record: SpoolRecord,
): Promise<void> {
	await inTransaction(deps, async (tx, txDeps) => {
		const { call, created } = await startCall(txDeps, {
			provider: record.call.provider,
			provider_call_id: record.call.provider_call_id,
			from_e164: record.call.from_e164,
			to_e164: record.call.to_e164,
			is_simulated: false,
			actor: "system",
		});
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
			`Captured during an outage (${record.reason}); details are unverified.`,
			...unparsed.map((line) => `Unparsed ${line}`),
		]
			.filter((line) => line !== undefined)
			.join("\n");
		await upsertTaskForCall(txDeps, call.id, {
			kind: "callback",
			title: "Callback (recovered from outage)",
			body,
			actor: "system",
		});
		await endCall(txDeps, call.id, "internal_failure");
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
		if (await alreadyImported(deps, record.spool_id)) {
			report.already_imported++;
			done.push(record.spool_id);
			continue;
		}
		try {
			await importRecord(deps, record);
			report.imported++;
			done.push(record.spool_id);
		} catch (error) {
			report.failed.push({
				spool_id: record.spool_id,
				error_class:
					error instanceof Error ? error.constructor.name : typeof error,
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
