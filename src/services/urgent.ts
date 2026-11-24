import { ownerAlerts } from "../db/schema.js";
import type { Actor } from "../domain/lead/index.js";
import { recordAudit } from "./audit.js";
import { markCallUrgent } from "./calls.js";
import { inTransaction, type ServiceDeps } from "./deps.js";
import { PRIORITY_HIGH, upsertTaskForCall } from "./intake.js";

/**
 * The one way an emergency on a call is recorded, whoever noticed it (the code's lexicon, the
 * model's report, a request with a danger in it, a spooled call): the high-priority urgent task,
 * the call's urgent mark and one owner alert per call, in one transaction. The alert is queued;
 * nothing here sends anything.
 */
export const URGENT_TASK_TITLE = "Urgent situation reported";

export async function raiseUrgent(
	deps: ServiceDeps,
	call_id: string,
	input: { body: string; actor?: Actor },
): Promise<{ task_id: string; created: boolean }> {
	return inTransaction(deps, async (tx, txDeps) => {
		const task = await upsertTaskForCall(txDeps, call_id, {
			kind: "urgent",
			title: URGENT_TASK_TITLE,
			body: input.body,
			priority: PRIORITY_HIGH,
			...(input.actor === undefined ? {} : { actor: input.actor }),
		});
		await markCallUrgent(txDeps, call_id);
		const now = deps.clock.now();
		const queued = await tx
			.insert(ownerAlerts)
			.values({
				id: txDeps.ids.uuid(),
				kind: "emergency",
				status: "queued",
				callId: call_id,
				taskId: task.task_id,
				createdAt: now,
				updatedAt: now,
			})
			.onConflictDoNothing({
				target: [ownerAlerts.callId, ownerAlerts.kind],
			})
			.returning({ id: ownerAlerts.id });
		const alert = queued[0];
		if (alert !== undefined)
			await recordAudit(tx, {
				actor_type: "system",
				action: "owner_alert_queued",
				entity_type: "owner_alert",
				entity_id: alert.id,
				call_id,
				data: { kind: "emergency" },
				at: now,
			});
		return task;
	});
}
