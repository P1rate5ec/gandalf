import type { PendingAction } from "./types.js";

/**
 * Ids of proposed actions that a new proposal in the call replaces, whatever their tool:
 * a call holds at most one pending action, so a caller's "yes" answers exactly one
 * question. Actions in any other status, and actions of other calls, are never returned.
 */
export function supersede(
	existing: readonly PendingAction[],
	incoming: { call_id: string },
): string[] {
	return existing
		.filter(
			(action) =>
				action.status === "proposed" && action.call_id === incoming.call_id,
		)
		.map((action) => action.id);
}
