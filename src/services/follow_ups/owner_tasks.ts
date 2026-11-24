import { and, eq, inArray } from "drizzle-orm";
import { followUpTaskKeys, tasks } from "../../db/schema.js";
import type {
	ClaimOwnerTaskPort,
	OwnerTaskEffect,
} from "../../domain/automations/engine/claim_contract.js";
import type { TaskKind } from "../../domain/shared/enums.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";

/*
 * Owner tasks of the follow-up engine: one OPEN task per dedupe key (contract C8). Titles
 * are fixed words and codes; no address, message text or name is in one.
 */

const TITLES: Readonly<Record<string, string>> = {
	opt_out_uncertain:
		"Follow-up held: a message may be a STOP. Clear it or opt them out",
	opt_out_unattributed:
		"Follow-ups held: a STOP from an address that cannot be read",
	owner_alert_skipped: "Emergency alert was not sent",
	owner_alert_failed: "Emergency alert failed",
	dead_letter: "A follow-up could not be sent and was given up",
	confirmation_not_configured: "A STOP was not confirmed: no approved wording",
	claim_refused: "A follow-up was refused: unusable data",
	sent_without_message_id: "A follow-up went out without a message id",
};

export interface FollowUpTask {
	readonly dedupe_key: string;
	readonly reason: string;
	readonly title: string;
	readonly detail: string | null;
	readonly urgent: boolean;
	readonly kind?: TaskKind;
	readonly contact_id?: string | null;
	readonly lead_id?: string | null;
	/** Raised once ever under its key, even when the owner has closed it. */
	readonly once?: boolean;
}

/** Opens the task, or updates the detail of the one already open under its key. */
export function raiseFollowUpTask(
	deps: ServiceDeps,
	input: FollowUpTask,
): Promise<{ opened: boolean }> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		if (input.once === true) {
			const [ever] = await tx
				.select({ key: followUpTaskKeys.dedupeKey })
				.from(followUpTaskKeys)
				.where(eq(followUpTaskKeys.dedupeKey, input.dedupe_key));
			if (ever !== undefined) return { opened: false };
		}
		const [known] = await tx
			.select({ task_id: followUpTaskKeys.taskId })
			.from(followUpTaskKeys)
			.innerJoin(tasks, eq(tasks.id, followUpTaskKeys.taskId))
			.where(
				and(
					eq(followUpTaskKeys.dedupeKey, input.dedupe_key),
					inArray(tasks.status, ["open", "in_progress"]),
				),
			);
		if (known !== undefined) {
			await tx
				.update(followUpTaskKeys)
				.set({ detail: input.detail, updatedAt: now })
				.where(eq(followUpTaskKeys.dedupeKey, input.dedupe_key));
			return { opened: false };
		}
		const task_id = txDeps.ids.uuid();
		const contactId =
			typeof input.contact_id === "string" && isUuid(input.contact_id)
				? input.contact_id
				: null;
		await tx.insert(tasks).values({
			id: task_id,
			kind: input.kind ?? (input.urgent ? "urgent" : "follow_up"),
			title: input.title,
			body: input.detail === null ? null : `Reason: ${input.detail}`,
			priority: input.urgent ? 2 : 0,
			contactId,
			leadId: input.lead_id ?? null,
			createdAt: now,
			updatedAt: now,
		});
		await tx
			.insert(followUpTaskKeys)
			.values({
				dedupeKey: input.dedupe_key,
				taskId: task_id,
				reason: input.reason,
				detail: input.detail,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: followUpTaskKeys.dedupeKey,
				set: { taskId: task_id, detail: input.detail, updatedAt: now },
			});
		await recordAudit(tx, {
			actor_type: "system",
			action: "follow_up_task_raised",
			entity_type: "task",
			entity_id: task_id,
			data: { reason: input.reason, detail: input.detail },
			at: now,
		});
		return { opened: true };
	});
}

/** The engine's owner-task effects, as the runner's port carries them out. */
export function ownerTaskPort(deps: ServiceDeps): ClaimOwnerTaskPort {
	return {
		async raise(task: OwnerTaskEffect): Promise<void> {
			await raiseFollowUpTask(deps, {
				dedupe_key: task.dedupe_key,
				reason: task.reason,
				title: TITLES[task.reason] ?? "A follow-up needs you",
				detail: task.detail,
				urgent: task.urgency === "urgent",
				contact_id: task.contact_id,
			});
		},
	};
}
