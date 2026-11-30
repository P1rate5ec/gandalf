import { desc, eq, inArray } from "drizzle-orm";
import {
	auditEvents,
	contacts,
	followUpQueue,
	outboundMessages,
} from "../../db/schema.js";
import { withoutCardNumbers } from "../../domain/delivery/card_address.js";
import { followUpKey, outboundKey } from "../delivery/shown.js";
import { isUuid, type ServiceDeps } from "../deps.js";
import { masked } from "../follow_ups/console.js";
import { outboxIdsOf } from "../follow_ups/outbox_ids.js";

/** The messages and the automatic messages that were answered last, by whom ever. Reads only; addresses are masked. */

const YES: ReadonlyMap<string, boolean> = new Map([
	["outbound_message_approved", true],
	["outbound_message_dropped", false],
	["follow_up_send_approved", true],
	["follow_up_send_declined", false],
]);
const MOST = 10;

export interface Answered {
	readonly kind: "message" | "follow_up";
	readonly at: Date;
	readonly yes: boolean;
	/** A message's template, or what an automatic message is for. */
	readonly what: string;
	/** A message's address, masked as the console masks it; an automatic message's person, a card number in it masked. */
	readonly to: string | null;
	/** The message's status, or the state of the queue's row. */
	readonly status: string;
	/** Of its delivery record; null where no message was made yet. */
	readonly key: string | null;
}

export async function latelyAnswered(deps: ServiceDeps): Promise<Answered[]> {
	const { db } = deps;
	const said = await db
		.select({
			action: auditEvents.action,
			id: auditEvents.entityId,
			at: auditEvents.at,
		})
		.from(auditEvents)
		.where(inArray(auditEvents.action, [...YES.keys()]))
		.orderBy(desc(auditEvents.id))
		.limit(MOST);
	const ids = said.flatMap(({ id }) => (id !== null && isUuid(id) ? [id] : []));
	if (ids.length === 0) return [];
	const messages = new Map(
		(
			await db
				.select({
					id: outboundMessages.id,
					template: outboundMessages.template,
					channel: outboundMessages.channel,
					to: outboundMessages.toAddress,
					status: outboundMessages.status,
				})
				.from(outboundMessages)
				.where(inArray(outboundMessages.id, ids))
		).map((row) => [row.id, row]),
	);
	const queued = new Map(
		(
			await db
				.select({
					id: followUpQueue.id,
					trigger_id: followUpQueue.triggerId,
					state: followUpQueue.state,
					name: contacts.fullName,
				})
				.from(followUpQueue)
				.leftJoin(contacts, eq(contacts.id, followUpQueue.contactId))
				.where(inArray(followUpQueue.id, ids))
		).map((row) => [row.id, row]),
	);
	const made = await outboxIdsOf(deps, [...queued.keys()]);
	return said.flatMap(({ action, id, at }): Answered[] => {
		const yes = YES.get(action);
		if (yes === undefined || id === null) return [];
		const message = messages.get(id);
		if (message !== undefined && action.startsWith("outbound_"))
			return [
				{
					kind: "message",
					at,
					yes,
					what: message.template,
					to: masked(message.channel, message.to),
					status: message.status,
					key: outboundKey(message.id),
				},
			];
		const row = queued.get(id);
		if (row === undefined) return [];
		const outbox = made.get(row.id);
		return [
			{
				kind: "follow_up",
				at,
				yes,
				what: row.trigger_id,
				to: withoutCardNumbers(row.name),
				status: row.state,
				key: outbox === undefined ? null : followUpKey(outbox),
			},
		];
	});
}
