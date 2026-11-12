import type {
	LeadSpool,
	SpoolReadResult,
	SpoolRecord,
} from "../../../src/adapters/spool/port.js";

/** In-memory spool for CLI wiring tests. */
export class MemorySpool implements LeadSpool {
	readonly records: SpoolRecord[] = [];
	async append(record: SpoolRecord): Promise<void> {
		this.records.push(record);
	}
	async readPending(): Promise<SpoolReadResult> {
		return { records: [...this.records], corrupt_lines: [] };
	}
	async markReplayed(): Promise<void> {}
}
