import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
	contacts,
	followUpQueue,
	invoices,
	offerPolicies,
	sendApprovals,
} from "../../db/schema.js";
import { approvalExpiresAt } from "../../domain/approvals/states.js";
import {
	INVOICE_TRIGGER,
	offerKindOf,
} from "../../domain/automations/run/runnable.js";
import {
	CANNOT_APPROVE,
	CANNOT_APPROVE_WORDS,
	holdsCardNumber,
	mayBeCardAddress,
} from "../../domain/delivery/card_address.js";
import { checkFollowUpOffer } from "../../domain/pricing/follow_up_offer.js";
import { inTransaction, isUuid, type ServiceDeps, type Tx } from "../deps.js";
import { bodyOf } from "./assemble.js";
import { loadContext, templateFor } from "./context.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
	SEEN_CHANGED,
} from "./owner_common.js";
import type { QueueRow } from "./queue.js";
import { rebuild } from "./run.js";

/*
 * Offer policies and per-send approvals (E-06, E-27). A policy is a draft until the owner
 * activates it; a message that states one waits for his answer to that very payload. The
 * engine compares both again when the row is claimed, so a stale answer sends nothing.
 */

export async function createOfferPolicy(
	deps: ServiceDeps,
	input: { kind: unknown; amount_minor: unknown; currency: unknown },
): Promise<OwnerResult<{ policy_id: string; version: number }>> {
	const offer = checkFollowUpOffer(input);
	if (!offer.ok)
		return refuse("invalid_input", `The offer is refused: ${offer.problem}.`);
	const { kind, amount_minor, currency } = offer.value;
	return inTransaction(deps, async (tx, txDeps) => {
		const [last] = await tx
			.select({ version: offerPolicies.version })
			.from(offerPolicies)
			.where(eq(offerPolicies.kind, kind))
			.orderBy(desc(offerPolicies.version))
			.limit(1);
		const policy_id = txDeps.ids.uuid();
		const version = (last?.version ?? 0) + 1;
		await tx.insert(offerPolicies).values({
			id: policy_id,
			kind,
			version,
			amountMinor: amount_minor,
			currency,
			createdAt: deps.clock.now(),
		});
		await auditOwner(
			tx,
			deps,
			"offer_policy_drafted",
			"offer_policy",
			policy_id,
			{ kind, version },
		);
		return done({ policy_id, version });
	});
}

export async function activateOfferPolicy(
	deps: ServiceDeps,
	input: { policy_id: string },
): Promise<OwnerResult<{ policy_id: string }>> {
	if (!isUuid(input.policy_id))
		return refuse("not_found", "There is no such policy.");
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [policy] = await tx
			.select()
			.from(offerPolicies)
			.where(eq(offerPolicies.id, input.policy_id))
			.for("update");
		if (policy === undefined)
			return refuse("not_found", "There is no such policy.");
		if (policy.status !== "draft")
			return refuse("invalid_transition", "Only a draft can be activated.");
		await tx
			.update(offerPolicies)
			.set({ status: "retired" })
			.where(
				and(
					eq(offerPolicies.kind, policy.kind),
					eq(offerPolicies.status, "active"),
				),
			);
		await tx
			.update(offerPolicies)
			.set({ status: "active", approvedBy: OWNER, approvedAt: now })
			.where(eq(offerPolicies.id, policy.id));
		await auditOwner(
			tx,
			deps,
			"offer_policy_activated",
			"offer_policy",
			policy.id,
			{ kind: policy.kind, version: policy.version },
		);
		return done({ policy_id: policy.id });
	});
}

/** Behind a reminder stands the invoice the owner issued, while it is still owed. */
function issuedInvoice(tx: Tx, id: string): Promise<{ id: string }[]> {
	return tx
		.select({ id: invoices.id })
		.from(invoices)
		.where(
			and(
				eq(sql`${invoices.id}::text`, id),
				inArray(invoices.state, ["issued", "part_paid"]),
				isNull(invoices.disputedAt),
			),
		);
}

/** Read again inside the answer, after the row lock: the row still says what was shown. */
export type StillShown = (
	txDeps: ServiceDeps,
	row: typeof followUpQueue.$inferSelect,
) => Promise<boolean>;

