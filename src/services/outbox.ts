import { eq } from "drizzle-orm";
import { outboundMessages } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import { type ServiceDeps, ServiceError } from "./deps.js";

export interface QueueMessageInput {
	call_id: string;
	contact_id: string | null;
	channel: "sms" | "email";
	to_address: string;
	template: string;
	body: string;
}

/**
 * Queues an outbound message as pending_approval. Nothing is ever sent here
 * (CLAUDE.md invariant 8); the idempotency key is call + template + channel.
 */
export async function queueMessage(
	deps: ServiceDeps,
	input: QueueMessageInput,
): Promise<{ message_id: string; created: boolean }> {
	const now = deps.clock.now();
	const key = `${input.call_id}:${input.template}:${input.channel}`;
	const inserted = await deps.db
		.insert(outboundMessages)
		.values({
			id: deps.ids.uuid(),
			callId: input.call_id,
			contactId: input.contact_id,
			channel: input.channel,
			toAddress: input.to_address,
			template: input.template,
			body: input.body,
			status: "pending_approval",
			idempotencyKey: key,
			createdAt: now,
		})
		.onConflictDoNothing({ target: outboundMessages.idempotencyKey })
		.returning({ id: outboundMessages.id });
	const created = inserted[0];
	if (created !== undefined) {
		await recordAudit(deps.db, {
			actor_type: "receptionist",
			action: "message_queued",
			entity_type: "outbound_message",
			entity_id: created.id,
			call_id: input.call_id,
			data: { channel: input.channel, template: input.template },
			at: now,
		});
		return { message_id: created.id, created: true };
	}
	const [existing] = await deps.db
		.select({ id: outboundMessages.id })
		.from(outboundMessages)
		.where(eq(outboundMessages.idempotencyKey, key));
	if (existing === undefined)
		throw new ServiceError("queueMessage", "conflicting message disappeared");
	return { message_id: existing.id, created: false };
}
