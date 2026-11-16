import { stablePayloadHash } from "../confirmation/hash.js";
import type { ApprovalKind } from "./vocabularies.js";

/**
 * The approval hash (owner tool server specification, section 4): stablePayloadHash
 * over exactly { kind, action, payload, expires_at, requested_by_id }, the function that
 * freezes a caller's read-back. Only those five parts are read, so nothing else on the
 * row (its id, state or decision columns) can move it.
 */

export interface ApprovalHashInput {
	readonly kind: ApprovalKind;
	readonly action: string;
	readonly payload: unknown;
	readonly expires_at: Date;
	/** `mcp:<launch id>` or `system:<build>`. */
	readonly requested_by_id: string;
}

/** 16 lower-case hexadecimal characters; throws on an invalid expiry. */
export function approvalHash(input: ApprovalHashInput): string {
	if (
		!(input.expires_at instanceof Date) ||
		Number.isNaN(input.expires_at.getTime())
	) {
		throw new RangeError("approval hash: invalid expiry");
	}
	return stablePayloadHash({
		kind: input.kind,
		action: input.action,
		payload: input.payload,
		expires_at: input.expires_at,
		requested_by_id: input.requested_by_id,
	});
}
