import { auditEvents } from "../db/schema.js";
import type { ActorType } from "../domain/shared/enums.js";
import type { DbOrTx } from "./deps.js";

/**
 * One row of the append-only audit trail. `data` must stay small and
 * non-sensitive: ids, codes, counts, field names. Never transcripts, names,
 * phone numbers or card numbers.
 */
export interface AuditEvent {
	actor_type: ActorType;
	actor_id?: string;
	action: string;
	entity_type?: string;
	entity_id?: string;
	call_id?: string | null;
	data?: Record<string, unknown>;
	at: Date;
}

export async function recordAudit(
	dbOrTx: DbOrTx,
	event: AuditEvent,
): Promise<void> {
	await dbOrTx.insert(auditEvents).values({
		at: event.at,
		actorType: event.actor_type,
		actorId: event.actor_id ?? null,
		action: event.action,
		entityType: event.entity_type ?? null,
		entityId: event.entity_id ?? null,
		callId: event.call_id ?? null,
		data: event.data ?? null,
	});
}
