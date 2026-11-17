import type {
	CorruptSpoolLine,
	LeadSpool,
	SpoolLockHolder,
} from "../adapters/spool/port.js";
import type { ServiceDeps } from "./deps.js";
import { applyRecord, SpoolRecordRefused } from "./spool_import.js";

export { SpoolRecordRefused } from "./spool_import.js";

export interface ReplayReport {
	imported: number;
	/** Records whose spool_id was imported before; anything new in them was merged (Task 13c). */
	already_imported: number;
	/** A refused record also carries a fixed code and the call id it met (no caller data). */
	failed: {
		spool_id: string;
		error_class: string;
		code?: string;
		call_id?: string;
	}[];
	corrupt_lines: CorruptSpoolLine[];
	/** Applied records removed from the spool file afterwards. */
	compacted: number;
	/** True when compaction was skipped (the file changed, or another rewrite holds the lock). */
	compaction_skipped: boolean;
	/** OP-14c: who holds the rewrite lock when compaction was skipped for it (no caller data). */
	compaction_lock?: SpoolLockHolder;
}

/**
 * R-13, Task 13c (D-024): applies each pending spool record exactly once (spool_import.ts), marks
 * the applied ones, then compacts. The spool removes a line only once its own content was
 * marked applied, so a crash at any step leaves the line for the next run, which applies it
 * again idempotently (its turns are matched by content, its import by the spool_id's audit).
 */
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
		try {
			const outcome = await applyRecord(deps, record);
			report[outcome]++;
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
	// Last step, after the imports are committed and marked: drop applied records from disk.
	// Also runs when nothing new was applied, so a run that crashed before compacting is
	// finished by the next one.
	if (spool.compact !== undefined) {
		const compaction = await spool.compact();
		report.compacted = compaction.removed;
		report.compaction_skipped = compaction.skipped;
		const holder = compaction.skipped
			? await spool.rewriteLockHolder?.()
			: undefined;
		if (holder !== undefined) report.compaction_lock = holder;
	}
	return report;
}
