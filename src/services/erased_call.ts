import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { calls, callTurns, contacts } from "../db/schema.js";
import type { Tx } from "./deps.js";
import { DELETED, EXPIRED } from "./retention_markers.js";

/*
 * Task 13c round 2 (OR-5, OP-15): a call whose data was erased. The contact erase (R-21) marks
 * the contact deleted and its turns DELETED; the age purge marks the transcript EXPIRED. A spool
 * record replayed into such a call adds nothing back: no words, no caller details, no urgent
 * mark, no task. Read under the call row's lock, so an erase that commits first is seen.
 */

/** True when the call's contact is erased or any of its turns carries an erasure marker. */
export async function isErasedCall(tx: Tx, call_id: string): Promise<boolean> {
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
	return marked !== undefined;
}
