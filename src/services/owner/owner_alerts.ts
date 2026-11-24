import { and, asc, eq, isNull } from "drizzle-orm";
import { ownerAlerts } from "../../db/schema.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";

export type OwnerAlertRow = typeof ownerAlerts.$inferSelect;

/** OWNER ONLY. The alerts, oldest first; `unacknowledged` keeps only those still waiting. */
export async function listOwnerAlerts(
	deps: ServiceDeps,
	options: { unacknowledged?: boolean },
): Promise<OwnerAlertRow[]> {
	const query = deps.db.select().from(ownerAlerts);
	const rows =
		options.unacknowledged === true
			? query.where(isNull(ownerAlerts.acknowledgedAt))
			: query;
	return rows.orderBy(asc(ownerAlerts.createdAt), asc(ownerAlerts.id));
}

export type AcknowledgeError = { code: "not_found" | "no_name" };

/**
 * OWNER ONLY. Records that someone has seen the alert; the first acknowledgement stands. It
 * does not change the alert's delivery status, the urgent task or the call.
 */
export async function acknowledgeOwnerAlert(
	deps: ServiceDeps,
	input: { alert_id: string; by: string },
): Promise<Result<{ first: boolean }, AcknowledgeError>> {
	const by = input.by.trim().slice(0, 100);
	if (by === "") return err({ code: "no_name" });
	if (!isUuid(input.alert_id)) return err({ code: "not_found" });
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [updated] = await tx
			.update(ownerAlerts)
			.set({ acknowledgedAt: now, acknowledgedBy: by, updatedAt: now })
			.where(
				and(
					eq(ownerAlerts.id, input.alert_id),
					isNull(ownerAlerts.acknowledgedAt),
				),
			)
			.returning({ id: ownerAlerts.id, call_id: ownerAlerts.callId });
		if (updated !== undefined) {
			await recordAudit(tx, {
				actor_type: "owner",
				action: "owner_alert_acknowledged",
				entity_type: "owner_alert",
				entity_id: updated.id,
				call_id: updated.call_id,
				at: now,
			});
			return ok({ first: true });
		}
		const [existing] = await tx
			.select({ id: ownerAlerts.id })
			.from(ownerAlerts)
			.where(eq(ownerAlerts.id, input.alert_id));
		return existing === undefined
			? err({ code: "not_found" as const })
			: ok({ first: false });
	});
}
