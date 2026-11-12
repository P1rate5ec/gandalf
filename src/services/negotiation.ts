import { and, count, eq } from "drizzle-orm";
import {
	negotiationEvents,
	negotiationPolicies,
	productRequests,
	toolInvocations,
} from "../db/schema.js";
import {
	type Decision,
	evaluateOffer as decideOffer,
	type NegotiationPolicy,
	parseNegotiationPolicy,
} from "../domain/pricing/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { findActiveProduct } from "./catalog.js";
import { inTransaction, type ServiceDeps } from "./deps.js";
import { upsertTaskForCall } from "./intake.js";

export interface OfferInput {
	call_id: string;
	sku: string;
	quantity: number;
	offered_unit_price_cents: number;
	claimed_conditions: string[];
	bundle_skus: string[];
}

export interface OfferOutcome {
	/** Built only from the domain Decision, which carries no floor, minimum or maximum discount. */
	decision: Decision;
	product: { sku: string; name: string };
	product_request_id?: string;
}

/**
 * The single ACTIVE, owner-approved policy, parsed. Missing, unapproved,
 * unparseable or version-mismatched means NO policy (fail closed).
 */
async function loadActivePolicy(
	deps: ServiceDeps,
	call_id: string,
): Promise<NegotiationPolicy | null> {
	const rows = await deps.db
		.select()
		.from(negotiationPolicies)
		.where(eq(negotiationPolicies.status, "active"));
	const row = rows[0];
	if (row === undefined) return null;
	let problem: string | undefined;
	let policy: NegotiationPolicy | null = null;
	if (rows.length > 1) problem = "more_than_one_active";
	else if (row.approvedAt === null || row.approvedBy === null)
		problem = "not_approved";
	else {
		const parsed = parseNegotiationPolicy(row.rules);
		if (!parsed.ok) problem = "invalid_rules";
		else if (parsed.value.version !== row.version) problem = "version_mismatch";
		else policy = parsed.value;
	}
	if (problem !== undefined) {
		await recordAudit(deps.db, {
			actor_type: "system",
			action: "negotiation_policy_invalid",
			entity_type: "negotiation_policy",
			entity_id: row.id,
			call_id,
			data: { version: row.version, problem },
			at: deps.clock.now(),
		});
		return null;
	}
	return policy;
}

async function priorCounterRounds(
	deps: ServiceDeps,
	call_id: string,
	product_id: string,
): Promise<number> {
	const [row] = await deps.db
		.select({ n: count() })
		.from(negotiationEvents)
		.where(
			and(
				eq(negotiationEvents.callId, call_id),
				eq(negotiationEvents.productId, product_id),
				eq(negotiationEvents.decision, "counter"),
			),
		);
	return row?.n ?? 0;
}

async function callerAskedForHuman(
	deps: ServiceDeps,
	call_id: string,
): Promise<boolean> {
	const rows = await deps.db
		.select({ id: toolInvocations.id })
		.from(toolInvocations)
		.where(
			and(
				eq(toolInvocations.callId, call_id),
				eq(toolInvocations.toolName, "transfer_to_human"),
			),
		)
		.limit(1);
	return rows.length > 0;
}

/** R-10: decided only by src/domain/pricing; every decision is logged with the policy version. */
export async function evaluateOffer(
	deps: ServiceDeps,
	input: OfferInput,
): Promise<Result<OfferOutcome, { code: "unknown_product" }>> {
	const product = await findActiveProduct(deps, input.sku);
	if (product === undefined) return err({ code: "unknown_product" });
	const policy = await loadActivePolicy(deps, input.call_id);
	const decision = decideOffer({
		policy,
		product: {
			sku: product.sku,
			category: product.category ?? "",
			list_price_cents: product.listPriceCents,
			currency: product.currency,
		},
		quantity: input.quantity,
		offered_unit_price_cents: input.offered_unit_price_cents,
		claimed_conditions: input.claimed_conditions,
		bundle_skus: input.bundle_skus,
		prior_rounds: await priorCounterRounds(deps, input.call_id, product.id),
		caller_asked_for_human: await callerAskedForHuman(deps, input.call_id),
	});
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		await tx.insert(negotiationEvents).values({
			callId: input.call_id,
			productId: product.id,
			policyVersion: decision.policy_version,
			quantity: input.quantity,
			offeredUnitPriceCents: input.offered_unit_price_cents,
			decision: decision.kind,
			result: {
				reasons: decision.reasons,
				concessions: decision.concessions,
				unit_price_cents: decision.unit_price_cents ?? null,
				total_cents: decision.total_cents ?? null,
				claimed_conditions: input.claimed_conditions,
				bundle_skus: input.bundle_skus,
			},
			createdAt: now,
		});
		const outcome: OfferOutcome = {
			decision,
			product: { sku: product.sku, name: product.name },
		};
		if (decision.kind === "accept") {
			const id = txDeps.ids.uuid();
			// Always pending in this phase: the receptionist never concludes a binding sale.
			await tx.insert(productRequests).values({
				id,
				callId: input.call_id,
				productId: product.id,
				quantity: input.quantity,
				kind: "proposed_agreement",
				status: "pending_owner_approval",
				unitPriceCents: decision.unit_price_cents ?? null,
				currency: decision.currency,
				terms: {
					total_cents: decision.total_cents ?? null,
					required_terms: decision.required_terms,
					concessions: decision.concessions,
				},
				policyVersion: decision.policy_version,
				createdAt: now,
				updatedAt: now,
			});
			outcome.product_request_id = id;
		}
		if (decision.kind === "accept" || decision.kind === "escalate") {
			await upsertTaskForCall(txDeps, input.call_id, {
				kind: "offer_review",
				title: `Offer review: ${product.sku}`,
				body:
					decision.kind === "accept"
						? "A proposed agreement within policy awaits your approval."
						: `The offer needs your decision (${decision.reasons.join(", ")}).`,
				match: "kind_and_title",
			});
		}
		await recordAudit(tx, {
			actor_type: "receptionist",
			action: "negotiation_evaluated",
			entity_type: "product",
			entity_id: product.id,
			call_id: input.call_id,
			data: {
				sku: product.sku,
				decision: decision.kind,
				policy_version: decision.policy_version,
			},
			at: now,
		});
		return ok(outcome);
	});
}
