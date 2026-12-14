import { planClaim } from "../../domain/automations/engine/claim.js";
import type {
	ClaimFacts,
	ClaimPlan,
	ClaimQueueRow,
} from "../../domain/automations/engine/claim_contract.js";
import { normaliseAddress } from "../../domain/automations/engine/claim_normalise.js";
import { hashClaimPayload } from "../../domain/automations/engine/claim_payload_hash.js";
import {
	factsNamed,
	renderTemplate,
} from "../../domain/automations/run/templates.js";
import {
	type ApprovedTemplate,
	channelsOf,
	engineSettings,
	type FollowUpContext,
	type SendChannel,
	templateFor,
} from "./context.js";
import { type Draft, draftKey, sha256Hex } from "./drafts.js";
import {
	addressesOf,
	readApproval,
	readConsents,
	readEvents,
	readHistory,
} from "./facts.js";

/*
 * A draft, its template and its recipient's facts as the claim planner reads them. The
 * planner (and decide() in it) is the only thing that says whether a message may go; this
 * file only lays out what is known. A template that is missing, a fact that is missing and
 * an address that is missing each reach it as missing.
 */

/** Failed attempts before a row is a dead letter. */
export const MAX_ATTEMPTS = 3;

export interface Addressed {
	readonly channel: SendChannel;
	readonly address: string;
	readonly template: ApprovedTemplate | undefined;
}

/** A text when there is a number, else an email; a channel with a template goes first. */
export function addressFor(
	ctx: FollowUpContext,
	d: Draft,
	only?: SendChannel,
): Addressed | undefined {
	const reachable: Addressed[] = [];
	for (const channel of channelsOf(d.trigger)) {
		if (only !== undefined && channel !== only) continue;
		const raw = channel === "sms" ? d.recipient.phone : d.recipient.email;
		if (raw === null) continue;
		const normal = normaliseAddress(channel, raw);
		reachable.push({
			channel,
			address: normal.ok ? normal.address : raw,
			template: templateFor(ctx, d.trigger, channel),
		});
	}
	return reachable.find((a) => a.template !== undefined) ?? reachable[0];
}

function factsOf(ctx: FollowUpContext, d: Draft): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, value] of Object.entries({
		business_name: ctx.business_name ?? undefined,
		...d.facts,
	}))
		if (value !== undefined) out[name] = value;
	return out;
}

/** The rendered text; an owner alert goes with a fact missing (ruling A2), others do not. */
export function bodyOf(
	ctx: FollowUpContext,
	d: Draft,
	template: ApprovedTemplate,
): string | undefined {
	const facts = factsOf(ctx, d);
	if (d.trigger !== "owner_alert") return renderTemplate(template.body, facts);
	const filled = Object.fromEntries(
		factsNamed(template.body).map((n) => [n, facts[n] ?? "(not known)"]),
	);
	return renderTemplate(template.body, filled);
}

function messageOf(
	ctx: FollowUpContext,
	d: Draft,
	to: Addressed,
): Record<string, unknown> {
	const { template } = to;
	if (template === undefined)
		return {
			template_id: "none",
			template_version: "none",
			template_approved: false,
			required_facts: [],
			facts: {},
			body: "",
		};
	/* A campaign run covers the template it was approved with, and no later version. */
	const covered = d.run === null || d.run.templates[to.channel] === template.id;
	return {
		template_id: template.id,
		template_version: String(template.version),
		template_approved: covered,
		/* A missing business name has its own refusal (E-16). */
		required_facts: factsNamed(template.body).filter(
			(name) => name !== "business_name",
		),
		facts: factsOf(ctx, d),
		body: bodyOf(ctx, d, template) ?? "",
	};
}

const iso = (ms: number) => new Date(ms).toISOString();

