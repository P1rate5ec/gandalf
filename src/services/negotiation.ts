import { and, count, desc, eq } from "drizzle-orm";
import {
	auditEvents,
	negotiationEvents,
	negotiationPolicies,
	productRequests,
	toolInvocations,
} from "../db/schema.js";
import { stablePayloadHash } from "../domain/confirmation/index.js";
import {
	type Decision,
	evaluateOffer as decideOffer,
	type EvaluateOfferInput,
	formatMoneyForSpeech,
	isOfferBelowFloor,
	MAX_AMOUNT_MINOR_UNITS,
	type NegotiationPolicy,
	parseNegotiationPolicy,
} from "../domain/pricing/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { latestCallerSeq } from "./calls.js";
import {
	findActiveProduct,
	listActiveCatalogForPolicyCheck,
	type ProductRow,
} from "./catalog.js";
import { inTransaction, lockCall, type ServiceDeps } from "./deps.js";
import { upsertTaskForCall } from "./intake.js";
import { policyCheckCache } from "./policy_check_cache.js";

export interface OfferInput {
	call_id: string;
	sku: string;
	quantity: number;
	offered_unit_price_cents: number;
	claimed_conditions: string[];
	bundle_skus: string[];
	/**
	 * P6b-1 (the receptionist's tool): the same offer evaluated again with no caller turn since
	 * the earlier identical evaluation is that evaluation repeated (a regenerated model turn), not
	 * a new round. Left out, or before the caller has said anything, every evaluation is a round.
	 */
	once_per_caller_turn?: true;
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
	return {
		reasons: decision.reasons,
		concessions: decision.concessions,
		unit_price_cents: decision.unit_price_cents ?? null,
		total_cents: decision.total_cents ?? null,
		...structuredTerms(input, policy),
	};
}

/** The offer's conditions and bundle as an event stores them (ids the policy defines, counts). */
function structuredTerms(
	input: Pick<OfferInput, "claimed_conditions" | "bundle_skus">,
	policy: NegotiationPolicy | null,
): {
	claimed_conditions: string[];
	unknown_conditions: number;
	bundle_skus: string[];
	unknown_bundle_skus: number;
} {
	const known = knownPolicyIds(policy);
	const claimed = [...new Set(input.claimed_conditions)];
	const bundle = [...new Set(input.bundle_skus)];
	return {
		claimed_conditions: claimed.filter((id) => known.conditions.has(id)),
		unknown_conditions: claimed.filter((id) => !known.conditions.has(id))
			.length,
		bundle_skus: bundle.filter((sku) => known.skus.has(sku)),
		unknown_bundle_skus: bundle.filter((sku) => !known.skus.has(sku)).length,
	};
}

const sameList = (a: unknown, b: readonly string[]): boolean =>
	Array.isArray(a) &&
	a.length === b.length &&
	[...a].sort().join("\u0000") === [...b].sort().join("\u0000");

/** P6b-1: the stored evaluation an offer may repeat, as its event and audit row hold it. */
interface StoredEvaluation {
	decision: string;
	policy_version: number | null;
	result: Record<string, unknown>;
	/** The agreement this evaluation stored (an accept), as its audit row names it. */
	product_request_id: string | undefined;
}

/**
 * P6b-1: the call's latest evaluation of this product when it is this same offer (quantity, unit
 * price, conditions and bundle as stored) and the caller has said nothing since (the
 * `caller_seq` its audit row recorded is still the call's latest). Undefined otherwise.
 */
async function repeatedEvaluation(
	deps: ServiceDeps,
	input: OfferInput,
	product_id: string,
	caller_seq: number,
	policy: NegotiationPolicy | null,
): Promise<StoredEvaluation | undefined> {
	const [audit] = await deps.db
		.select({ data: auditEvents.data })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.callId, input.call_id),
				eq(auditEvents.action, "negotiation_evaluated"),
				eq(auditEvents.entityId, product_id),
			),
		)
		.orderBy(desc(auditEvents.id))
		.limit(1);
	const recorded = audit?.data as
		| { caller_seq?: unknown; product_request_id?: unknown }
		| null
		| undefined;
	if (recorded?.caller_seq !== caller_seq) return undefined;
	const [event] = await deps.db
		.select()
		.from(negotiationEvents)
		.where(
			and(
				eq(negotiationEvents.callId, input.call_id),
				eq(negotiationEvents.productId, product_id),
			),
		)
		.orderBy(desc(negotiationEvents.id))
		.limit(1);
	if (event === undefined) return undefined;
	const stored = event.result as Record<string, unknown>;
	const terms = structuredTerms(input, policy);
	const same =
		event.quantity === input.quantity &&
		event.offeredUnitPriceCents === input.offered_unit_price_cents &&
		sameList(stored.claimed_conditions, terms.claimed_conditions) &&
		sameList(stored.bundle_skus, terms.bundle_skus) &&
		stored.unknown_conditions === terms.unknown_conditions &&
		stored.unknown_bundle_skus === terms.unknown_bundle_skus;
	if (!same) return undefined;
	const agreement = recorded.product_request_id;
	return {
		decision: event.decision,
		policy_version: event.policyVersion,
		result: stored,
		product_request_id: typeof agreement === "string" ? agreement : undefined,
	};
}

