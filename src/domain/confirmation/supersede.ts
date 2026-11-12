import type { PendingAction } from "./types.js";

/**
 * Ids of proposed actions that a new proposal of the same tool replaces, so a
 * corrected read-back leaves the old one unconfirmable. The caller passes the
 * pending actions of one call; an optional call_id narrows further.
 */
export function supersede(
	existing: readonly PendingAction[],
	incoming: { tool_name: string; call_id?: string },
): string[] {
	return existing
		.filter(
			(action) =>
				action.status === "proposed" &&
				action.tool_name === incoming.tool_name &&
				(incoming.call_id === undefined || action.call_id === incoming.call_id),
		)
		.map((action) => action.id);
}
