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
	turns: { role: "caller" | "assistant"; text: string }[];
	reason: string;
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

export interface LeadSpool {
	/** Durable (fsync'd) before it resolves. */
	append(record: SpoolRecord): Promise<void>;
	/** Records not yet marked replayed; corrupt lines are reported, never dropped silently. */
	readPending(): Promise<SpoolReadResult>;
	/** Idempotent. */
	markReplayed(spool_ids: string[]): Promise<void>;
}
