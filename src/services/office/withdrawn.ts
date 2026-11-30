import { and, eq } from "drizzle-orm";
import {
	auditEvents,
	estimates,
	outboundApprovals,
	outboundMessages,
} from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";
import { VISIT_CHANGED } from "../visit_messages.js";
import type { DocumentSeen } from "./release.js";

/*
 * Why a message that was on the screen waits no more, when nobody answered it: its visit moved, its
 * estimate was changed, or something else took it back. Reads only, after a refusal.
 */

export type Withdrawal =
	| { readonly why: "visit" | "other" }
	| { readonly why: "estimate"; readonly estimate_id: string };

/** undefined: it was answered, with a yes or a no. */
export async function withdrawalOf(
	deps: ServiceDeps,
	message_id: string,
	/** The document of the form; only an estimate is looked at. */
	seen: DocumentSeen | null,
): Promise<Withdrawal | undefined> {
	const { db } = deps;
	const [message] = await db
		.select({
			status: outboundMessages.status,
			error: outboundMessages.error,
			key: outboundMessages.idempotencyKey,
		})
		.from(outboundMessages)
		.where(eq(outboundMessages.id, message_id));
	if (message?.status !== "cancelled") return undefined;
	const [yes] = await db
		.select({ id: outboundApprovals.messageId })
		.from(outboundApprovals)
		.where(eq(outboundApprovals.messageId, message_id))
		.limit(1);
	const [no] = await db
		.select({ id: auditEvents.id })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.entityType, "outbound_message"),
				eq(auditEvents.entityId, message_id),
				eq(auditEvents.action, "outbound_message_dropped"),
			),
		)
		.limit(1);
	if (yes !== undefined || no !== undefined) return undefined;
	if (message.error === VISIT_CHANGED) return { why: "visit" };
	if (seen?.kind !== "estimate") return { why: "other" };
	/* The form's document is the client's word. Only the message's own estimate, as the server
	 * stored it, can be the one that changed: a revision takes the link off the estimate, so the
	 * message's own key (`office:estimate:<id>:v<n>:<message>`, estimates.ts, messages.ts) says. */
	if (!message.key.startsWith(`office:estimate:${seen.id}:v`))
		return { why: "other" };
	const [estimate] = await db
		.select({
			id: estimates.id,
			version: estimates.version,
			at: estimates.updatedAt,
		})
		.from(estimates)
		.where(eq(estimates.id, seen.id));
	return estimate !== undefined &&
		(estimate.version !== seen.version ||
			estimate.at.getTime() !== seen.updated_at_ms)
		? { why: "estimate", estimate_id: estimate.id }
		: { why: "other" };
}
