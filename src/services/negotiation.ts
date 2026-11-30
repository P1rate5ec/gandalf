import { and, count, eq } from "drizzle-orm";
import {
	negotiationEvents,
	negotiationPolicies,
	productRequests,
	toolInvocations,
} from "../db/schema.js";
import {
	type Decision,
	type EvaluateOfferInput,
	evaluateCallerOffer,
	formatMoneyForSpeech,
	isOfferBelowFloor,
	MAX_AMOUNT_MINOR_UNITS,
	type NegotiationPolicy,
	parseNegotiationPolicy,
} from "../domain/pricing/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import {
	findActiveProduct,
	listActiveCatalogForPolicyCheck,
	type ProductRow,
} from "./catalog.js";
import { inTransaction, type ServiceDeps } from "./deps.js";
import { upsertTaskForCall } from "./intake.js";
import { policyCheckCache } from "./policy_check_cache.js";

export interface OfferInput {
	call_id: string;
	sku: string;
	quantity: number;
	offered_unit_price_cents: number;
	claimed_conditions: string[];
	bundle_skus: string[];
}

export type OfferError =
	| { code: "unknown_product" }
	/** D-026: the offered unit price is above MAX_AMOUNT_MINOR_UNITS; nothing was evaluated. */
	| { code: "amount_over_limit" };

export interface OfferOutcome {
	/** Built only from the domain Decision, which carries no floor, minimum or maximum discount. */
	decision: Decision;
	product: { sku: string; name: string };
	product_request_id?: string;
}

/**
 * The single ACTIVE, owner-approved policy, parsed. Missing, unapproved,
 * unparseable or version-mismatched means NO policy (fail closed). So does a policy
 * with a concession combination whose target falls below the floor for any product in
 * the active catalog (O-3), checked on every evaluation because the catalog can change
 * after activation. A floor above one product's list price stays a per-product
 * "disabled" decision.
 */
export async function loadActivePolicy(
	deps: ServiceDeps,
	/** The call it is read for; null for the owner's resale desk. */
	call_id: string | null,
): Promise<NegotiationPolicy | null> {
	const rows = await deps.db
		.select()
		.from(negotiationPolicies)
		.where(eq(negotiationPolicies.status, "active"));
	const row = rows[0];
	if (row === undefined) return null;
	let problem: Record<string, unknown> | undefined;
	let policy: NegotiationPolicy | null = null;
	if (rows.length > 1) problem = { problem: "more_than_one_active" };
	else if (row.approvedAt === null || row.approvedBy === null)
		problem = { problem: "not_approved" };
	else {
		const parsed = parseNegotiationPolicy(row.rules);
		if (!parsed.ok) problem = { problem: "invalid_rules" };
		else if (parsed.value.version !== row.version)
			problem = { problem: "version_mismatch" };
		else {
			const failing = policyCheckCache
				.issues(parsed.value, await listActiveCatalogForPolicyCheck(deps))
				.filter((issue) => issue.code === "target_below_floor");
			// Codes and a count only: no sku and no price reaches the audit.
			if (failing.length > 0)
				problem = {
					problem: "catalog_check_failed",
					issue_codes: [...new Set(failing.map((i) => i.code))].sort(),
					issue_count: failing.length,
				};
			else policy = parsed.value;
		}
	}
	if (problem !== undefined) {
		await recordAudit(deps.db, {
			actor_type: "system",
			action: "negotiation_policy_invalid",
			entity_type: "negotiation_policy",
			entity_id: row.id,
			...(call_id === null ? {} : { call_id }),
			data: { version: row.version, ...problem },
			at: deps.clock.now(),
		});
		return null;
	}
	return policy;
}

async function priorEventCount(
	deps: ServiceDeps,
	call_id: string,
	product_id: string,
	onlyCounters: boolean,
): Promise<number> {
	const conditions = [
		eq(negotiationEvents.callId, call_id),
		eq(negotiationEvents.productId, product_id),
	];
	if (onlyCounters) conditions.push(eq(negotiationEvents.decision, "counter"));
	const [row] = await deps.db
		.select({ n: count() })
		.from(negotiationEvents)
		.where(and(...conditions));
	return row?.n ?? 0;
}