/**
 * P6b-1 fix round 1 (R-10, invariant 4): a repeat answers with the earlier evaluation only when
 * deciding again gives exactly what that evaluation stored: the kind, the policy version, the
 * unit price, the total and the concessions. Anything else (the policy, the list price or a
 * concession changed in between) is a fresh evaluation, stored and counted like any other.
 */
function sameAsStored(again: Decision, stored: StoredEvaluation): boolean {
	return (
		again.kind === stored.decision &&
		again.policy_version === stored.policy_version &&
		(again.unit_price_cents ?? null) === stored.result.unit_price_cents &&
		(again.total_cents ?? null) === stored.result.total_cents &&
		stablePayloadHash(again.concessions) ===
			stablePayloadHash(stored.result.concessions ?? null)
	);
}

/**
 * The agreement the repeated accept stored (named by its evaluation's audit row, so the latest by
 * event order, never by createdAt), when it still holds the decision's price, total, version and
 * concessions. Undefined otherwise: the repeat is then evaluated afresh and stores its own.
 */
async function storedAgreement(
	deps: ServiceDeps,
	input: OfferInput,
	product_id: string,
	stored: StoredEvaluation,
	decision: Decision,
): Promise<string | undefined> {
	const id = stored.product_request_id;
	if (id === undefined) return undefined;
	const [row] = await deps.db
		.select()
		.from(productRequests)
		.where(
			and(
				eq(productRequests.id, id),
				eq(productRequests.callId, input.call_id),
				eq(productRequests.productId, product_id),
				eq(productRequests.kind, "proposed_agreement"),
			),
		)
		.limit(1);
	if (row === undefined) return undefined;
	const terms = (row.terms ?? {}) as Record<string, unknown>;
	const holds =
		row.quantity === input.quantity &&
		row.policyVersion === decision.policy_version &&
		row.unitPriceCents === (decision.unit_price_cents ?? null) &&
		terms.total_cents === (decision.total_cents ?? null) &&
		stablePayloadHash(terms.concessions ?? null) ===
			stablePayloadHash(decision.concessions) &&
		stablePayloadHash(terms.required_terms ?? null) ===
			stablePayloadHash(decision.required_terms);
	return holds ? id : undefined;
}

/** Owner-only task text, from server data. Never returned to the model or the caller. */
function offerReviewBody(
	decision: Decision,
	belowFloor: boolean | null,
): string {
	const floorLine =
		belowFloor === null
			? ""
			: belowFloor
				? " The last offer was below your minimum price."
				: " The last offer was at or above your minimum price.";
	if (decision.kind === "accept")
		return `A proposed agreement within policy awaits your approval.${floorLine}`;
	if (decision.kind === "stopped")
		return `The caller made more offers than this call allows; negotiation was stopped (${decision.reasons.join(", ")}).${floorLine}`;
	return `The offer needs your decision (${decision.reasons.join(", ")}).${floorLine}`;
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
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		// P6b-1: the call's lock, so two repeats of one offer cannot both count as a round.
		let caller_seq: number | undefined;
		if (input.once_per_caller_turn === true) {
			await lockCall(tx, input.call_id);
			caller_seq = await latestCallerSeq(txDeps, input.call_id);
		}
		const asked = await callerAskedForHuman(txDeps, input.call_id);
		const counters = await priorEventCount(
			txDeps,
			input.call_id,
			product.id,
			true,
		);
		const evaluations = await priorEventCount(
			txDeps,
			input.call_id,
			product.id,
			false,
		);
		const domainFor = (
			prior_rounds: number,
			prior_evaluations: number,
		): EvaluateOfferInput => ({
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
			prior_rounds,
			prior_evaluations,
			caller_asked_for_human: asked,
		});
		// With no caller turn on record (0) there is no turn to key a repeat on: every evaluation
		// counts as a round, the direction that never concedes more (fail closed).
		const repeat =
			caller_seq === undefined || caller_seq === 0
				? undefined
				: await repeatedEvaluation(
						txDeps,
						input,
						product.id,
						caller_seq,
						policy,
					);
		if (repeat !== undefined) {
			// The earlier evaluation decided again from the counts before it: when that gives what
			// it stored, it is the same answer with no writes; otherwise a fresh evaluation below.
			const again = decideOffer(
				domainFor(
					counters - (repeat.decision === "counter" ? 1 : 0),
					evaluations - 1,
				),
			);
			if (sameAsStored(again, repeat)) {
				const outcome: OfferOutcome = {
					decision: again,
					product: { sku: product.sku, name: product.name },
				};
				if (again.kind !== "accept") return ok(outcome);
				const agreement = await storedAgreement(
					txDeps,
					input,
					product.id,
					repeat,
					again,
				);
				if (agreement !== undefined) {
					outcome.product_request_id = agreement;
					return ok(outcome);
				}
			}
		}
		const domainInput = domainFor(counters, evaluations);
		const decision = decideOffer(domainInput);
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
		if (decision.kind === "accept" || decision.kind === "escalate" || capped) {
			// One task per (call, product): later evaluations update it, never add another.
			await upsertTaskForCall(txDeps, input.call_id, {
				kind: "offer_review",
				title: `Offer review: ${product.sku}`,
				body: offerReviewBody(decision, isOfferBelowFloor(domainInput)),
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
				...(caller_seq === undefined ? {} : { caller_seq }),
				...(outcome.product_request_id === undefined
					? {}
					: { product_request_id: outcome.product_request_id }),
			},
			at: now,
		});
		return ok(outcome);
	});
}
