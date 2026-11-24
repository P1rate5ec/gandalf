import { eq } from "drizzle-orm";
import { followUpQueue, messageOptOuts } from "../../db/schema.js";
import type {
	ClaimFacts,
	ClaimPlan,
} from "../../domain/automations/engine/claim_contract.js";
import {
	STOP_CONFIRMATION_MAX_AGE_MS,
	STOP_CONFIRMATION_OCCURRENCE,
	STOP_CONFIRMATION_TEMPLATE_FIELD,
	STOP_CONFIRMATION_TRIGGER_ID,
} from "../../domain/automations/engine/claim_contract.js";
import { keyOf } from "../../domain/automations/engine/idempotency.js";
import { renderTemplate } from "../../domain/automations/run/templates.js";
import { recordAudit } from "../audit.js";
import { businessOf, plan } from "./assemble.js";
import {
	type FollowUpContext,
	type SendChannel,
	templateFor,
} from "./context.js";
import { type Recipient, recipientsOf, strangerRecipient } from "./drafts.js";
import { addressesOf, readEvents, readHistory } from "./facts.js";
import { claimRowOf, type QueueRow } from "./queue.js";

/*
 * The one confirmation of one STOP (contract C11). It is queued only when the owner has
 * approved its wording (a template of trigger keyword_answer): with none approved, a STOP
 * is still recorded and obeyed, and nothing is said back.
 */

export async function queueStopConfirmation(
	ctx: FollowUpContext,
	stop: { id: string; at: Date; address: string; channel: SendChannel },
	recipient: Recipient,
): Promise<boolean> {
	if (
		templateFor(ctx, STOP_CONFIRMATION_TRIGGER_ID, stop.channel) === undefined
	)
		return false;
	const id = ctx.deps.ids.uuid();
	const rows = await ctx.deps.db
		.insert(followUpQueue)
		.values({
			id,
			triggerId: STOP_CONFIRMATION_TRIGGER_ID,
			idempotencyKey: keyOf({
				trigger_id: STOP_CONFIRMATION_TRIGGER_ID,
				contact_id: recipient.ref,
				subject_id: stop.id,
				occurrence: STOP_CONFIRMATION_OCCURRENCE,
			}),
			contactRef: recipient.ref,
			contactId: recipient.id,
			sourceId: stop.id,
			subjectId: stop.id,
			occurrence: STOP_CONFIRMATION_OCCURRENCE,
			channel: stop.channel,
			address: stop.address,
			dueAt: stop.at,
			createdAt: ctx.now,
			updatedAt: ctx.now,
		})
		.onConflictDoNothing({ target: followUpQueue.idempotencyKey })
		.returning({ id: followUpQueue.id });
	if (rows.length === 0) return false;
	await recordAudit(ctx.deps.db, {
		actor_type: "system",
		action: "follow_up_queued",
		entity_type: "follow_up",
		entity_id: id,
		data: { trigger_id: STOP_CONFIRMATION_TRIGGER_ID },
		at: ctx.now,
	});
	return true;
}

export async function planStopConfirmation(
	ctx: FollowUpContext,
	row: QueueRow,
): Promise<ClaimPlan> {
	const claim = claimRowOf(row);
	const [stop] = await ctx.deps.db
		.select()
		.from(messageOptOuts)
		.where(eq(messageOptOuts.id, row.sourceId));
	if (stop === undefined) return plan(ctx, claim, undefined);
	const recipient =
		(row.contactId === null
			? undefined
			: (await recipientsOf(ctx, [row.contactId])).get(row.contactId)) ??
		({
			...strangerRecipient("inbound", stop.id, stop.address),
			ref: row.contactRef,
		} satisfies Recipient);
	const template = templateFor(ctx, STOP_CONFIRMATION_TRIGGER_ID, row.channel);
	const facts =
		ctx.business_name === null ? {} : { business_name: ctx.business_name };
	const at = stop.at.toISOString();
	const addresses = [...new Set([...addressesOf(recipient), stop.address])];
	const claimFacts: ClaimFacts = {
		candidate: {
			contact: {
				id: recipient.ref,
				address: stop.address,
				channel: row.channel,
				timezone: recipient.timezone,
				erased_at: recipient.erased_at,
			},
			subject: {
				entity: "inbound message",
				id: stop.id,
				contact_id: recipient.ref,
			},
			occurrence: STOP_CONFIRMATION_OCCURRENCE,
			started_at: at,
			due_at: at,
			latest_at: new Date(
				stop.at.getTime() + STOP_CONFIRMATION_MAX_AGE_MS,
			).toISOString(),
			message: {
				template_id: template?.id ?? "none",
				template_version: String(template?.version ?? "none"),
				template_approved: template !== undefined,
				required_facts: [],
				facts,
				body:
					template === undefined
						? ""
						: (renderTemplate(template.body, facts) ?? ""),
			},
			offer_policy: null,
			run_approval: null,
		},
		contact_addresses: addresses.map((address) => ({ address })),
		events: await readEvents(
			ctx,
			{ ...recipient, phone: recipient.phone ?? stop.address },
			stop.id,
		),
		history: await readHistory(ctx, {
			trigger_id: row.triggerId,
			subject_id: row.subjectId,
			idempotency_key: row.idempotencyKey,
			recipient,
		}),
		consents: [],
		approval: null,
		business: {
			...businessOf(ctx),
			...(template === undefined
				? {}
				: { [STOP_CONFIRMATION_TEMPLATE_FIELD]: template.id }),
		},
		settings: {},
		switches: { ...ctx.switches },
	};
	return plan(ctx, claim, claimFacts);
}
