import { and, desc, eq, inArray } from "drizzle-orm";
import {
	appointments,
	messageOptOuts,
	outboundMessages,
} from "../db/schema.js";
import {
	formatSlotForSpeech,
	type Interval,
} from "../domain/scheduling/index.js";
import { recordAudit } from "./audit.js";
import { type ServiceDeps, ServiceError } from "./deps.js";

/*
 * The written drafts that name a visit (the reply to a booking on the website, and what replaced
 * it). When the visit moves or is cancelled, by any door, the draft still waiting for the owner
 * is withdrawn and one that says what is true now takes its place. A message the owner released
 * is never touched. Runs in the transaction of the change; sends nothing.
 */

export const WEB_REPLY_TEMPLATE = "web_first_reply";
const MOVED = "visit_moved";
const CANCELLED = "visit_cancelled";
const ABOUT_A_VISIT = [WEB_REPLY_TEMPLATE, MOVED, CANCELLED];
/** What a message withdrawn here says of why. */
export const VISIT_CHANGED = "visit_changed";

/** Made again by the program when its visit moves. */
export const isAboutVisit = (template: string): boolean =>
	ABOUT_A_VISIT.includes(template);

export async function addressOptedOut(
	deps: ServiceDeps,
	address: string,
): Promise<boolean> {
	const [last] = await deps.db
		.select({ kind: messageOptOuts.kind })
		.from(messageOptOuts)
		.where(eq(messageOptOuts.address, address.toLowerCase()))
		.orderBy(desc(messageOptOuts.at))
		.limit(1);
	return (
		last?.kind === "stop_keyword" || last?.kind === "owner_console_opt_out"
	);
}

/** The calls that made this visit, from the booking to its last move. */
async function callsOfVisit(
	deps: ServiceDeps,
	appointment_id: string,
): Promise<string[]> {
	const found: string[] = [];
	const seen = new Set<string>();
	let at: string | null = appointment_id;
	while (at !== null && !seen.has(at) && seen.size < 200) {
		seen.add(at);
		const [row]: { call: string | null; from: string | null }[] = await deps.db
			.select({
				call: appointments.createdByCallId,
				from: appointments.rescheduledFromId,
			})
			.from(appointments)
			.where(eq(appointments.id, at));
		if (row?.call != null) found.push(row.call);
		at = row?.from ?? null;
	}
	return found;
}

export async function refreshVisitMessages(
	deps: ServiceDeps,
	change: {
		/** The visit as it was. */
		readonly old: {
			readonly id: string;
			readonly starts_at: Date;
			readonly ends_at: Date;
		};
		/** The visit as it is now; absent when it was cancelled. */
		readonly moved_to?: Interval & {
			readonly id: string;
			readonly visit_number: string | null;
		};
		readonly actor: "receptionist" | "owner";
	},
): Promise<void> {
	const calls = await callsOfVisit(deps, change.old.id);
	if (calls.length === 0) return;
	const messages = await deps.db
		.select()
		.from(outboundMessages)
		.where(
			and(
				inArray(outboundMessages.callId, calls),
				inArray(outboundMessages.template, ABOUT_A_VISIT),
				inArray(outboundMessages.status, [
					"pending_approval",
					"approved",
					"sent",
				]),
			),
		)
		.orderBy(desc(outboundMessages.createdAt), desc(outboundMessages.id))
		.for("update");
	const latest = messages[0];
	if (latest === undefined) return;
	const now = deps.clock.now();
	const waiting = messages.filter((m) => m.status === "pending_approval");
	for (const message of waiting) {
		await deps.db
			.update(outboundMessages)
			.set({ status: "cancelled", error: VISIT_CHANGED })
			.where(
				and(
					eq(outboundMessages.id, message.id),
					eq(outboundMessages.status, "pending_approval"),
				),
			);
		await recordAudit(deps.db, {
			actor_type: change.actor,
			action: "message_withdrawn",
			entity_type: "outbound_message",
			entity_id: message.id,
			data: { template: message.template, reason: "visit_changed" },
			at: now,
		});
	}
	const business = deps.config.business.name;
	// No name, no message (E-16).
	if (business === undefined) return;
	if (await addressOptedOut(deps, latest.toAddress)) return;
	const { moved_to } = change;
	const label = formatSlotForSpeech(
		moved_to ?? change.old,
		deps.config.locale.timezone ?? "UTC",
		now,
	);
	const id = deps.ids.uuid();
	const template = moved_to === undefined ? CANCELLED : MOVED;
	const [made] = await deps.db
		.insert(outboundMessages)
		.values({
			id,
			// The booking's own call, so the next change finds it and an erasure reaches it.
			callId: latest.callId,
			contactId: latest.contactId,
			channel: latest.channel,
			toAddress: latest.toAddress,
			template,
			body: [
				moved_to === undefined
					? `${business}: your visit on ${label} is cancelled.`
					: `${business}: your visit is now on ${label}.`,
				...(moved_to?.visit_number == null
					? []
					: [`Your visit number is ${moved_to.visit_number}.`]),
				...(latest.channel === "sms" ? ["Reply STOP to opt out."] : []),
			].join(" "),
			status: "pending_approval",
			idempotencyKey: `${template}:${moved_to?.id ?? change.old.id}:${latest.channel}`,
			createdAt: now,
		})
		.returning({ id: outboundMessages.id });
	if (made === undefined)
		throw new ServiceError("refreshVisitMessages", "the draft was not stored");
	await recordAudit(deps.db, {
		actor_type: change.actor,
		action: "message_queued",
		entity_type: "outbound_message",
		entity_id: id,
		data: { channel: latest.channel, template },
		at: now,
	});
}
