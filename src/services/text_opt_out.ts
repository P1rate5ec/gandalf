import { and, asc, desc, eq } from "drizzle-orm";
import { calls, consentRecords } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import { inTransaction, type ServiceDeps } from "./deps.js";

/**
 * STOP and START for texts, as consent records of the conversation they came in. Who opted out
 * is read through the conversation's stored, normalised number. No message is sent here.
 */
export const TEXT_CONSENT_WORDING = "text-stop-v1";

export async function recordTextConsent(
	deps: ServiceDeps,
	call_id: string,
	status: "declined" | "given",
): Promise<void> {
	const now = deps.clock.now();
	await inTransaction(deps, async (tx, txDeps) => {
		await tx.insert(consentRecords).values({
			id: txDeps.ids.uuid(),
			callId: call_id,
			kind: "sms",
			status,
			wordingVersion: TEXT_CONSENT_WORDING,
			createdAt: now,
		});
		await recordAudit(tx, {
			actor_type: "system",
			action:
				status === "declined"
					? "text_opt_out_recorded"
					: "text_opt_in_recorded",
			entity_type: "call",
			entity_id: call_id,
			call_id,
			at: now,
		});
	});
}

/** Whether the number's newest text consent is a STOP (a STOP wins a tie). */
export async function hasTextOptOut(
	deps: ServiceDeps,
	from_e164: string,
): Promise<boolean> {
	const [latest] = await deps.db
		.select({ status: consentRecords.status })
		.from(consentRecords)
		.innerJoin(calls, eq(calls.id, consentRecords.callId))
		.where(
			and(
				eq(consentRecords.kind, "sms"),
				eq(calls.fromE164, from_e164),
				eq(calls.isSimulated, false),
			),
		)
		.orderBy(desc(consentRecords.createdAt), asc(consentRecords.status))
		.limit(1);
	return latest?.status === "declined";
}
