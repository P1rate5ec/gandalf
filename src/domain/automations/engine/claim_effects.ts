import type {
	ClaimEffect,
	ClaimPlan,
	ClaimSkipReason,
	DeadReason,
	OwnerTaskEffect,
	OwnerTaskReason,
} from "./claim_contract.js";
import type { Decision } from "./decide.js";

/*
 * The planner's skips, dead letters and owner tasks (spec E-26; contract C7, C8). Split
 * from claim.ts for size. Pure; nothing here throws.
 *
 * Whatever the reason, a skip or a dead letter of the owner alert carries exactly one
 * urgent owner task, and a skip for opt_out_uncertain one task. An owner task holds ids
 * and reason codes only: no address, text or fact value.
 */

/**
 * What an owner task may say about the row. Every id is a safe id (read.ts safeId) or
 * null: a value that is not one (an address or free text in an id's place) is left out.
 */
export interface About {
	readonly owner_alert: boolean;
	readonly trigger_id: string | null;
	readonly contact_id: string | null;
	readonly subject_id: string | null;
	readonly row_id: string | null;
}

/** What is known of a claim whose row cannot be read: nothing. */
export const ABOUT_NOTHING: About = Object.freeze({
	owner_alert: false,
	trigger_id: null,
	contact_id: null,
	subject_id: null,
	row_id: null,
});

/**
 * One key per (trigger, subject), so the port keeps one task however often it is raised:
 * every attempt, skip and dead letter of one emergency shares it. A row whose subject
 * cannot be read is keyed by the row instead. At most 143 characters (safe ids are 64).
 */
function dedupeKey(about: About): string {
	const trigger = about.trigger_id ?? "unknown";
	if (about.subject_id !== null)
		return `claim:${trigger}:subject:${about.subject_id}`;
	if (about.row_id !== null) return `claim:${trigger}:row:${about.row_id}`;
	return `claim:${trigger}:unknown`;
}

/** `detail` is a reason or error code, never text. */
export function ownerTask(
	about: About,
	reason: OwnerTaskReason,
	detail: string | null,
): OwnerTaskEffect {
	return {
		kind: "owner_task",
		urgency: about.owner_alert ? "urgent" : "normal",
		reason,
		detail,
		dedupe_key: dedupeKey(about),
		trigger_id: about.trigger_id,
		contact_id: about.contact_id,
		subject_id: about.subject_id,
	};
}

/** C8: one skip, with its owner task where the rule asks for one. */
export function skipped(
	about: About,
	reason: ClaimSkipReason,
	decision: Decision | null,
): ClaimPlan {
	const effects: ClaimEffect[] = [{ kind: "skip", reason }];
	if (about.owner_alert)
		effects.push(ownerTask(about, "owner_alert_skipped", reason));
	else if (reason === "opt_out_uncertain")
		effects.push(ownerTask(about, "opt_out_uncertain", reason));
	return { effects, decision };
}

/** C7: a dead letter always tells the owner. */
export function dead(about: About, reason: DeadReason): ClaimPlan {
	return {
		effects: [
			{ kind: "dead", reason },
			ownerTask(
				about,
				about.owner_alert ? "owner_alert_failed" : "dead_letter",
				reason,
			),
		],
		decision: null,
	};
}
