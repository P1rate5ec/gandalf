import type { CallEndReason } from "../../domain/shared/enums.js";
import { endCall, getCallDetail } from "../../services/calls.js";
import type { ServiceDeps } from "../../services/deps.js";
import { BrainHttpError } from "./errors.js";

/**
 * Ends a call whose live session is gone (a restart lost it) through the services: the call
 * row is finalized and a summary is rebuilt from the stored rows, marked `session_lost`.
 * Split out of live_calls.ts (400-line rule).
 */
export async function endWithoutSession(
	services: ServiceDeps,
	id: string,
	reason: CallEndReason,
): Promise<Record<string, unknown>> {
	const before = await getCallDetail(services, id);
	if (!before.ok) throw new BrainHttpError(404, "call_not_found");
	await endCall(services, id, reason);
	const detail = await getCallDetail(services, id);
	if (!detail.ok) throw new BrainHttpError(404, "call_not_found");
	const ids = (entity: string, actions?: readonly string[]): string[] => [
		...new Set(
			detail.value.audit_events
				.filter(
					(e) =>
						e.entityType === entity &&
						e.entityId !== null &&
						(actions === undefined || actions.includes(e.action)),
				)
				.map((e) => e.entityId as string),
		),
	];
	return {
		call_id: id,
		end_reason: detail.value.call.endReason ?? reason,
		contact_id: detail.value.call.contactId,
		lead_ids: ids("lead", ["lead_created"]),
		appointment_ids: ids("appointment"),
		task_ids: ids("task", ["task_created"]),
		product_request_ids: ids("product_request"),
		is_urgent: detail.value.call.urgent,
		turn_count: detail.value.turns.length,
		metrics: [],
		session_lost: true,
	};
}
