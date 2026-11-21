import type {
	ClaimEffect,
	ClaimFaultCode,
	ClaimPlan,
	ClaimSkipReason,
	DeadReason,
	FailedEffect,
	OwnerTaskEffect,
	OwnerTaskReason,
	SkipEffect,
} from "./claim_contract.js";
import type { Decision } from "./decide.js";

/*
 * The planner's skips, faults, dead letters and owner tasks (spec E-26; contract C7, C8,
 * C12). Split from claim.ts for size. Pure; nothing here throws.
 *
 * Whatever the reason, a skip, a fault or a dead letter of the owner alert carries
 * exactly one urgent owner task; a customer's skip for opt_out_uncertain or for
 * confirmation_not_configured one normal task, and its dead letter one. A customer's
 * fault raises none (it is retried; the dead letter tells the owner). An owner task holds
 * ids and reason codes only: no address, text or fact value.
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
	/** The safe id part of the row's idempotency key (after "fu1:"), or null. */
	readonly key_id: string | null;
}

/** What is known of a claim whose row cannot be read: nothing. */
export const ABOUT_NOTHING: About = Object.freeze({
	owner_alert: false,
	trigger_id: null,
	contact_id: null,
	subject_id: null,
	row_id: null,
	key_id: null,
});

/** A refusal of the claim: a terminal skip (on the merits) or a fault (C12, retried). */
export type Refusal = SkipEffect | FailedEffect;

export const skipOf = (reason: ClaimSkipReason): SkipEffect => ({
	kind: "skip",
	reason,
});
export const faultOf = (fault: ClaimFaultCode): FailedEffect => ({
	kind: "failed",
	fault,
});

/**
 * C8. The owner alert: one key per emergency (trigger and subject), whatever the reason,
 * so every attempt, skip, fault and dead letter of it shares one task. Any other trigger:
 * the task's reason is in the key, so a dead letter and an uncertain hold of one subject
 * are two tasks. A row whose subject cannot be read is keyed by the row id, else by the
 * row's key, so two unreadable rows never share a key unless they are one row. Every part
 * is a safe id (at most 64 characters) or a reason code: at most 175 characters.
 */
function dedupeKey(about: About, reason: OwnerTaskReason): string {
	const trigger = about.trigger_id ?? "unknown";
	const which =
		about.subject_id !== null
			? `subject:${about.subject_id}`
			: about.row_id !== null
				? `row:${about.row_id}`
				: about.key_id !== null
					? `key:${about.key_id}`
					: "unknown";
	return about.owner_alert
		? `claim:${trigger}:${which}`
		: `claim:${trigger}:${which}:${reason}`;
}

/** `detail` is a reason, fault or error code, never text. */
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
		dedupe_key: dedupeKey(about, reason),
		trigger_id: about.trigger_id,
		contact_id: about.contact_id,
		subject_id: about.subject_id,
	};
}

/** The owner task that goes with a refusal, or null where the rule asks for none. */
function taskFor(about: About, refusal: Refusal): OwnerTaskEffect | null {
	switch (refusal.kind) {
		case "skip":
			if (about.owner_alert)
				return ownerTask(about, "owner_alert_skipped", refusal.reason);
			if (
				refusal.reason === "opt_out_uncertain" ||
				refusal.reason === "confirmation_not_configured"
			)
				return ownerTask(about, refusal.reason, refusal.reason);
			return null;
		case "failed":
			return about.owner_alert
				? ownerTask(about, "owner_alert_failed", refusal.fault)
				: null;
		default: {
			const unreachable: never = refusal;
			return unreachable;
		}
	}
}

/** C8, C12: one refusal, with its owner task where the rule asks for one. */
export function refused(
	about: About,
	refusal: Refusal,
	decision: Decision | null,
): ClaimPlan {
	const effects: ClaimEffect[] = [refusal];
	const task = taskFor(about, refusal);
	if (task !== null) effects.push(task);
	return { effects, decision };
}

/** C8: one skip, with its owner task where the rule asks for one. */
export function skipped(
	about: About,
	reason: ClaimSkipReason,
	decision: Decision | null,
): ClaimPlan {
	return refused(about, skipOf(reason), decision);
}

/** C12: one fault, with the owner alert's urgent task. */
export function failed(
	about: About,
	fault: ClaimFaultCode,
	decision: Decision | null,
): ClaimPlan {
	return refused(about, faultOf(fault), decision);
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
