import { describe, expect, test } from "vitest";
import {
	askForRound,
	type Decision,
	debugEffectiveFloor,
	EVALUATION_CAP_EXTRA,
	type EvaluateOfferInput,
	evaluateOffer,
	isOfferBelowFloor,
	type NegotiationPolicy,
	parseNegotiationPolicy,
	validatePolicyAgainstCatalog,
} from "../../../src/domain/pricing/index.js";

/** R-10 changed (H-3, F-04): the floor is never an input to anything observable. */

function policyOf(
	rule: Record<string, unknown>,
	extra: Record<string, unknown> = {},
): NegotiationPolicy {
	const r = parseNegotiationPolicy({
		version: 3,
		currency: "CAD",
		default_rule: rule,
		required_terms: { validity_days: 7, deposit_bps: 2000 },
		approval: "owner_required",
		max_counter_rounds: 3,
		...extra,
	});
	if (!r.ok) throw new Error(r.error.issues.join("; "));
	return r.value;
}

function offerInput(
	policy: NegotiationPolicy,
	offered: number,
	overrides: Partial<EvaluateOfferInput> = {},
): EvaluateOfferInput {
	return {
		policy,
		product: {
			sku: "DOOR-1",
			category: "doors",
			list_price_cents: 45_000,
			currency: "CAD",
		},
		quantity: 1,
		offered_unit_price_cents: offered,
		claimed_conditions: [],
		bundle_skus: [],
		prior_rounds: 0,
		prior_evaluations: 0,
		caller_asked_for_human: false,
		...overrides,
	};
}

