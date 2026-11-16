import { stablePayloadHash } from "../../confirmation/hash.js";
import { field, isRecord, text } from "./read.js";

/*
 * One key per (trigger, recipient, trigger instance) (spec E-07): "fu1:" and the stable
 * hash of exactly the four parts, so it is the same across runs, processes and key
 * orders, and parts cannot run into each other. The function is not part of it: two
 * functions sharing a trigger share the key.
 */

export const IDEMPOTENCY_KEY_PREFIX = "fu1:";

export interface KeyParts {
	trigger_id: string;
	contact_id: string;
	subject_id: string;
	occurrence: string;
}

export function keyOf(parts: KeyParts): string {
	return `${IDEMPOTENCY_KEY_PREFIX}${stablePayloadHash({
		trigger_id: parts.trigger_id,
		contact_id: parts.contact_id,
		subject_id: parts.subject_id,
		occurrence: parts.occurrence,
	})}`;
}

/** null unless all four parts are own, non-empty strings of a plain object. */
export function idempotencyKey(input: unknown): string | null {
	if (!isRecord(input)) return null;
	try {
		const trigger_id = text(field(input, "trigger_id"));
		const contact_id = text(field(input, "contact_id"));
		const subject_id = text(field(input, "subject_id"));
		const occurrence = text(field(input, "occurrence"));
		if (
			trigger_id === undefined ||
			contact_id === undefined ||
			subject_id === undefined ||
			occurrence === undefined
		)
			return null;
		return keyOf({ trigger_id, contact_id, subject_id, occurrence });
	} catch {
		return null;
	}
}