/** Condition ids and bundle skus that the active policy defines (any rule). */
function knownPolicyIds(policy: NegotiationPolicy | null): {
	conditions: Set<string>;
	skus: Set<string>;
} {
	const conditions = new Set<string>();
	const skus = new Set<string>();
	if (policy === null) return { conditions, skus };
	const rules = [
		...(policy.default_rule ? [policy.default_rule] : []),
		...Object.values(policy.category_rules),
		...Object.values(policy.product_rules),
	];
	for (const rule of rules) {
		for (const item of rule.conditions) conditions.add(item.id);
		for (const item of rule.bundle)
			for (const sku of item.with_skus) skus.add(sku);
	}
	return { conditions, skus };
}

/**
 * T-15 / R-21: negotiation_events is append-only and can never be erased, so it holds
 * only structured values: ids the policy defines, cents, bps and enums. Caller- or
 * model-supplied text that the policy does not define is counted, never stored.
 */
export function structuredResult(
	decision: Decision,
	input: Pick<OfferInput, "claimed_conditions" | "bundle_skus">,
	policy: NegotiationPolicy | null,
): Record<string, unknown> {
	const known = knownPolicyIds(policy);
	const claimed = [...new Set(input.claimed_conditions)];
	const bundle = [...new Set(input.bundle_skus)];
	return {
		reasons: decision.reasons,
		concessions: decision.concessions,
		unit_price_cents: decision.unit_price_cents ?? null,
		total_cents: decision.total_cents ?? null,
		claimed_conditions: claimed.filter((id) => known.conditions.has(id)),
		unknown_conditions: claimed.filter((id) => !known.conditions.has(id))
			.length,
		bundle_skus: bundle.filter((sku) => known.skus.has(sku)),
		unknown_bundle_skus: bundle.filter((sku) => !known.skus.has(sku)).length,
	};
}

/**
 * A caller-claimed condition as the owner's task may show it: an identifier-like token
 * (letters, digits, underscores; at most 50), lower-cased. Anything else is counted only.
 */
function conditionLabel(raw: string): string | null {
	const label = raw
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, "_");
	return /^[a-z0-9_]{1,50}$/.test(label) ? label : null;
}

/**
 * D-145: what the owner needs to decide, from server data: product, quantity, the asked
 * unit price (spoken form and integer minor units with the currency), the list price and
 * the conditions the caller claimed (identifier-like tokens only; others are counted).
 */
function offerDetails(input: OfferInput, product: ProductRow): string {
	const currency = product.currency;
	const money = (cents: number) =>
		currency === null
			? `${cents} minor units`
			: `${formatMoneyForSpeech(cents, currency)} (${cents} ${currency.toUpperCase()} minor units)`;
	const labels: string[] = [];
	let unlisted = 0;
	for (const raw of new Set(input.claimed_conditions)) {
		const label = conditionLabel(raw);
		if (label === null) unlisted++;
		else if (!labels.includes(label)) labels.push(label);
	}
	const conditions =
		labels.length === 0 && unlisted === 0
			? "none"
			: [...labels, ...(unlisted > 0 ? [`${unlisted} other`] : [])].join(", ");
	const list =
		product.listPriceCents === null
			? "no list price"
			: `list ${money(product.listPriceCents)}`;
	return `${product.name} (${product.sku}): the caller asked for ${input.quantity} at ${money(input.offered_unit_price_cents)} per unit; ${list}. Conditions the caller claimed: ${conditions}.`;
}

