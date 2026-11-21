import {
	type ClaimEffect,
	type ClaimFaultCode,
	type ClaimPlan,
	type ClaimSkipReason,
	type DeadReason,
	type FailedEffect,
	type OwnerTaskEffect,
	type OwnerTaskReason,
	type SkipEffect,
	UNATTRIBUTED_EVENT_KEY_PREFIX,
	UNUSABLE_DATA_SKIP_REASONS,
} from "./claim_contract.js";
import type { Decision } from "./decide.js";
import { safeId } from "./read.js";

/*
 * The planner's skips, faults, dead letters and owner tasks (spec E-26; contract C7, C8,
 * C12, C15 and C3 b). Split from claim.ts for size. Pure; nothing here throws.
 *
 * Whatever the reason, a skip, a fault or a dead letter of the owner alert carries
 * exactly one urgent owner task. A customer's skip carries one normal task for
 * opt_out_uncertain, confirmation_not_configured and the refusals of unusable data (C15:
 * claim_refused); every other customer skip is a decision on the merits and is silent.
 * A customer's fault raises none (it is retried; the dead letter tells the owner). An
 * owner task holds ids and reason codes only: no address, text or fact value, and every
 * id in it is a task id (taskId) or null.
 */

/**
 * What an owner task may say about the row. Every id is a task id (taskId) or null: a
 * value that is not one (an address, a phone-shaped id or free text) is left out.
 */
export interface About {
	readonly owner_alert: boolean;
	readonly trigger_id: string | null;
	readonly contact_id: string | null;
	/** null until C6 has bound the fresh candidate to the row, for the owner alert (C8, ruling 6). */
	readonly subject_id: string | null;
	readonly row_id: string | null;
	/** The task id part of the row's idempotency key (after "fu1:"), or null. */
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

/** Digits only: phone-shaped, so never written to a task or a key (C8, ruling 10). */
const DIGITS_ONLY = /^[0-9]+$/;

/** C8: a safe id (read.ts safeId) that is not digits only; undefined otherwise. */
export function taskId(value: unknown): string | undefined {
	const id = safeId(value);
	return id === undefined || DIGITS_ONLY.test(id) ? undefined : id;
}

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

const UNUSABLE_DATA: ReadonlySet<string> = new Set(UNUSABLE_DATA_SKIP_REASONS);

/** The row's own part of a key: the row id, else the key's id, else `unknown`. */
function rowPart(about: About): string {
	return about.row_id !== null
		? `row:${about.row_id}`
		: about.key_id !== null
			? `key:${about.key_id}`
			: "unknown";
}

/**
 * C8. The owner alert: one key per emergency (trigger and subject), whatever the reason,
 * so every attempt, skip, fault and dead letter of it shares one task. Any other trigger:
 * the task's reason is in the key, so a dead letter and an uncertain hold of one subject
 * are two tasks. With no subject (unreadable, or not yet bound) the row's part stands in,
 * so two rows never share a key unless they are one row. Every part is a task id (at most
 * 64 characters) or a reason code: at most 175 characters.
 */
function dedupeKey(about: About, reason: OwnerTaskReason): string {
	const trigger = about.trigger_id ?? "unknown";
	const which =
		about.subject_id !== null ? `subject:${about.subject_id}` : rowPart(about);
	return about.owner_alert
		? `claim:${trigger}:${which}`
		: `claim:${trigger}:${which}:${reason}`;
}

/** C13, C15: a customer task keyed per row, whatever the subject. */
function rowKey(about: About, reason: OwnerTaskReason): string {
	return `claim:${about.trigger_id ?? "unknown"}:${rowPart(about)}:${reason}`;
}

/** `detail` is a reason, fault or error code, never text. */
export function ownerTask(
	about: About,
	reason: OwnerTaskReason,
	detail: string | null,
	dedupe_key: string = dedupeKey(about, reason),
): OwnerTaskEffect {
	return {
		kind: "owner_task",
		urgency: about.owner_alert ? "urgent" : "normal",
		reason,
		detail,
		dedupe_key,
		trigger_id: about.trigger_id,
		contact_id: about.contact_id,
		subject_id: about.subject_id,
	};
}

/**
 * C13 (ruling 7): a customer row delivered with no usable message id. Normal, keyed by
 * the row, naming the row's trigger and contact and no subject.
 */
export function sentWithoutIdTask(about: About): OwnerTaskEffect {
	const customer: About = { ...about, owner_alert: false, subject_id: null };
	return ownerTask(
		customer,
		"sent_without_message_id",
		null,
		rowKey(customer, "sent_without_message_id"),
	);
}

/** C15 (ruling 8): the one task of a customer's refusal of unusable data. */
function refusedTask(about: About, reason: ClaimSkipReason): OwnerTaskEffect {
	const key =
		reason === "address_not_normalisable" && about.contact_id !== null
			? `claim:contact:${about.contact_id}:address_not_normalisable`
			: rowKey(about, "claim_refused");
	return ownerTask(about, "claim_refused", reason, key);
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
			if (UNUSABLE_DATA.has(refusal.reason))
				return refusedTask(about, refusal.reason);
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

/** C8, C12, C15: one refusal, with its owner task where the rule asks for one. */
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

/**
 * C3 (b), C8 (ruling 2): the hold for unattributed events. The skip opt_out_uncertain and,
 * instead of the row's own task, one normal task per standing event, naming no trigger,
 * contact or subject: keyed by the event's id when it is a task id, else by the row's own
 * form. One task per distinct key, in the order the events stand.
 */
export function heldUnattributed(
	about: About,
	eventIds: readonly (string | null)[],
	decision: Decision,
): ClaimPlan {
	const rowForm = dedupeKey(
		{ ...about, owner_alert: false },
		"opt_out_unattributed",
	);
	const keys = new Set<string>();
	for (const id of eventIds)
		keys.add(id === null ? rowForm : `${UNATTRIBUTED_EVENT_KEY_PREFIX}${id}`);
	const effects: ClaimEffect[] = [skipOf("opt_out_uncertain")];
	for (const dedupe_key of keys)
		effects.push({
			kind: "owner_task",
			urgency: "normal",
			reason: "opt_out_unattributed",
			detail: "opt_out_uncertain",
			dedupe_key,
			trigger_id: null,
			contact_id: null,
			subject_id: null,
		});
	return { effects, decision };
}
