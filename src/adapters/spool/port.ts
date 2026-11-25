/** Fallback lead spool (R-13): where a lead goes when the database is down. */

export interface SpoolRecord {
	/** UUID; the idempotency key for replay. */
	spool_id: string;
	/** ISO 8601 UTC. */
	recorded_at: string;
	call: {
		provider: string;
		provider_call_id: string;
		from_e164: string | null;
		to_e164: string | null;
	};
	captured: {
		name?: string;
		phone?: string;
		email?: string;
		address?: string;
		need_summary?: string;
	};
	/**
	 * Round 4 (FR-1): `row_id` is the turn's stored identity (absent on older records); replay
	 * trusts it only when it names no other call's turn.
	 */
	turns: { role: "caller" | "assistant"; text: string; row_id?: string }[];
	reason: string;
	/** Task 13b Part I: true when the call's emergency path ran. Absent on older records. */
	urgent?: boolean;
	/**
	 * Task 13b Part Q: true only on a record a simulated session wrote. Absent means a real call
	 * (every older record is one); replay attaches only such a record to a simulated row.
	 */
	simulated?: boolean;
	/**
	 * Task 13c round 2 (OR-1): the session's attempt number for this spool_id, counting from 1.
	 * A higher attempt holds the whole capture as it then stood and replaces the lower ones;
	 * absent on older records (they are matched by content only).
	 */
	attempt?: number;
	/**
	 * HR-4: true when the session withdrew a captured callback number because its digits were
	 * part of a payment card number (the record no longer holds it). Absent otherwise and on older
	 * records. Carries no digits; replay names the withdrawal in the callback task.
	 */
	phone_withdrawn?: boolean;
	/**
	 * N-1: a payment card was completed on the call; the ids of the read-backs the session withdrew
	 * because they held its digits, if any (it may not have reached the database to close them).
	 * Absent otherwise and on older records.
	 */
	withdrawn_actions?: string[];
	/**
	 * S-1: the number the fallback took was withdrawn before the caller confirmed it (its digits may
	 * be a payment card's) and none was given since. Absent otherwise and on older records.
	 */
	number_not_kept?: boolean;
}

export interface CorruptSpoolLine {
	/** 1-based line number in the spool file. */
	line_number: number;
	reason: string;
}

export interface SpoolReadResult {
	records: SpoolRecord[];
	corrupt_lines: CorruptSpoolLine[];
}

export interface SpoolCompaction {
	/** Replayed records removed from the spool file. */
	removed: number;
	/** True when the file changed while compacting, so nothing was rewritten (try again later). */
	skipped: boolean;
}

export interface SpoolPurge {
	/** Imported records (listed as replayed) older than the cutoff, removed (or, in a dry run, removable). */
	removed_replayed: number;
	/** Records never imported: kept however old, because they are the only copy of an outage lead. */
	kept_unreplayed: number;
	/** `recorded_at` of the oldest record never imported; null when there is none. */
	oldest_unreplayed_at: string | null;
	/** Unreadable lines, always kept (a human must look). */
	corrupt_kept: number;
	/** True when the file changed while purging, so nothing was rewritten (try again later). */
	skipped: boolean;
}

export interface LeadSpool {
	/** Durable (fsync'd) before it resolves. */
	append(record: SpoolRecord): Promise<void>;
	/**
	 * Records whose content was not yet applied; corrupt lines are reported, never dropped
	 * silently. When several valid records share a spool_id, the last one not yet applied is the
	 * record (Task 13b Part N; Task 13c: applied is decided by content, not by id).
	 */
	readPending(): Promise<SpoolReadResult>;
	/** Idempotent. Marks applied the content each id was handed out as by the last readPending. */
	markReplayed(spool_ids: string[]): Promise<void>;
	/**
	 * Optional. Rewrites the spool without the lines whose content was applied, so personal
	 * data does not linger on disk in clear text. Corrupt lines are kept (a human must look).
	 */
	compact?(): Promise<SpoolCompaction>;
	/**
	 * Optional (O-6). Removes imported records recorded before `cutoff`. Records never
	 * imported and unreadable lines are kept and counted. A dry run reads only.
	 */
	purgeOlderThan?(
		cutoff: Date,
		options: { dry_run: boolean },
	): Promise<SpoolPurge>;
	/**
	 * Optional (OP-14c). Who holds the lock between rewriters, so a skipped compaction can say
	 * why: the holder's host and pid (unknown for an unreadable lock) and when it was taken.
	 * Undefined when no lock is held.
	 */
	rewriteLockHolder?(): Promise<SpoolLockHolder | undefined>;
	/** Optional (SB-1 fix round 1, SBR-2). Resolves once no write is queued or running. */
	idle?(): Promise<void>;
	/**
	 * Optional (SB-1 fix round 2, C1). True while a write is queued or running: the brain's lock
	 * release reads it at its one synchronous check. A spool never refuses a write at shutdown.
	 */
	writing?(): boolean;
}

export interface SpoolLockHolder {
	readable: boolean;
	host?: string;
	pid?: number;
	taken_at?: Date;
}
