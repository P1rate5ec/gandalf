import { desc, eq } from "drizzle-orm";
import { pendingActions } from "../db/schema.js";
import type { ServiceDeps } from "./deps.js";
import { upsertTaskForCall } from "./intake.js";

/*
 * S-1 (invariant 7): a phone number read back and not yet confirmed was withdrawn because its
 * digits may have been a payment card's. The caller is asked for it again; when the call ends and
 * no other number was given, the team is told in fixed words. No digits; the caller ID is neither
 * changed nor called confirmed.
 */

export const NUMBER_NOT_KEPT = {
	title: "Caller gave a phone number that was not kept",
	body: "A phone number was given on this call but not kept, because its digits may have been part of a payment card, and the caller did not give another. Read the call record; if the call came from a number, it is on the call and is not confirmed.",
} as const;

/** The mark in a read-back's `result`: the phone it held was withdrawn. */
export const PHONE_NOT_KEPT = "phone_not_kept";

const PHONE_FIELDS: readonly string[] = ["phone_e164", "phone_raw"];

/** One task per call. */
export async function raiseNumberNotKept(
	deps: ServiceDeps,
	call_id: string,
): Promise<true> {
	await upsertTaskForCall(deps, call_id, {
		kind: "follow_up",
		...NUMBER_NOT_KEPT,
		match: "kind_and_title",
		actor: "system",
	});
	return true;
}

/**
 * At every end of a call, under its lock: the latest read-back that held a phone is one whose
 * phone was withdrawn.
 */
export async function raiseIfNumberNotKept(
	deps: ServiceDeps,
	call_id: string,
): Promise<boolean> {
	const rows = await deps.db
		.select({ payload: pendingActions.payload, result: pendingActions.result })
		.from(pendingActions)
		.where(eq(pendingActions.callId, call_id))
		.orderBy(desc(pendingActions.createdAt), desc(pendingActions.id));
	for (const { payload, result } of rows) {
		if (PHONE_NOT_KEPT in ((result ?? {}) as Record<string, unknown>))
			return raiseNumberNotKept(deps, call_id);
		const given = (payload ?? {}) as Record<string, unknown>;
		if (PHONE_FIELDS.some((field) => given[field] !== undefined)) return false;
	}
	return false;
}