export function candidateOf(
	ctx: FollowUpContext,
	d: Draft,
	to: Addressed,
): Record<string, unknown> {
	return {
		contact: {
			id: d.recipient.ref,
			address: to.address,
			channel: to.channel,
			timezone: d.recipient.timezone,
			erased_at: d.recipient.erased_at,
		},
		subject: {
			entity: d.entity,
			id: d.subject_id,
			contact_id: d.recipient.ref,
		},
		occurrence: d.occurrence,
		started_at: iso(d.started_at),
		due_at: iso(d.due_at),
		latest_at: d.latest_at === null ? null : iso(d.latest_at),
		message: messageOf(ctx, d, to),
		offer_policy:
			d.offer !== null
				? { version_id: d.offer.version_id, active: true }
				: d.approval !== null
					? { version_id: d.approval.version_id, active: true }
					: null,
		// D-165: the owner approves each send of this draft himself.
		owner_approval: d.approval === null ? null : "each_send",
		run_approval:
			d.run === null || !d.run.approved
				? null
				: { trigger_id: d.trigger, run_id: d.run.id, state: "approved" },
	};
}

/**
 * The hash of what would go now: the four parts the planner hashes for a send (C9), and nothing of
 * the hour. null: it has no words, no readable address or no hash.
 */
export function payloadShaNow(
	ctx: FollowUpContext,
	d: Draft,
	to: Addressed,
): string | null {
	const { template, channel } = to;
	if (template === undefined) return null;
	const address = normaliseAddress(channel, to.address);
	const message = messageOf(ctx, d, to);
	if (!address.ok || message.body === "") return null;
	const name = ctx.business_name;
	const hashed = hashClaimPayload(
		{
			message,
			to: { address: address.address, channel: address.channel },
			sender: name !== null && name.trim() !== "" ? name : null,
			template_version: String(template.version),
		},
		sha256Hex,
	);
	return hashed.ok ? hashed.payload_hash : null;
}

export function businessOf(ctx: FollowUpContext): Record<string, unknown> {
	const quiet = ctx.settings.quiet_hours;
	return {
		name: ctx.business_name,
		timezone: ctx.timezone,
		quiet_hours: quiet === undefined ? null : { ...quiet },
		owner_alert_addresses: [...(ctx.settings.owner_alert_addresses ?? [])],
	};
}

/**
 * Everything the planner is handed for this draft, read now. Only the engine's own outbox, which
 * is simulated, may go by the test drive's made-up consent; the delivery worker says false.
 */
export async function claimFactsFor(
	ctx: FollowUpContext,
	d: Draft,
	to: Addressed,
	simulated = true,
): Promise<ClaimFacts> {
	const key = draftKey(d);
	return {
		candidate: candidateOf(ctx, d, to),
		contact_addresses: addressesOf(d.recipient).map((address) => ({ address })),
		events: await readEvents(ctx, d.recipient, d.source_id),
		history: await readHistory(ctx, {
			trigger_id: d.trigger,
			subject_id: d.subject_id,
			idempotency_key: key,
			recipient: d.recipient,
		}),
		consents: await readConsents(
			ctx,
			d.recipient,
			simulated ? d.source_id : null,
		),
		approval: await readApproval(ctx, key),
		business: businessOf(ctx),
		settings: engineSettings(ctx.settings),
		switches: { ...ctx.switches },
	};
}

export function plan(
	ctx: FollowUpContext,
	row: ClaimQueueRow,
	facts: ClaimFacts | undefined,
): ClaimPlan {
	return planClaim(
		{
			now: ctx.now.toISOString(),
			row,
			facts,
			retry: { max_attempts: MAX_ATTEMPTS },
		},
		{ hash: sha256Hex },
	);
}

/** What the engine says of a draft that is in no queue yet (the enqueue and the dry run). */
export async function planDraft(
	ctx: FollowUpContext,
	d: Draft,
	to: Addressed,
): Promise<ClaimPlan> {
	const row: ClaimQueueRow = {
		id: "not-queued",
		trigger_id: d.trigger,
		idempotency_key: draftKey(d),
		contact_id: d.recipient.ref,
		address: to.address,
		due_at: iso(d.due_at),
		attempts: 0,
		claims: 1,
	};
	return plan(ctx, row, await claimFactsFor(ctx, d, to));
}
