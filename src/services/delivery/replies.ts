import { and, eq, inArray } from "drizzle-orm";
import type {
	DeliverySender,
	MessageChannel,
} from "../../adapters/messaging/port.js";
import { carrierDeliveries, contacts } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";
import type { FollowUpContext } from "../follow_ups/context.js";
import { recipientsOf, strangerRecipient } from "../follow_ups/drafts.js";
import { withoutCard } from "./card_check.js";
import { begin, finish } from "./ledger.js";
import { at, countsOf, optOutOf } from "./people.js";
import type { Candidate, DeliverySettings, Loaded } from "./settings.js";

/*
 * The receptionist's answer to someone who has just written: sent at once or not at all, never
 * tried again later. It needs no consent beyond the message it answers and no quiet hours, and it
 * has caps of its own; an opt-out stops it, except the one confirmation of that opt-out. A card
 * number in its words, its address or the person's name stops it, as it stops every other send.
 */

export interface ReplyRequest {
	readonly key: string;
	readonly channel: Exclude<MessageChannel, "email">;
	readonly to: string;
	readonly body: string;
	readonly confirms_stop: boolean;
}

/** The one contact with this number; two are nobody's in particular. */
async function contactAt(
	deps: ServiceDeps,
	address: string,
): Promise<string | null> {
	const rows = await deps.db
		.select({ id: contacts.id })
		.from(contacts)
		.where(eq(contacts.phoneE164, address))
		.limit(2);
	return rows.length === 1 ? (rows[0]?.id ?? null) : null;
}

async function loadReply(
	ctx: FollowUpContext,
	settings: DeliverySettings,
	candidate: Candidate,
	request: ReplyRequest,
): Promise<Loaded> {
	const { deps } = ctx;
	const contact_id = await contactAt(deps, request.to);
	const known =
		contact_id === null
			? undefined
			: (await recipientsOf(ctx, [contact_id])).get(contact_id);
	const person = at(
		known ?? strangerRecipient("inbound", candidate.source_id, request.to),
		request.channel,
		request.to,
	);
	return {
		contact_id,
		channel: request.channel,
		address: request.to,
		body: request.body,
		facts: {
			switch_on: settings.text_replies && settings.since !== undefined,
			channel_configured: settings.channels.has(request.channel),
			address: request.to,
			allow_list: settings.allow_list,
			simulated: false,
			wanted: request.body.trim() === "" ? { block: "empty" } : true,
			opted_out: await optOutOf(ctx, person, request.channel, request.to),
			consent: true,
			quiet: false,
			...(await countsOf(
				deps,
				ctx.now,
				candidate.source,
				candidate.key,
				request.to,
			)),
			daily_cap: settings.reply_daily_cap,
			daily_cap_per_recipient: settings.reply_daily_cap_per_recipient,
			exempt: {
				opt_out: request.confirms_stop,
				consent: true,
				quiet: true,
				caps: false,
			},
		},
	};
}

/** The delivery's id when the provider took it; undefined when it did not go or may not have. */
export async function sendReply(
	deps: ServiceDeps,
	settings: DeliverySettings,
	sender: DeliverySender,
	request: ReplyRequest,
): Promise<string | undefined> {
	const candidate: Candidate = {
		source: "text_reply",
		source_id: request.key,
		key: `reply:${request.key}`,
		recipient_kind: "customer",
	};
	// Looked at for a card number as the worker's messages are (ruling (e)), fail closed.
	const started = await begin(deps, candidate, async (ctx) =>
		withoutCard(ctx.deps, await loadReply(ctx, settings, candidate, request)),
	);
	if (started.kind !== "begun") return undefined;
	const { begun } = started;
	const answer = await sender.send({
		channel: request.channel,
		to: request.to,
		body: request.body,
		idempotency_key: begun.id,
	});
	const outcome = await finish(deps, candidate, begun, answer);
	return outcome === "sent" ? begun.id : undefined;
}

/** Whether the carrier reported every one of these as having reached the phone. */
export async function allDelivered(
	deps: ServiceDeps,
	ids: readonly string[],
): Promise<boolean> {
	if (ids.length === 0) return false;
	const rows = await deps.db
		.select({ id: carrierDeliveries.id })
		.from(carrierDeliveries)
		.where(
			and(
				inArray(carrierDeliveries.id, [...ids]),
				eq(carrierDeliveries.state, "delivered"),
			),
		);
	return rows.length === new Set(ids).size;
}
