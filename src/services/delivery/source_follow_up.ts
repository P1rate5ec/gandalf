import { and, asc, eq, gte } from "drizzle-orm";
import { followUpOutbox, followUpQueue } from "../../db/schema.js";
import { STOP_CONFIRMATION } from "../../domain/automations/run/templates.js";
import { DRAFT_FLAGGED } from "../../domain/delivery/draft_check.js";
import type { ServiceDeps } from "../deps.js";
import { bodyOf, claimFactsFor, plan } from "../follow_ups/assemble.js";
import type { FollowUpContext } from "../follow_ups/context.js";
import type { Recipient } from "../follow_ups/drafts.js";
import { claimRowOf, type QueueRow } from "../follow_ups/queue.js";
import { rebuild } from "../follow_ups/run.js";
import { flagsWith } from "./draft_rules.js";
import { at, countsOf, isMadeUp, optOutOf, quietFor } from "./people.js";
import {
	type Candidate,
	type DeliverySettings,
	floorOf,
	type Loaded,
} from "./settings.js";
import { MAX_CANDIDATES } from "./source_outbound.js";

/*
 * What the follow-up engine put in its local outbox. The engine's yes was given when the row was
 * made; here it is asked again with everything as it is now, and the message goes only if it
 * says send, to the same address, in the same words.
 */

export async function followUpCandidates(
	deps: ServiceDeps,
	settings: DeliverySettings,
	now: Date,
): Promise<Candidate[]> {
	const floor = floorOf(settings, now);
	const { since } = settings;
	if (floor === undefined || since === undefined) return [];
	const rows = await deps.db
		.select({ id: followUpOutbox.id })
		.from(followUpOutbox)
		.innerJoin(followUpQueue, eq(followUpQueue.id, followUpOutbox.queueId))
		.where(
			and(
				gte(followUpOutbox.deliveredAt, floor),
				/* The outbox row is dated when a late clock carried it out; its queue row's birth is when
				   it was made. `since`, not the moving floor: one held overnight must not age out. */
				gte(followUpQueue.createdAt, since),
			),
		)
		.orderBy(asc(followUpOutbox.deliveredAt), asc(followUpOutbox.id))
		.limit(MAX_CANDIDATES);
	return rows.map((row) => ({
		source: "follow_up",
		source_id: row.id,
		key: `follow_up:${row.id}`,
		recipient_kind: "customer",
	}));
}

interface EngineSays {
	readonly wanted: Loaded["facts"]["wanted"];
	readonly person: Recipient | undefined;
}

async function askEngine(
	ctx: FollowUpContext,
	outbox: typeof followUpOutbox.$inferSelect,
	queued: QueueRow,
): Promise<EngineSays> {
	// The owner's own alerts go by the alert path, and a STOP is answered in its conversation.
	if (outbox.triggerId === "owner_alert")
		return { wanted: { block: "sent_as_owner_alert" }, person: undefined };
	if (outbox.triggerId === STOP_CONFIRMATION)
		return { wanted: { block: "answered_in_conversation" }, person: undefined };
	if (!ctx.switches_readable)
		return { wanted: { hold: "switches_unreadable" }, person: undefined };
	// A link of the website that this process has no key to write again: not refused for good.
	const site = ctx.deps.config.website.address;
	if (
		ctx.deps.booking_links === undefined &&
		site !== undefined &&
		outbox.body.includes(`${site}/b/`)
	)
		return { wanted: { hold: "link_key_missing" }, person: undefined };
	const now = await rebuild(ctx, queued);
	if (now === undefined)
		return { wanted: { block: "no_longer_due" }, person: undefined };
	const person = now.draft.recipient;
	const facts = await claimFactsFor(ctx, now.draft, now.to, false);
	const planned = plan(
		ctx,
		{ ...claimRowOf(queued), attempts: 0, claims: 1 },
		{
			...facts,
			// This very message is not a message sent before it.
			history: (facts.history as readonly Record<string, unknown>[]).filter(
				(row) => row.idempotency_key !== queued.idempotencyKey,
			),
		},
	);
	const { decision } = planned;
	if (decision === null)
		return { wanted: { hold: "engine_gave_no_answer" }, person };
	if (decision.outcome === "defer")
		return { wanted: { hold: decision.reason }, person };
	if (decision.outcome === "needs_approval")
		return { wanted: { hold: "needs_approval" }, person };
	if (decision.outcome !== "send")
		return { wanted: { block: decision.reason }, person };
	const { template } = now.to;
	const same =
		template !== undefined &&
		now.to.channel === outbox.channel &&
		now.to.address === outbox.toAddress &&
		bodyOf(ctx, now.draft, template) === outbox.body;
	return { wanted: same ? true : { block: "changed_since_queued" }, person };
}

export async function loadFollowUp(
	ctx: FollowUpContext,
	settings: DeliverySettings,
	candidate: Candidate,
): Promise<Loaded | undefined> {
	const { deps } = ctx;
	const [row] = await deps.db
		.select({ outbox: followUpOutbox, queued: followUpQueue })
		.from(followUpOutbox)
		.innerJoin(followUpQueue, eq(followUpQueue.id, followUpOutbox.queueId))
		.where(and(eq(followUpOutbox.id, candidate.source_id)));
	if (row === undefined) return undefined;
	const { outbox, queued } = row;
	const channel = outbox.channel === "email" ? "email" : "sms";
	const engine = await askEngine(ctx, outbox, queued);
	const person =
		engine.person === undefined
			? undefined
			: at(engine.person, channel, outbox.toAddress);
	/* D-179: nobody reads this one before it goes, so what the written-draft check finds stops it. */
	const flags =
		engine.wanted === true
			? flagsWith(deps.config, ctx.settings, {
					body: outbox.body,
					own_numbers: [outbox.toAddress, engine.person?.phone],
					carries_document: false,
				})
			: [];
	const wanted: Loaded["facts"]["wanted"] =
		flags.length > 0 ? { block: DRAFT_FLAGGED } : engine.wanted;
	const willing = wanted === true && person !== undefined;
	return {
		contact_id: outbox.contactId,
		channel,
		address: outbox.toAddress,
		body: outbox.body,
		subject:
			ctx.business_name === null
				? "About your request"
				: `A message from ${ctx.business_name}`,
		facts: {
			switch_on: settings.follow_ups,
			channel_configured: settings.channels.has(channel),
			address: outbox.toAddress,
			allow_list: settings.allow_list,
			simulated: await isMadeUp(deps, outbox.contactId),
			wanted,
			opted_out: willing
				? await optOutOf(ctx, person, channel, outbox.toAddress)
				: "uncertain",
			// The engine's own yes is the consent: it names the record that covers this send.
			consent: willing,
			quiet: person === undefined ? null : quietFor(ctx, person),
			...(await countsOf(
				deps,
				ctx.now,
				candidate.source,
				candidate.key,
				outbox.toAddress,
			)),
			daily_cap: settings.daily_cap,
			daily_cap_per_recipient: settings.daily_cap_per_recipient,
			exempt: { opt_out: false, consent: false, quiet: false, caps: false },
		},
		...(flags.length === 0 ? {} : { flags }),
	};
}
