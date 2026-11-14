import { describe, expect, test } from "vitest";
import {
	type Decision,
	debugEffectiveFloor,
	type EvaluateOfferInput,
	evaluateOffer,
	type NegotiationPolicy,
	parseNegotiationPolicy,
} from "../../../src/domain/pricing/index.js";
import { NEGOTIATION_DECISIONS } from "../../../src/domain/shared/enums.js";

const RULE = {
	target_discount_bps: 500,
	max_discount_bps: 1000,
	conditions: [{ id: "pickup", extra_discount_bps: 300 }],
	quantity_breaks: [{ min_quantity: 10, extra_discount_bps: 200 }],
	bundle: [{ with_skus: ["B"], extra_discount_bps: 100 }],
};
const TERMS = {
	deposit_bps: 2500,
	tax_note: "Plus applicable tax.",
	delivery_fee_cents: 4000,
	warranty_text: "One year.",
	validity_days: 7,
};

function makePolicy(
	overrides: Record<string, unknown> = {},
): NegotiationPolicy {
	const r = parseNegotiationPolicy({
		version: 7,
		currency: "USD",
		default_rule: RULE,
		required_terms: TERMS,
		approval: "owner_required",
		...overrides,
	});
	if (!r.ok) throw new Error(`fixture invalid: ${r.error.issues.join("; ")}`);
	return r.value;
}

function input(
	overrides: Partial<EvaluateOfferInput> = {},
): EvaluateOfferInput {
	return {
		policy: makePolicy(),
		product: {
			sku: "A",
			category: "lumber",
			list_price_cents: 10_000,
			currency: "USD",
		},
		quantity: 1,
		offered_unit_price_cents: 9500,
		claimed_conditions: [],
		bundle_skus: [],
		prior_rounds: 0,
		prior_evaluations: 0,
		caller_asked_for_human: false,
		...overrides,
	};
}

function summary(d: Decision): string {
	return `${d.kind}:${d.unit_price_cents ?? "-"}`;
}