/** Owner-only task text, from server data. Never returned to the model or the caller. */
function offerReviewBody(
	decision: Decision,
	belowFloor: boolean | null,
	details: string,
): string {
	const floorLine =
		belowFloor === null
			? ""
			: belowFloor
				? " The last offer was below your minimum price."
				: " The last offer was at or above your minimum price.";
	if (decision.kind === "accept")
		return `A proposed agreement within policy awaits your approval. ${details}${floorLine}`;
	if (decision.kind === "stopped")
		return `The caller made more offers than this call allows; negotiation was stopped (${decision.reasons.join(", ")}). ${details}${floorLine}`;
	if (decision.kind === "disabled")
		return `Price negotiation is off (${decision.reasons.join(", ")}); the caller's offer needs your decision. ${details}`;
	return `The offer needs your decision (${decision.reasons.join(", ")}). ${details}${floorLine}`;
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

/**
 * D-026: an offer above the money limit cannot be stored as a negotiation event, so it
 * is not evaluated; it is kept for the owner instead: an offer_review task for the call
 * titled "Offer over the limit: <sku>" (owner-only text naming the offer; one per call
 * and product, separate from the "Offer review" task of any pending agreement, which it
 * never overwrites) and an audit record per offer. No negotiation or product
 * request row is written.
 */
async function recordOverLimitOffer(
	deps: ServiceDeps,
	input: OfferInput,
	product: ProductRow,
): Promise<void> {
	const now = deps.clock.now();
	const offered =
		product.currency === null
			? `${input.offered_unit_price_cents} minor units`
			: formatMoneyForSpeech(input.offered_unit_price_cents, product.currency);
	await inTransaction(deps, async (tx, txDeps) => {
		await upsertTaskForCall(txDeps, input.call_id, {
			kind: "offer_review",
			// Its own task: a pending agreement's "Offer review" task is never overwritten.
			title: `Offer over the limit: ${product.sku}`,
			body: `The caller offered ${offered} per unit for ${input.quantity}, which is more than the system can record. Please follow up with the caller.`,
			match: "kind_and_title",
			match_active_only: true,
		});
		await recordAudit(tx, {
			actor_type: "receptionist",
			action: "negotiation_offer_over_limit",
			entity_type: "product",
			entity_id: product.id,
			call_id: input.call_id,
			data: {
				sku: product.sku,
				quantity: input.quantity,
				offered_unit_price_cents: input.offered_unit_price_cents,
				limit_cents: MAX_AMOUNT_MINOR_UNITS,
			},
			at: now,
		});
	});
}

/**
 * R-10: decided only by src/domain/pricing; every decision is logged with the policy
 * version. Evaluations per (call, product) are capped at max_counter_rounds + 2 (the
 * domain returns "stopped" beyond it). The floor reaches only the owner's offer_review
 * task body, never the OfferOutcome. An offered unit price above the money limit is
 * refused as amount_over_limit before any negotiation write (D-026), and is still left
 * for the owner (recordOverLimitOffer). The event keeps the caller's real offer; the
 * decision, the pending approval and its terms carry the domain's (list-capped) figures.
 * D-145: the decision is evaluateCallerOffer's, so under owner_required (or with no active
 * policy) a below-target offer is an owner decision with no counter price, and every
 * accept, escalation, disabled negotiation and capped call leaves one pending offer_review
 * task per (call, product) naming product, quantity, asked price and claimed conditions.
 */
export async function evaluateOffer(
	deps: ServiceDeps,
	input: OfferInput,
): Promise<Result<OfferOutcome, OfferError>> {
	const product = await findActiveProduct(deps, input.sku);
	if (product === undefined) return err({ code: "unknown_product" });
	if (input.offered_unit_price_cents > MAX_AMOUNT_MINOR_UNITS) {
		await recordOverLimitOffer(deps, input, product);
		return err({ code: "amount_over_limit" });
	}
	const policy = await loadActivePolicy(deps, input.call_id);
	const domainInput: EvaluateOfferInput = {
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
		prior_rounds: await priorEventCount(deps, input.call_id, product.id, true),
		prior_evaluations: await priorEventCount(
			deps,
			input.call_id,
			product.id,
			false,
		),
		caller_asked_for_human: await callerAskedForHuman(deps, input.call_id),
	};
	// D-145: under owner_required (or with no active policy) no counter price is made.
	const decision = evaluateCallerOffer(domainInput);
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		await tx.insert(negotiationEvents).values({
			callId: input.call_id,
			productId: product.id,
			policyVersion: decision.policy_version,
			quantity: input.quantity,
			offeredUnitPriceCents: input.offered_unit_price_cents,
			decision: decision.kind,
			result: structuredResult(decision, input, policy),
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
		const capped =
			decision.kind === "stopped" &&
			decision.reasons.includes("evaluation_cap_reached");
		if (
			decision.kind === "accept" ||
			decision.kind === "escalate" ||
			decision.kind === "disabled" ||
			capped
		) {
			// D-145: ONE pending owner item per (call, product): later evaluations update
			// it, never add another.
			await upsertTaskForCall(txDeps, input.call_id, {
				kind: "offer_review",
				title: `Offer review: ${product.sku}`,
				body: offerReviewBody(
					decision,
					isOfferBelowFloor(domainInput),
					offerDetails(input, product),
				),
				match: "kind_and_title",
				match_active_only: true,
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
