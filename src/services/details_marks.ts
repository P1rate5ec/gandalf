import type { PendingActionRow } from "./pending_actions.js";

/*
 * What a stored save of a caller's details says of itself. It reads values handed to it, and
 * imports and writes nothing, so a reader (call_note_records.ts) takes no writer with it.
 */

export const DETAILS = "save_caller_details";

/** The mark in a read-back's `result`: the phone it held was withdrawn. */
export const PHONE_NOT_KEPT = "phone_not_kept";

export function resultOf(
	row: Pick<PendingActionRow, "result">,
): Record<string, unknown> {
	return row.result !== null && typeof row.result === "object"
		? (row.result as Record<string, unknown>)
		: {};
}

/** R3-W2-C1: reads only `status` and `result.closed_by`, never keys a settle merged in. */
export function rejectedByCaller(
	row: Pick<PendingActionRow, "status" | "result">,
): boolean {
	return (
		row.status === "declined" ||
		(row.status === "superseded" && resultOf(row).closed_by === "caller")
	);
}