describe("evaluateOffer: gating", () => {
	test("null policy is disabled regardless of other inputs", () => {
		for (const o of [
			input({ policy: null }),
			input({ policy: null, caller_asked_for_human: true }),
			input({ policy: null, offered_unit_price_cents: -5 }),
			input({ policy: null, quantity: 0, claimed_conditions: ["x"] }),
		]) {
			const d = evaluateOffer(o);
			expect(d.kind).toBe("disabled");
			expect(d.policy_version).toBeNull();
			expect(d.reasons).toContain("no_active_policy");
			expect(d.unit_price_cents).toBeUndefined();
		}
	});
	test("caller asked for a human: stopped, never continues", () => {
		const d = evaluateOffer(input({ caller_asked_for_human: true }));
		expect(d.kind).toBe("stopped");
		expect(d.policy_version).toBe(7);
		expect(d.unit_price_cents).toBeUndefined();
	});
	test("kinds are members of NEGOTIATION_DECISIONS", () => {
		expect(NEGOTIATION_DECISIONS).toContain(evaluateOffer(input()).kind);
	});
	test.each([
		[
			"list price unknown",
			{
				product: {
					sku: "A",
					category: "lumber",
					list_price_cents: null,
					currency: "USD",
				},
			},
			"list_price_unknown",
		],
		[
			"currency unknown",
			{
				product: {
					sku: "A",
					category: "lumber",
					list_price_cents: 10_000,
					currency: null,
				},
			},
			"currency_unknown",
		],
	] as const)("disabled: %s", (_n, override, reason) => {
		const d = evaluateOffer(input(override));
		expect(d.kind).toBe("disabled");
		expect(d.reasons).toContain(reason);
	});
	test("disabled when no rule applies", () => {
		const d = evaluateOffer(
			input({ policy: makePolicy({ default_rule: undefined }) }),
		);
		expect(d.kind).toBe("disabled");
		expect(d.reasons).toContain("no_rule_for_product");
	});
	test("disabled when the rule is not negotiable", () => {
		const policy = makePolicy({ default_rule: { ...RULE, negotiable: false } });
		const d = evaluateOffer(input({ policy }));
		expect(d.kind).toBe("disabled");
		expect(d.reasons).toContain("product_not_negotiable");
	});
	test("product rule overrides category rule overrides default", () => {
		const policy = makePolicy({
			category_rules: {
				lumber: { ...RULE, max_discount_bps: 2000, target_discount_bps: 1500 },
			},
			product_rules: {
				A: { ...RULE, max_discount_bps: 3000, target_discount_bps: 2500 },
			},
		});
		expect(debugEffectiveFloor(input({ policy }))).toBe(7000);
		expect(
			debugEffectiveFloor(
				input({
					policy,
					product: {
						sku: "Z",
						category: "lumber",
						list_price_cents: 10_000,
						currency: "USD",
					},
				}),
			),
		).toBe(8000);
		expect(
			debugEffectiveFloor(
				input({
					policy,
					product: {
						sku: "Z",
						category: "other",
						list_price_cents: 10_000,
						currency: "USD",
					},
				}),
			),
		).toBe(9000);
	});
	test("a non-negotiable product rule disables only that product", () => {
		const policy = makePolicy({
			product_rules: { A: { ...RULE, negotiable: false } },
		});
		expect(evaluateOffer(input({ policy })).kind).toBe("disabled");
		const other = input({
			policy,
			product: {
				sku: "Q",
				category: "lumber",
				list_price_cents: 10_000,
				currency: "USD",
			},
		});
		expect(evaluateOffer(other).kind).not.toBe("disabled");
	});
	test("floor above list price is disabled, not a sale below value", () => {
		const policy = makePolicy({
			default_rule: { minimum_price_cents: 10_001 },
		});
		const d = evaluateOffer(input({ policy }));
		expect(d.kind).toBe("disabled");
		expect(d.reasons).toContain("policy_floor_above_list");
	});
	test.each([0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
		"reject invalid offer %s",
		(offer) => {
			const d = evaluateOffer(input({ offered_unit_price_cents: offer }));
			expect(d.kind).toBe("reject");
			expect(d.reasons).toContain("invalid_offer");
		},
	);
	test.each([0, -1, 1.5, Number.NaN])(
		"reject invalid quantity %s",
		(quantity) => {
			const d = evaluateOffer(input({ quantity }));
			expect(d.kind).toBe("reject");
			expect(d.reasons).toContain("invalid_quantity");
		},
	);
});

// R-10 changed (2026-11-12 supersession, H-3/F-04): counters step from LIST toward the
// TARGET (ask_k = L - floor((L - T)(k + 1) / R)), only offers >= target are accepted, and
// below-target offers escalate once rounds are used, above or below the floor alike.
describe("evaluateOffer: decision table (list 10000, target 9500, floor 9000)", () => {
	type Row = { offer: number; prior: number; expected: string };
	const rows: Row[] = [
		{ offer: 10_000, prior: 0, expected: "accept:10000" },
		// D-026 (r2-money-leads $4): an offer above list is accepted at the list price.
		{ offer: 20_000, prior: 0, expected: "accept:10000" },
		{ offer: 9501, prior: 0, expected: "accept:9501" },
		{ offer: 9500, prior: 0, expected: "accept:9500" },
		{ offer: 9499, prior: 0, expected: "counter:9750" },
		{ offer: 9000, prior: 0, expected: "counter:9750" },
		{ offer: 8999, prior: 0, expected: "counter:9750" },
		{ offer: 1, prior: 0, expected: "counter:9750" },
		{ offer: 9500, prior: 1, expected: "accept:9500" },
		{ offer: 9251, prior: 1, expected: "counter:9500" },
		{ offer: 9250, prior: 1, expected: "counter:9500" },
		{ offer: 9249, prior: 1, expected: "counter:9500" },
		{ offer: 9000, prior: 1, expected: "counter:9500" },
		{ offer: 100, prior: 1, expected: "counter:9500" },
		{ offer: 9500, prior: 2, expected: "accept:9500" },
		{ offer: 9001, prior: 2, expected: "escalate:-" },
		{ offer: 9000, prior: 2, expected: "escalate:-" },
		{ offer: 8999, prior: 2, expected: "escalate:-" },
		{ offer: 1, prior: 5, expected: "escalate:-" },
		{ offer: 9000, prior: 9, expected: "escalate:-" },
	];
	test.each(rows)(
		"offer $offer, prior $prior => $expected",
		({ offer, prior, expected }) => {
			expect(
				summary(
					evaluateOffer(
						input({ offered_unit_price_cents: offer, prior_rounds: prior }),
					),
				),
			).toBe(expected);
		},
	);
	test("escalation on exhausted rounds carries the reason", () => {
		const d = evaluateOffer(
			input({ offered_unit_price_cents: 8999, prior_rounds: 2 }),
		);
		expect(d.reasons).toContain("rounds_exhausted");
		expect(d.requires_owner_approval).toBe(true);
	});
	test("zero rounds: accept at or above the target, else escalate", () => {
		const policy = makePolicy({ max_counter_rounds: 0 });
		expect(
			summary(evaluateOffer(input({ policy, offered_unit_price_cents: 9500 }))),
		).toBe("accept:9500");
		expect(
			summary(evaluateOffer(input({ policy, offered_unit_price_cents: 9000 }))),
		).toBe("escalate:-");
		expect(
			summary(evaluateOffer(input({ policy, offered_unit_price_cents: 8999 }))),
		).toBe("escalate:-");
	});
	test("steps are monotonic non-increasing and never reach below the floor", () => {
		const policy = makePolicy({
			max_counter_rounds: 5,
			default_rule: { ...RULE, target_discount_bps: 900 },
		});
		let previous = Number.POSITIVE_INFINITY;
		for (let k = 0; k < 5; k++) {
			const d = evaluateOffer(
				input({ policy, offered_unit_price_cents: 100, prior_rounds: k }),
			);
			expect(d.kind).toBe("counter");
			const price = d.unit_price_cents ?? 0;
			expect(price).toBeLessThanOrEqual(previous);
			expect(price).toBeGreaterThan(9000);
			previous = price;
		}
	});
});

describe("evaluateOffer: concessions", () => {
	test("a claimed condition listed in the rule lowers target and floor", () => {
		const o = input({ claimed_conditions: ["pickup"] });
		expect(debugEffectiveFloor(o)).toBe(8700);
		expect(
			summary(evaluateOffer({ ...o, offered_unit_price_cents: 9200 })),
		).toBe("accept:9200");
		expect(
			summary(evaluateOffer({ ...o, offered_unit_price_cents: 9199 })),
		).toBe("counter:9600");
		expect(
			summary(
				evaluateOffer({
					...o,
					offered_unit_price_cents: 8700,
					prior_rounds: 2,
				}),
			),
		).toBe("escalate:-");
		expect(
			summary(
				evaluateOffer({
					...o,
					offered_unit_price_cents: 8699,
					prior_rounds: 2,
				}),
			),
		).toBe("escalate:-");
	});
	test("concessions are audited with reason and bps", () => {
		const d = evaluateOffer(
			input({
				claimed_conditions: ["pickup"],
				quantity: 10,
				bundle_skus: ["B"],
				offered_unit_price_cents: 9999,
			}),
		);
		expect(d.kind).toBe("accept");
		expect(d.concessions).toEqual([
			{ reason: "quantity_break:10", bps: 200 },
			{ reason: "condition:pickup", bps: 300 },
			{ reason: "bundle:B", bps: 100 },
		]);
	});
	test("an unlisted claimed condition escalates and grants nothing", () => {
		const d = evaluateOffer(input({ claimed_conditions: ["pay_in_full"] }));
		expect(d.kind).toBe("escalate");
		expect(d.reasons).toContain("unknown_condition");
		expect(d.concessions).toEqual([]);
	});
	test("duplicate claimed conditions count once", () => {
		const o = input({ claimed_conditions: ["pickup", "pickup"] });
		expect(debugEffectiveFloor(o)).toBe(8700);
	});
	test("quantity break uses the largest applicable threshold, not a sum", () => {
		const policy = makePolicy({
			default_rule: {
				...RULE,
				quantity_breaks: [
					{ min_quantity: 10, extra_discount_bps: 200 },
					{ min_quantity: 50, extra_discount_bps: 500 },
				],
			},
		});
		expect(debugEffectiveFloor(input({ policy, quantity: 9 }))).toBe(9000);
		expect(debugEffectiveFloor(input({ policy, quantity: 10 }))).toBe(8800);
		expect(debugEffectiveFloor(input({ policy, quantity: 49 }))).toBe(8800);
		expect(debugEffectiveFloor(input({ policy, quantity: 50 }))).toBe(8500);
	});
	test("bundle applies only when every with_sku is in the caller's bundle", () => {
		const policy = makePolicy({
			default_rule: {
				...RULE,
				bundle: [{ with_skus: ["B", "C"], extra_discount_bps: 100 }],
			},
		});
		expect(debugEffectiveFloor(input({ policy, bundle_skus: ["B"] }))).toBe(
			9000,
		);
		expect(
			debugEffectiveFloor(input({ policy, bundle_skus: ["B", "C"] })),
		).toBe(8900);
	});
	test("minimum price is a hard stop beneath all concessions", () => {
		const policy = makePolicy({
			default_rule: { ...RULE, minimum_price_cents: 9200 },
		});
		const o = input({
			policy,
			claimed_conditions: ["pickup"],
			quantity: 10,
			bundle_skus: ["B"],
		});
		expect(debugEffectiveFloor(o)).toBe(9200);
		// The concessions push the target (8900) below the minimum (9200): the policy is
		// misconfigured for this offer, and EVERY offer escalates (none is clamped to it).
		for (const offered of [9199, 9200, 10_000]) {
			const d = evaluateOffer({ ...o, offered_unit_price_cents: offered });
			expect(summary(d)).toBe("escalate:-");
			expect(d.reasons).toEqual(["owner_review_required"]);
		}
	});
	test("when both floors are given the higher price wins", () => {
		const lowMin = makePolicy({
			default_rule: { ...RULE, minimum_price_cents: 8000 },
		});
		expect(debugEffectiveFloor(input({ policy: lowMin }))).toBe(9000);
		const highMin = makePolicy({
			default_rule: {
				...RULE,
				minimum_price_cents: 9300,
				target_discount_bps: undefined,
			},
		});
		expect(debugEffectiveFloor(input({ policy: highMin }))).toBe(9300);
	});
	test("discount concessions cap at 100% and never go below zero", () => {
		const policy = makePolicy({
			default_rule: {
				max_discount_bps: 10_000,
				conditions: [{ id: "pickup", extra_discount_bps: 10_000 }],
			},
		});
		expect(
			debugEffectiveFloor(input({ policy, claimed_conditions: ["pickup"] })),
		).toBe(0);
	});
	test("rounding: floor rounds up so a discount never exceeds its limit", () => {
		const policy = makePolicy({ default_rule: { max_discount_bps: 1000 } });
		const o = input({
			policy,
			product: {
				sku: "A",
				category: "c",
				list_price_cents: 999,
				currency: "USD",
			},
		});
		expect(debugEffectiveFloor(o)).toBe(900); // 899.1 -> 900
		const one = input({
			policy,
			product: {
				sku: "A",
				category: "c",
				list_price_cents: 1,
				currency: "USD",
			},
		});
		expect(debugEffectiveFloor(one)).toBe(1);
	});
	test("minimum-only rule: floor is the minimum, counter starts at list", () => {
		const policy = makePolicy({ default_rule: { minimum_price_cents: 9000 } });
		expect(debugEffectiveFloor(input({ policy }))).toBe(9000);
		expect(
			summary(evaluateOffer(input({ policy, offered_unit_price_cents: 8000 }))),
		).toBe("counter:10000");
	});
	test("absolute target price", () => {
		const policy = makePolicy({
			default_rule: { max_discount_bps: 1000, target_price_cents: 9600 },
		});
		expect(
			summary(evaluateOffer(input({ policy, offered_unit_price_cents: 9599 }))),
		).toBe("counter:9800");
		expect(
			summary(evaluateOffer(input({ policy, offered_unit_price_cents: 9600 }))),
		).toBe("accept:9600");
	});
	test("a target below the effective floor is never clamped: every offer escalates", () => {
		const policy = makePolicy({
			default_rule: { max_discount_bps: 1000, target_price_cents: 8000 },
		});
		for (const offered of [100, 9000, 10_000]) {
			expect(
				summary(
					evaluateOffer(input({ policy, offered_unit_price_cents: offered })),
				),
			).toBe("escalate:-");
		}
	});
});

describe("evaluateOffer: escalation", () => {
	test("quantity_above", () => {
		const policy = makePolicy({ escalation: { quantity_above: 5 } });
		expect(evaluateOffer(input({ policy, quantity: 5 })).kind).not.toBe(
			"escalate",
		);
		const d = evaluateOffer(input({ policy, quantity: 6 }));
		expect(d.kind).toBe("escalate");
		expect(d.reasons).toContain("quantity_above_threshold");
	});
	test("order_total_cents_above uses list value of the order", () => {
		const policy = makePolicy({
			escalation: { order_total_cents_above: 30_000 },
		});
		expect(evaluateOffer(input({ policy, quantity: 3 })).kind).not.toBe(
			"escalate",
		);
		const d = evaluateOffer(input({ policy, quantity: 4 }));
		expect(d.kind).toBe("escalate");
		expect(d.reasons).toContain("order_total_above_threshold");
	});
	test("discount_bps_above is strict and exact", () => {
		const policy = makePolicy({ escalation: { discount_bps_above: 500 } });
		expect(
			evaluateOffer(input({ policy, offered_unit_price_cents: 9500 })).kind,
		).toBe("accept");
		const d = evaluateOffer(input({ policy, offered_unit_price_cents: 9499 }));
		expect(d.kind).toBe("escalate");
		expect(d.reasons).toContain("discount_above_threshold");
	});
	test("currency mismatch escalates", () => {
		const d = evaluateOffer(
			input({
				product: {
					sku: "A",
					category: "lumber",
					list_price_cents: 10_000,
					currency: "CAD",
				},
			}),
		);
		expect(d.kind).toBe("escalate");
		expect(d.reasons).toContain("currency_mismatch");
	});
	test("amount overflow escalates instead of producing a wrong total", () => {
		const d = evaluateOffer(
			input({
				product: {
					sku: "A",
					category: "lumber",
					// D-026: list and offer in range; only their product with the quantity overflows.
					list_price_cents: 2_000_000_000,
					currency: "USD",
				},
				quantity: 2,
				offered_unit_price_cents: 2_000_000_000,
			}),
		);
		expect(d.kind).toBe("escalate");
		expect(d.reasons).toContain("amount_overflow");
	});
});

describe("evaluateOffer: accept payload", () => {
	test("attaches required terms, total, deposit and owner approval", () => {
		const d = evaluateOffer(
			input({ quantity: 3, offered_unit_price_cents: 9600 }),
		);
		expect(d.kind).toBe("accept");
		expect(d.unit_price_cents).toBe(9600);
		expect(d.total_cents).toBe(28_800);
		expect(d.currency).toBe("USD");
		expect(d.policy_version).toBe(7);
		expect(d.requires_owner_approval).toBe(true);
		expect(d.required_terms).toEqual({
			deposit_bps: 2500,
			deposit_cents: 7200,
			tax_note: "Plus applicable tax.",
			delivery_fee_cents: 4000,
			warranty_text: "One year.",
			validity_days: 7,
		});
		expect(d.speakable.allowed_amounts_cents).toEqual(
			expect.arrayContaining([9600, 28_800, 7200, 4000]),
		);
		expect(d.speakable.allowed_percent_bps).toContain(2500);
	});
	test("deposit rounds up", () => {
		const d = evaluateOffer(
			input({ offered_unit_price_cents: 9999, quantity: 1 }),
		);
		expect(d.required_terms?.deposit_cents).toBe(2500); // 2499.75 -> 2500
	});
	test("auto_within_policy does not require owner approval", () => {
		const d = evaluateOffer(
			input({ policy: makePolicy({ approval: "auto_within_policy" }) }),
		);
		expect(d.kind).toBe("accept");
		expect(d.requires_owner_approval).toBe(false);
	});
	test("counter carries price and total but no terms", () => {
		const d = evaluateOffer(
			input({ quantity: 2, offered_unit_price_cents: 9000 }),
		);
		expect(d.kind).toBe("counter");
		expect(d.unit_price_cents).toBe(9750);
		expect(d.total_cents).toBe(19_500);
		expect(d.required_terms).toBeNull();
		expect(d.requires_owner_approval).toBe(false);
	});
	test("non-priced decisions have empty speakable amounts", () => {
		for (const d of [
			evaluateOffer(input({ policy: null })),
			evaluateOffer(input({ caller_asked_for_human: true })),
			evaluateOffer(input({ offered_unit_price_cents: 0 })),
		]) {
			expect(d.speakable.allowed_amounts_cents).toEqual([]);
			expect(d.required_terms).toBeNull();
		}
	});
});

function numbersIn(value: unknown, out: number[] = []): number[] {
	if (typeof value === "number") out.push(value);
	else if (Array.isArray(value)) for (const v of value) numbersIn(v, out);
	else if (value && typeof value === "object")
		for (const v of Object.values(value)) numbersIn(v, out);
	return out;
}

describe("evaluateOffer: the floor never leaks", () => {
	test("no number in a counter, accept or escalate equals the floor or the max discount", () => {
		const floor = 9000;
		const cases = [
			input({ offered_unit_price_cents: 9000, prior_rounds: 2 }),
			input({ offered_unit_price_cents: 5000 }),
			input({ offered_unit_price_cents: 5000, prior_rounds: 1 }),
			input({ offered_unit_price_cents: 5000, prior_rounds: 2 }),
			input({ offered_unit_price_cents: 9300, prior_rounds: 1 }),
			input({ offered_unit_price_cents: 9999 }),
			input({ offered_unit_price_cents: 5000, claimed_conditions: ["nope"] }),
		];
		for (const c of cases) {
			const d = evaluateOffer(c);
			const nums = numbersIn(d);
			expect(nums).not.toContain(floor);
			expect(nums).not.toContain(1000); // max_discount_bps
			expect(JSON.stringify(d)).not.toContain("floor");
			expect(JSON.stringify(d)).not.toContain("minimum");
		}
	});
	test("an offer exactly at the floor after the rounds is escalated, like any below-target offer", () => {
		const d = evaluateOffer(
			input({ offered_unit_price_cents: 9000, prior_rounds: 2 }),
		);
		expect(d.kind).toBe("escalate");
		expect(d.unit_price_cents).toBeUndefined();
	});
	test("the only way to read the floor is debugEffectiveFloor", () => {
		expect(debugEffectiveFloor(input())).toBe(9000);
		expect(debugEffectiveFloor(input({ policy: null }))).toBeNull();
		expect(debugEffectiveFloor(input({ caller_asked_for_human: true }))).toBe(
			9000,
		);
	});
});

/** Deterministic PRNG (mulberry32): tests only, no randomness in src. */
function prng(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("evaluateOffer: generated properties", () => {
	test("accept never below floor; counter never below floor or offer; null policy always disabled", () => {
		const rand = prng(20261112);
		const int = (lo: number, hi: number) =>
			lo + Math.floor(rand() * (hi - lo + 1));
		let accepts = 0;
		let counters = 0;
		let escalations = 0;
		for (let i = 0; i < 4000; i++) {
			const list = int(1, 2_000_000);
			const maxBps = int(0, 10_000);
			const useMin = rand() < 0.4;
			const rule: Record<string, unknown> = {
				max_discount_bps: maxBps,
				conditions: [{ id: "pickup", extra_discount_bps: int(0, 3000) }],
				quantity_breaks: [
					{ min_quantity: 5, extra_discount_bps: int(0, 2000) },
				],
				bundle: [{ with_skus: ["B"], extra_discount_bps: int(0, 1000) }],
			};
			if (useMin) rule.minimum_price_cents = int(0, list);
			if (rand() < 0.5) rule.target_discount_bps = int(0, maxBps);
			const parsed = parseNegotiationPolicy({
				version: 1,
				currency: "USD",
				default_rule: rule,
				required_terms: { validity_days: 3, deposit_bps: int(0, 10_000) },
				approval: rand() < 0.5 ? "owner_required" : "auto_within_policy",
				max_counter_rounds: int(0, 4),
			});
			if (!parsed.ok) continue;
			const o = input({
				policy: parsed.value,
				product: {
					sku: "A",
					category: "c",
					list_price_cents: list,
					currency: "USD",
				},
				quantity: int(1, 12),
				offered_unit_price_cents: int(1, Math.floor(list * 1.2) + 1),
				claimed_conditions: rand() < 0.5 ? ["pickup"] : [],
				bundle_skus: rand() < 0.5 ? ["B"] : [],
				prior_rounds: int(0, 5),
			});
			expect(evaluateOffer({ ...o, policy: null }).kind).toBe("disabled");
			const d = evaluateOffer(o);
			const floor = debugEffectiveFloor(o);
			if (d.kind === "accept") {
				accepts++;
				expect(floor).not.toBeNull();
				// D-026 (r2-money-leads $4): an offer above list is accepted at the list price;
				// at or below list the accepted price is the offer, as before.
				const acceptedUnit = Math.min(o.offered_unit_price_cents, list);
				expect(d.unit_price_cents).toBe(acceptedUnit);
				expect(d.unit_price_cents ?? -1).toBeGreaterThanOrEqual(
					floor ?? Number.POSITIVE_INFINITY,
				);
				expect(d.total_cents).toBe(acceptedUnit * o.quantity);
				expect(d.required_terms).not.toBeNull();
			} else if (d.kind === "counter") {
				counters++;
				expect(d.unit_price_cents ?? -1).toBeGreaterThanOrEqual(
					floor ?? Number.POSITIVE_INFINITY,
				);
				expect(d.unit_price_cents ?? -1).toBeGreaterThan(
					o.offered_unit_price_cents,
				);
				expect(
					d.unit_price_cents ?? Number.POSITIVE_INFINITY,
				).toBeLessThanOrEqual(list);
				expect(o.prior_rounds).toBeLessThan(parsed.value.max_counter_rounds);
			} else if (d.kind === "escalate") {
				escalations++;
				expect(d.unit_price_cents).toBeUndefined();
			}
		}
		expect(accepts).toBeGreaterThan(200);
		expect(counters).toBeGreaterThan(200);
		expect(escalations).toBeGreaterThan(20);
	});
});
