import type { Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import type { DbOrTx, ServiceDeps } from "../deps.js";

/*
 * Shared by the owner's follow-up actions. Every action is the owner's: it is called from
 * the inspection pages behind their login (or a test), never from a public path.
 */

export const OWNER = "owner";

/** What was shown is no longer what stands: the owner looks again. */
export const SEEN_CHANGED = {
	message: "The message has changed since you saw it.",
	campaign: "The campaign has changed since you saw it.",
} as const;

export interface OwnerActionError {
	readonly code:
		| "invalid_input"
		| "not_found"
		| "invalid_transition"
		| "not_allowed";
	readonly message: string;
}
export type OwnerResult<T> = Result<T, OwnerActionError>;

export const refuse = (
	code: OwnerActionError["code"],
	message: string,
): { ok: false; error: OwnerActionError } => ({
	ok: false,
	error: { code, message },
});

export const done = <T>(value: T): { ok: true; value: T } => ({
	ok: true,
	value,
});

/** Ids, codes and counts only (audit.ts). */
export async function auditOwner(
	db: DbOrTx,
	deps: ServiceDeps,
	action: string,
	entity_type: string,
	entity_id: string,
	data?: Record<string, unknown>,
): Promise<void> {
	await recordAudit(db, {
		actor_type: "owner",
		action,
		entity_type,
		entity_id,
		...(data === undefined ? {} : { data }),
		at: deps.clock.now(),
	});
}
