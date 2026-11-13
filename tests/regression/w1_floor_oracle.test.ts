// Carried over from tests/regression/r2_verify_integration.test.ts on wip/round2-remediation:
// the two floor-oracle checks of "(f) negotiation" only (round-2 independent verifier).
import { afterEach, describe, expect, test } from "vitest";
import { negotiationPolicies, products } from "../../src/db/schema.js";
import type { TestDeps } from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";

const open: TestDeps[] = [];
afterEach(async () => {
	while (open.length > 0) await open.pop()?.close();
});

const POLICY = {
	version: 3,
	currency: "CAD",
	category_rules: {
		tile: {
			minimum_price_cents: 8_500,
			target_price_cents: 9_000,
			conditions: [
				{ id: "pickup", extra_discount_bps: 500 },
				{ id: "pay_in_full", extra_discount_bps: 500 },
			],
		},
	},
	escalation: { quantity_above: 100 },
	required_terms: { validity_days: 7, deposit_bps: 2_500 },
	approval: "owner_required",
	max_counter_rounds: 2,
};

async function negotiation(
	policy: unknown,
	from = "+14165550123",
	deps?: TestDeps,
) {
	const h = await CallHarness.open({
		...(deps ? { deps } : {}),
		from,
		providerCallId: `n-${Math.random()}`,
	});
	if (!deps) {
		open.push(h.deps);
		await h.deps.db.insert(products).values({
			sku: "TILE-01",
			name: "Slate Tile",
			category: "tile",
			listPriceCents: 10_000,
			currency: "CAD",
			quantityOnHand: 400,
		});
		await h.deps.db.insert(negotiationPolicies).values({
			version: 3,
			status: "active",
			rules: policy,
			approvedBy: "owner",
			approvedAt: h.deps.clock.now(),
		});
	}
	const offer = (price: string, extra: Record<string, unknown> = {}) =>
		h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 2,
			offered_unit_price: price,
			...extra,
		});
	return { h, offer };
}

describe("(f) negotiation", () => {
	test("FLOOR ORACLE via concessions: response must not depend on whether concession-lowered target < floor", async () => {
		// target 9000 - 5% (500) = 8500 = floor  -> normal ladder; target 9000 - 10% = 8000 < floor 8500 -> ?
		const a = await negotiation(POLICY);
		const ra = await a.offer("1", { claimed_conditions: ["pickup"] });
		const b = await negotiation(POLICY);
		const rb = await b.offer("1", {
			claimed_conditions: ["pickup", "pay_in_full"],
		});
		// Spec R-10 changed: the floor is never an input to anything the caller can observe.
		expect({ code: rb.code, status: rb.status }).toEqual({
			code: ra.code,
			status: ra.status,
		});
	});
	test("control: with minimum 7900 (below every concession-lowered target) both combinations counter", async () => {
		const P = {
			...POLICY,
			category_rules: {
				tile: { ...POLICY.category_rules.tile, minimum_price_cents: 7_900 },
			},
		};
		const a = await negotiation(P);
		const b = await negotiation(P);
		expect((await a.offer("1", { claimed_conditions: ["pickup"] })).code).toBe(
			"counter",
		);
		expect(
			(await b.offer("1", { claimed_conditions: ["pickup", "pay_in_full"] }))
				.code,
		).toBe("counter");
	});
});