/** Its words as they would go now, or the person's name, hold a card number (ruling (a)). */
async function holdsCard(
	tx: Tx,
	txDeps: ServiceDeps,
	row: QueueRow,
	now: Date,
): Promise<boolean> {
	const [person] =
		row.contactId === null
			? []
			: await tx
					.select({ name: contacts.fullName })
					.from(contacts)
					.where(eq(contacts.id, row.contactId));
	const ctx = await loadContext(txDeps, now);
	const built = await rebuild(ctx, row);
	const template = built?.to.template;
	const words =
		built === undefined || template === undefined
			? null
			: (bodyOf(ctx, built.draft, template) ?? null);
	if (words !== null) return holdsCardNumber(person?.name ?? null, words);
	// It cannot be rebuilt now (the record moved on after the look): the approved wording it was
	// made from is looked at instead; with none to look at, no yes is taken (fail closed).
	const approved = templateFor(ctx, row.triggerId, row.channel)?.body;
	return (
		approved === undefined || holdsCardNumber(person?.name ?? null, approved)
	);
}

async function answer(
	deps: ServiceDeps,
	input: { queue_id: string; payload_sha256?: string },
	state: "approved" | "declined",
	stillShown?: StillShown,
): Promise<OwnerResult<{ queue_id: string }>> {
	if (!isUuid(input.queue_id))
		return refuse("not_found", "There is no such message.");
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const [row] = await tx
			.select()
			.from(followUpQueue)
			.where(eq(followUpQueue.id, input.queue_id))
			.for("update");
		if (row === undefined)
			return refuse("not_found", "There is no such message.");
		const { payloadHash, payloadSha256 } = row;
		if (
			row.state !== "pending_approval" ||
			payloadHash === null ||
			payloadSha256 === null
		)
			return refuse("invalid_transition", "It is not waiting for an answer.");
		if (
			input.payload_sha256 !== undefined &&
			input.payload_sha256 !== payloadSha256
		)
			return refuse("not_allowed", SEEN_CHANGED.message);
		if (stillShown !== undefined && !(await stillShown(txDeps, row)))
			return refuse("not_allowed", SEEN_CHANGED.message);

		// No yes for an address that may be a card number, on any path (D-116); a no stays possible.
		if (state === "approved" && mayBeCardAddress(row.address))
			return refuse("not_allowed", CANNOT_APPROVE);
		if (state === "approved" && (await holdsCard(tx, txDeps, row, now)))
			return refuse("not_allowed", CANNOT_APPROVE_WORDS);
		const kind = offerKindOf(row.triggerId);
		const [policy] =
			row.triggerId === INVOICE_TRIGGER
				? await issuedInvoice(tx, row.subjectId)
				: kind === undefined
					? []
					: await tx
							.select({ id: offerPolicies.id })
							.from(offerPolicies)
							.where(
								and(
									eq(offerPolicies.kind, kind),
									eq(offerPolicies.status, "active"),
								),
							);
		if (policy === undefined && state === "approved")
			return refuse(
				"not_allowed",
				row.triggerId === INVOICE_TRIGGER
					? "The invoice is no longer owed."
					: "No offer policy is active.",
			);
		if (policy !== undefined)
			await tx.insert(sendApprovals).values({
				id: txDeps.ids.uuid(),
				queueId: row.id,
				state,
				idempotencyKey: row.idempotencyKey,
				payloadHash,
				payloadSha256,
				policyVersionId: policy.id,
				approvedBy: OWNER,
				createdAt: now,
				expiresAt: approvalExpiresAt("tier4_send", now),
			});
		await tx
			.update(followUpQueue)
			.set(
				state === "approved"
					? { state: "queued", dueAt: now, claims: 0, updatedAt: now }
					: {
							state: "skipped",
							closedReason: "declined_by_owner",
							updatedAt: now,
						},
			)
			.where(eq(followUpQueue.id, row.id));
		await auditOwner(tx, deps, `follow_up_send_${state}`, "follow_up", row.id, {
			trigger_id: row.triggerId,
			payload_sha256: payloadSha256,
		});
		return done({ queue_id: row.id });
	});
}

/** Approves one message, as it stands, for 24 hours. */
export const approveSend = (
	deps: ServiceDeps,
	input: { queue_id: string; payload_sha256?: string },
) => answer(deps, input, "approved");

/** stillShown: the words are compared again under the row lock (the no covers what was shown). */
export const declineSend = (
	deps: ServiceDeps,
	input: { queue_id: string },
	stillShown?: StillShown,
) => answer(deps, input, "declined", stillShown);
