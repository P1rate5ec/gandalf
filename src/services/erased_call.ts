import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { calls, callTurns, contacts, pendingActions } from "../db/schema.js";
import type { DbOrTx } from "./deps.js";
import { DELETED, EXPIRED } from "./retention_markers.js";

/*
 * Task 13c round 2 (OR-5, OP-15): a call whose data was erased. The contact erase (R-21) marks
 * the contact deleted and its turns DELETED; the age purge marks the transcript EXPIRED. A spool
 * record replayed into such a call adds nothing back: no words, no caller details, no urgent
 * mark, no task. Read under the call row's lock, so an erase that commits first is seen.
 */

/** True when the call's contact is erased, or a turn or action of it carries an erasure marker. */
export async function isErasedCall(
	tx: DbOrTx,
	call_id: string,
): Promise<boolean> {
	const [erasedContact] = await tx
		.select({ id: contacts.id })
		.from(calls)
		.innerJoin(contacts, eq(contacts.id, calls.contactId))
		.where(and(eq(calls.id, call_id), isNotNull(contacts.deletedAt)))
		.limit(1);
	if (erasedContact !== undefined) return true;
	const [marked] = await tx
		.select({ id: callTurns.id })
		.from(callTurns)
		.where(
			and(
				eq(callTurns.callId, call_id),
				inArray(callTurns.text, [DELETED, EXPIRED]),
			),
		)
		.limit(1);
	if (marked !== undefined) return true;
	// Round 3 (OP-21): an action whose read-back an erasure or the age purge blanked.
	const [blanked] = await tx
		.select({ id: pendingActions.id })
		.from(pendingActions)
		.where(
			and(
				eq(pendingActions.callId, call_id),
				inArray(pendingActions.readBack, [DELETED, EXPIRED]),
			),
		)
		.limit(1);
	return blanked !== undefined;
}
