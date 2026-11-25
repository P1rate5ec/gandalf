import { and, asc, eq, gte } from "drizzle-orm";
import { calls, outboundApprovals, outboundMessages } from "../../db/schema.js";
import { normaliseAddress } from "../../domain/automations/engine/claim_normalise.js";
import type { ServiceDeps } from "../deps.js";
import type { FollowUpContext } from "../follow_ups/context.js";
import { recipientsOf, sha256Hex } from "../follow_ups/drafts.js";
import {
	at,
	consentOf,
	countsOf,
	isMadeUp,
	optOutOf,
	quietFor,
} from "./people.js";
import {
	type Candidate,
	type DeliverySettings,
	floorOf,
	type Loaded,
} from "./settings.js";

/*
 * Messages queued on a call or drafted by the owner, each approved by the owner one by one
 * (services/owner/outbound_approval.ts). The approval covers exactly the words, the channel and
 * the address it was given for.
 */

export const MAX_CANDIDATES = 1_000;

export function contentHash(message: {
	readonly channel: string;
	readonly toAddress: string;
	readonly body: string;
}): string {
	return sha256Hex(
		JSON.stringify([message.channel, message.toAddress, message.body]),
	);
}

export async function outboundCandidates(
	deps: ServiceDeps,
	settings: DeliverySettings,
	now: Date,
): Promise<Candidate[]> {
	const floor = floorOf(settings, now);
	if (floor === undefined || settings.since === undefined) return [];
	const rows = await deps.db
		.select({ id: outboundMessages.id })
		.from(outboundMessages)
		.innerJoin(
			outboundApprovals,
			eq(outboundApprovals.messageId, outboundMessages.id),
		)
		.where(
			and(
				eq(outboundMessages.status, "approved"),
				gte(outboundMessages.createdAt, settings.since),
				gte(outboundApprovals.approvedAt, floor),
			),
		)
		.orderBy(asc(outboundApprovals.approvedAt), asc(outboundMessages.id))
		.limit(MAX_CANDIDATES);
	return rows.map((row) => ({
		source: "outbound_message",
		source_id: row.id,
		key: `outbound:${row.id}`,
		recipient_kind: "customer",
	}));
}

export async function loadOutbound(
	ctx: FollowUpContext,
	settings: DeliverySettings,
	candidate: Candidate,
): Promise<Loaded | undefined> {
	const { deps } = ctx;
	const [row] = await deps.db
		.select({
			message: outboundMessages,
			approval: outboundApprovals,
			simulated: calls.isSimulated,
			seeded: calls.isSeeded,
		})
		.from(outboundMessages)
		.leftJoin(
			outboundApprovals,
			eq(outboundApprovals.messageId, outboundMessages.id),
		)
		.leftJoin(calls, eq(calls.id, outboundMessages.callId))
		.where(eq(outboundMessages.id, candidate.source_id));
	if (row === undefined) return undefined;
	const { message, approval } = row;
	const channel = message.channel === "email" ? "email" : "sms";
	const known =
		message.contactId === null
			? undefined
			: (await recipientsOf(ctx, [message.contactId])).get(message.contactId);
	const normal = normaliseAddress(channel, message.toAddress);
	const address =
		normal.ok && known !== undefined && known.erased_at === null
			? normal.address
			: null;
	const current = channel === "sms" ? known?.phone : known?.email;
	const mine = current == null ? undefined : normaliseAddress(channel, current);
	const person =
		known === undefined || address === null
			? undefined
			: at(known, channel, address);
	const unchanged =
		approval !== null && approval.contentSha256 === contentHash(message);
	const wanted: Loaded["facts"]["wanted"] =
		message.status !== "approved" || approval === null
			? { hold: "not_approved" }
			: !unchanged
				? { block: "changed_since_approval" }
				: mine?.ok !== true || mine.address !== address
					? { block: "address_changed" }
					: true;
	return {
		contact_id: message.contactId,
		channel,
		address: message.toAddress,
		body: message.body,
		subject:
			ctx.business_name === null
				? "About your request"
				: `A message from ${ctx.business_name}`,
		facts: {
			switch_on: settings.outbound_messages,
			channel_configured: settings.channels.has(channel),
			address,
			allow_list: settings.allow_list,
			simulated:
				row.simulated === true ||
				row.seeded === true ||
				(await isMadeUp(deps, message.contactId)),
			wanted,
			opted_out:
				person === undefined || address === null
					? "uncertain"
					: await optOutOf(ctx, person, channel, address),
			consent:
				person !== undefined && address !== null
					? await consentOf(ctx, person, channel, address, message.callId)
					: false,
			quiet: person === undefined ? null : quietFor(ctx, person),
			...(await countsOf(
				deps,
				ctx.now,
				candidate.source,
				candidate.key,
				message.toAddress,
			)),
			daily_cap: settings.daily_cap,
			daily_cap_per_recipient: settings.daily_cap_per_recipient,
			exempt: { opt_out: false, consent: false, quiet: false, caps: false },
		},
	};
}
