import type { Actor } from "../domain/lead/index.js";
import { markCallUrgent } from "./calls.js";
import { inTransaction, type ServiceDeps } from "./deps.js";
import { PRIORITY_HIGH, upsertTaskForCall } from "./intake.js";

/**
 * The one way an emergency on a call is recorded, whoever noticed it (the code's lexicon, the
 * model's report, a request with a danger in it, a spooled call): the high-priority urgent task
 * and the call's urgent mark, in one transaction. Nothing here sends anything.
 */
export const URGENT_TASK_TITLE = "Urgent situation reported";

export async function raiseUrgent(
	deps: ServiceDeps,
	call_id: string,
	input: { body: string; actor?: Actor },
): Promise<{ task_id: string; created: boolean }> {
	return inTransaction(deps, async (_tx, txDeps) => {
		const task = await upsertTaskForCall(txDeps, call_id, {
			kind: "urgent",
			title: URGENT_TASK_TITLE,
			body: input.body,
			priority: PRIORITY_HIGH,
			...(input.actor === undefined ? {} : { actor: input.actor }),
		});
		await markCallUrgent(txDeps, call_id);
		return task;
	});
}
