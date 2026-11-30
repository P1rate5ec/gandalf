import type { LeadKind, TaskKind } from "../shared/enums.js";

/*
 * What a note is made of: the records of one call, read by its id (services/call_note_records.ts).
 * No word a model wrote, but the job types, which are only compared with the configured services.
 */

export type CallSort =
	| "phone"
	| "test_phone"
	| "web_form"
	| "web_chat"
	| "text";

/** One save of a caller's details on this call. */
export interface DetailsAction {
	readonly status: string;
	/** Read back, agreed to, and saved. */
	readonly committed: boolean;
	readonly rejected_by_caller: boolean;
	/** Its number was taken back: the digits may have been a payment card's. */
	readonly phone_withdrawn: boolean;
	readonly created_at: Date;
	readonly resolved_at: Date | null;
	readonly name?: string;
	readonly phone?: string;
}

/** What this call did to one visit. */
export interface VisitStep {
	readonly kind: "booked" | "moved" | "cancelled" | "change_requested";
	readonly appointment_id: string;
	/** Moved: the visit it was moved from. */
	readonly from_id: string | null;
	readonly starts_at: Date;
}

export interface NoteRecords {
	readonly call: {
		readonly sort: CallSort;
		readonly ended_at: Date | null;
		readonly end_reason: string | null;
		readonly from_e164: string | null;
		readonly urgent: boolean;
		readonly simulated: boolean;
		readonly seeded: boolean;
	};
	readonly erased: boolean;
	/** The caller spoke or pressed a key. */
	readonly caller_heard: boolean;
	readonly details: readonly DetailsAction[];
	/** Names of the fields saved without a read-back; never their values. */
	readonly unverified_fields: readonly string[];
	/** Card digits given on this call: whether, when last, and whether one time is not known. */
	readonly card: {
		readonly any: boolean;
		readonly undated: boolean;
		readonly last_at: Date | null;
	};
	/**
	 * RD-N32: a complete phone the caller said was masked whole on this call (rule D), so the
	 * transcript lost a number: the note's safety line. From the `card_redacted` audit's
	 * `phone_masked` flag; holds no digit. Absent: not recorded.
	 */
	readonly phone_masked?: boolean;
	readonly lead_kinds: readonly LeadKind[];
	readonly job_types: readonly string[];
	readonly products: readonly string[];
	readonly task_kinds: readonly TaskKind[];
	readonly visits: readonly VisitStep[];
	readonly transferred: boolean;
	readonly waiting: {
		readonly open_tasks: readonly TaskKind[];
		readonly alert: boolean;
		readonly messages: number;
		readonly product_requests: number;
	};
	/** The configured services' names. */
	readonly services: readonly string[];
	readonly timezone: string | null;
}