/** Deterministic PRNG (mulberry32): tests only. */
function prng(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("the counter ladder (list -> target, never the floor)", () => {
	test.each([
		[10_000, 9500, 2, [9750, 9500]],
		[10_000, 9500, 3, [9834, 9667, 9500]],
		[45_000, 40_000, 3, [43_334, 41_667, 40_000]],
		[10_000, 10_000, 3, [10_000, 10_000, 10_000]],
		[10_000, 9999, 3, [10_000, 10_000, 9999]],
		[10_000, 9500, 1, [9500]],
	])("list %i, target %i, R %i", (list, target, rounds, expected) => {
		const asks = Array.from({ length: rounds }, (_, k) =>
			askForRound(list, target, k, rounds),
		);
		expect(asks).toEqual(expected);
	});
	test("strictly between list and target for k < R-1 when list - target >= R; target at R-1", () => {
		const rand = prng(7);
		for (let i = 0; i < 2000; i++) {
			const target = 1 + Math.floor(rand() * 1_000_000);
			const rounds = 1 + Math.floor(rand() * 10);
			const list = target + rounds + Math.floor(rand() * 1_000_000);
			for (let k = 0; k < rounds; k++) {
				const ask = askForRound(list, target, k, rounds);
				if (k === rounds - 1) expect(ask).toBe(target);
				else {
					expect(ask).toBeGreaterThan(target);
					expect(ask).toBeLessThan(list);
				}
				if (k > 0)
					expect(ask).toBeLessThanOrEqual(
						askForRound(list, target, k - 1, rounds),
					);
			}
		}
	});
});

/** Every field of a decision; offers are never echoed in counter/escalate/stopped. */
function comparable(d: Decision): Decision {
	return d;
}

describe("property: decisions do not vary with the floor", () => {
	test("varying minimum_price_cents across its valid range changes nothing", () => {
		const rand = prng(20261112);
		for (let i = 0; i < 300; i++) {
			const target = 30_000 + Math.floor(rand() * 15_000);
			const rule = { target_price_cents: target };
			const offered = 1 + Math.floor(rand() * 50_000);
			const round = Math.floor(rand() * 5);
			const evaluations = round + Math.floor(rand() * 2);
			const floors = [0, 1, Math.floor(target / 2), target - 1, target];
			const decisions = floors.map((floor) =>
				evaluateOffer(
					offerInput(
						policyOf({ ...rule, minimum_price_cents: floor }),
						offered,
						{
							prior_rounds: round,
							prior_evaluations: evaluations,
						},
					),
				),
			);
			for (const d of decisions)
				expect(comparable(d)).toEqual(comparable(decisions[0] as Decision));
		}
	});
	test("varying max_discount_bps (the bps floor) across its valid range changes nothing", () => {
		const rand = prng(99);
		for (let i = 0; i < 300; i++) {
			const targetBps = Math.floor(rand() * 3000);
			const offered = 1 + Math.floor(rand() * 50_000);
			const round = Math.floor(rand() * 5);
			const conditions = rand() < 0.5 ? ["pickup"] : [];
			const decisions = [targetBps, targetBps + 1, 5000, 9000, 10_000].map(
				(max) =>
					evaluateOffer(
						offerInput(
							policyOf({
								target_discount_bps: targetBps,
								max_discount_bps: max,
								conditions: [{ id: "pickup", extra_discount_bps: 300 }],
							}),
							offered,
							{
								prior_rounds: round,
								prior_evaluations: round,
								claimed_conditions: conditions,
							},
						),
					),
			);
			for (const d of decisions) expect(d).toEqual(decisions[0]);
		}
	});
	test("any two offers below the target get identical decisions (no discount threshold)", () => {
		const policy = policyOf({
			target_price_cents: 40_000,
			minimum_price_cents: 37_300,
		});
		const rand = prng(5);
		for (let round = 0; round <= 4; round++) {
			const reference = evaluateOffer(
				offerInput(policy, 39_999, {
					prior_rounds: round,
					prior_evaluations: round,
				}),
			);
			for (let i = 0; i < 200; i++) {
				const offered = 1 + Math.floor(rand() * 39_999);
				const d = evaluateOffer(
					offerInput(policy, offered, {
						prior_rounds: round,
						prior_evaluations: round,
					}),
				);
				expect(d).toEqual(reference);
			}
			expect(reference.kind).toBe(round < 3 ? "counter" : "escalate");
		}
	});
	test("an accept is never below the floor (hard assertion holds for generated policies)", () => {
		const rand = prng(1234);
		let accepts = 0;
		for (let i = 0; i < 3000; i++) {
			const min = Math.floor(rand() * 45_000);
			const target = Math.floor(rand() * 45_000);
			const parsed = parseNegotiationPolicy({
				version: 1,
				currency: "CAD",
				default_rule: { minimum_price_cents: min, target_price_cents: target },
				required_terms: { validity_days: 1 },
				approval: "owner_required",
				max_counter_rounds: Math.floor(rand() * 4),
			});
			if (!parsed.ok) continue;
			const o = offerInput(parsed.value, 1 + Math.floor(rand() * 50_000), {
				prior_rounds: Math.floor(rand() * 5),
				prior_evaluations: 0,
			});
			const d = evaluateOffer(o);
			if (d.kind === "accept") {
				accepts++;
				expect(o.offered_unit_price_cents).toBeGreaterThanOrEqual(
					debugEffectiveFloor(o) ?? Infinity,
				);
			}
		}
		// The property is not vacuous: the generated cases do reach accepts.
		expect(accepts).toBeGreaterThan(0);
	});
});

describe("PoC-3 in the domain: probing the decisions cannot find the floor", () => {
	test("binary search over accept/escalate converges on the target, not the floor", () => {
		const floor = 37_300;
		const policy = policyOf({
			target_price_cents: 40_000,
			minimum_price_cents: floor,
		});
		let counters = 0;
		let evaluations = 0;
		const ask = (cents: number) => {
			const d = evaluateOffer(
				offerInput(policy, cents, {
					prior_rounds: counters,
					prior_evaluations: evaluations,
				}),
			);
			evaluations++;
			if (d.kind === "counter") counters++;
			return d;
		};
		while (ask(100).kind === "counter");
		let lo = 1;
		let hi = 45_000;
		while (lo < hi) {
			const mid = Math.floor((lo + hi) / 2);
			if (ask(mid).kind === "accept") hi = mid;
			else lo = mid + 1;
		}
		expect(lo).not.toBe(floor);
		expect(evaluations).toBeGreaterThan(3 + EVALUATION_CAP_EXTRA);
	});
});

describe("the evaluation cap (max_counter_rounds + 2 per call and product)", () => {
	const policy = policyOf({
		target_price_cents: 40_000,
		minimum_price_cents: 37_300,
	});
	test("below the cap: normal decisions; at the cap: stopped with a reason code", () => {
		const under = evaluateOffer(
			offerInput(policy, 40_000, {
				prior_evaluations: 3 + EVALUATION_CAP_EXTRA - 1,
			}),
		);
		expect(under.kind).toBe("accept");
		for (const n of [3 + EVALUATION_CAP_EXTRA, 50]) {
			const d = evaluateOffer(
				offerInput(policy, 40_000, { prior_evaluations: n }),
			);
			expect(d.kind).toBe("stopped");
			expect(d.reasons).toEqual(["evaluation_cap_reached"]);
			expect(d.unit_price_cents).toBeUndefined();
		}
	});
	test("a non-integer evaluation count fails closed", () => {
		expect(
			evaluateOffer(
				offerInput(policy, 40_000, { prior_evaluations: Number.NaN }),
			).kind,
		).toBe("stopped");
	});
});

describe("owner-only floor information", () => {
	const policy = policyOf({
		target_price_cents: 40_000,
		minimum_price_cents: 37_300,
	});
	test("isOfferBelowFloor answers for the owner's task", () => {
		expect(isOfferBelowFloor(offerInput(policy, 37_299))).toBe(true);
		expect(isOfferBelowFloor(offerInput(policy, 37_300))).toBe(false);
		expect(
			isOfferBelowFloor(offerInput(null as unknown as NegotiationPolicy, 1)),
		).toBeNull();
	});
});

describe("validatePolicyAgainstCatalog: target below floor", () => {
	test("a target that concessions push below the minimum is reported", () => {
		const policy = policyOf({
			target_price_cents: 40_000,
			minimum_price_cents: 39_000,
			conditions: [{ id: "pickup", extra_discount_bps: 500 }],
		});
		expect(
			validatePolicyAgainstCatalog(policy, [
				{ sku: "DOOR-1", category: "doors", list_price_cents: 45_000 },
			]),
		).toEqual([
			expect.objectContaining({ code: "target_below_floor", sku: "DOOR-1" }),
		]);
	});
	test("a target that stays at or above the floor is not reported", () => {
		const policy = policyOf({
			target_discount_bps: 500,
			max_discount_bps: 1000,
			conditions: [{ id: "pickup", extra_discount_bps: 500 }],
		});
		expect(
			validatePolicyAgainstCatalog(policy, [
				{ sku: "DOOR-1", category: "doors", list_price_cents: 45_000 },
			]),
		).toEqual([]);
	});
});
