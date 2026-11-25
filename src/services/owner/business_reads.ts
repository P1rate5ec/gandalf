import { and, desc, eq, inArray, like } from "drizzle-orm";
import {
	auditEvents,
	complaints,
	contacts,
	messageConsents,
	messageOptOuts,
	messageTemplates,
	ownerAgentTasks,
} from "../../db/schema.js";
import { normaliseAddress } from "../../domain/automations/engine/claim_normalise.js";
import { isUuid, type ServiceDeps } from "../deps.js";

/* OWNER ONLY, read-only: the records behind the owner's business tools. Bounded lists. */

/** A contact's consent rows, the opt-out events of their addresses, and open complaints. */
export async function consentOf(deps: ServiceDeps, contact_id: string) {
	if (!isUuid(contact_id)) return undefined;
	const [contact] = await deps.db
		.select()
		.from(contacts)
		.where(eq(contacts.id, contact_id));
	if (contact === undefined || contact.deletedAt !== null) return undefined;
	const addresses = (
		[
			["sms", contact.phoneE164],
			["email", contact.email],
		] as const
	).flatMap(([channel, raw]) => {
		const normal = normaliseAddress(channel, raw);
		return normal.ok ? [normal.address] : [];
	});
	const consents = await deps.db
		.select({
			id: messageConsents.id,
			channel: messageConsents.channel,
			purpose: messageConsents.purpose,
			status: messageConsents.status,
			source: messageConsents.source,
			recorded_at: messageConsents.recordedAt,
			expires_at: messageConsents.expiresAt,
			revoked_at: messageConsents.revokedAt,
		})
		.from(messageConsents)
		.where(eq(messageConsents.contactId, contact_id))
		.orderBy(desc(messageConsents.recordedAt))
		.limit(50);
	const opt_outs =
		addresses.length === 0
			? []
			: await deps.db
					.select({
						id: messageOptOuts.id,
						kind: messageOptOuts.kind,
						source: messageOptOuts.source,
						at: messageOptOuts.at,
					})
					.from(messageOptOuts)
					.where(inArray(messageOptOuts.address, addresses))
					.orderBy(desc(messageOptOuts.at))
					.limit(50);
	const open = await deps.db
		.select({ id: complaints.id, opened_at: complaints.openedAt })
		.from(complaints)
		.where(
			and(eq(complaints.contactId, contact_id), eq(complaints.status, "open")),
		)
		.limit(20);
	return { consents, opt_outs, complaints: open };
}

/** What the assistant's tools did, newest first, from the append-only audit trail. */
export async function assistantHistory(deps: ServiceDeps, limit = 50) {
	const rows = await deps.db
		.select({
			at: auditEvents.at,
			action: auditEvents.action,
			task_id: auditEvents.entityId,
			data: auditEvents.data,
		})
		.from(auditEvents)
		.where(like(auditEvents.actorId, "agent:%"))
		.orderBy(desc(auditEvents.id))
		.limit(Math.min(limit, 100));
	return rows.map((row) => {
		const data = (row.data ?? {}) as Record<string, unknown>;
		const word = (key: string): string | null =>
			typeof data[key] === "string" ? data[key] : null;
		return {
			at: row.at,
			action: row.action,
			task_id: row.task_id,
			tool: word("tool"),
			status: word("status"),
			code: word("code"),
			approval_id: word("approval_id"),
		};
	});
}

export async function templateById(deps: ServiceDeps, id: string) {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(messageTemplates)
		.where(eq(messageTemplates.id, id));
	return row;
}

/** The latest tasks, for a history line: no request text. */
export function recentTaskStates(deps: ServiceDeps) {
	return deps.db
		.select({
			id: ownerAgentTasks.id,
			source: ownerAgentTasks.source,
			state: ownerAgentTasks.state,
			created_at: ownerAgentTasks.createdAt,
			finished_at: ownerAgentTasks.finishedAt,
		})
		.from(ownerAgentTasks)
		.orderBy(desc(ownerAgentTasks.createdAt))
		.limit(20);
}
