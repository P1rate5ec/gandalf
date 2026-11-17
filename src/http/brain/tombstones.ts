import type { CallSummary } from "../../receptionist/types.js";

/*
 * The summaries of calls this process ended, so a repeated `/end` answers the same summary and a
 * repeated start of the same provider call resumes it. Bounded: the oldest is forgotten first.
 * Moved out of live_calls.ts unchanged (400-line rule), with one field added for EC-8.
 */

const MAX_TOMBSTONES = 1000;

export interface Tombstone {
	providerKey: string;
	summary: CallSummary;
	/** EC-8: ended by `/end`, so input after the grace is 410, not 404. */
	late: boolean;
}

export class Tombstones {
	private readonly byId = new Map<string, Tombstone>();
	private readonly byProvider = new Map<string, string>();

	get(id: string): Tombstone | undefined {
		return this.byId.get(id);
	}

	idOfProvider(key: string): string | undefined {
		return this.byProvider.get(key);
	}

	remember(id: string, tomb: Tombstone): void {
		this.byId.set(id, tomb);
		this.byProvider.set(tomb.providerKey, id);
		while (this.byId.size > MAX_TOMBSTONES) {
			const oldest = this.byId.keys().next().value;
			if (oldest === undefined) break;
			const gone = this.byId.get(oldest);
			this.byId.delete(oldest);
			if (gone !== undefined) this.byProvider.delete(gone.providerKey);
		}
	}
}
