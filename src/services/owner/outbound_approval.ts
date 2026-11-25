import { and, asc, eq } from "drizzle-orm";
import { outboundApprovals, outboundMessages } from "../../db/schema.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { contentHash } from "../delivery/source_outbound.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";

/**
 * OWNER ONLY. The owner's yes to one queued message, as it is: the words, the channel and the
 * address. The worker refuses it if any of them changes afterwards. Sends nothing.
 */

export interface WaitingMessage {
	readonly id: string;
	readonly channel: string;
	readonly to: string;
	readonly template: string;
	readonly body: string;
	readonly created_at: Date;
}

export async function listWaitingMessages(
	deps: ServiceDeps,
): Promise<WaitingMessage[]> {
	const rows = await deps.db
		.select()
		.from(outboundMessages)
		.where(eq(outboundMessages.status, "pending_approval"))
		.orderBy(asc(outboundMessages.createdAt), asc(outboundMessages.id))
		.limit(200);
	return rows.map((row) => ({
		id: row.id,
		channel: row.channel,
		to: row.toAddress,
		template: row.template,
		body: row.body,
		created_at: row.createdAt,
	}));
}

export type ApprovalError = { code: "not_found" | "not_waiting" | "no_name" };

export async function approveOutboundMessage(
	deps: ServiceDeps,
	input: { message_id: string; by: string },
): Promise<Result<{ message_id: string }, ApprovalError>> {
	const by = input.by.trim().slice(0, 100);
	if (by === "") return err({ code: "no_name" });
	if (!isUuid(input.message_id)) return err({ code: "not_found" });
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [row] = await tx
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, input.message_id))
			.for("update");
		if (row === undefined) return err({ code: "not_found" as const });
		if (row.status !== "pending_approval")
			return err({ code: "not_waiting" as const });
		await tx.insert(outboundApprovals).values({
			messageId: row.id,
			approvedBy: by,
			approvedAt: now,
			contentSha256: contentHash(row),
		});
		await tx
			.update(outboundMessages)
			.set({ status: "approved" })
			.where(
				and(
					eq(outboundMessages.id, row.id),
					eq(outboundMessages.status, "pending_approval"),
				),
			);
		await recordAudit(tx, {
			actor_type: "owner",
			action: "outbound_message_approved",
			entity_type: "outbound_message",
			entity_id: row.id,
			data: { channel: row.channel, template: row.template },
			at: now,
		});
		return ok({ message_id: row.id });
	});
}
