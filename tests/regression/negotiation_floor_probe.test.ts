import { expect, test } from "vitest";
import { negotiationPolicies, products } from "../../src/db/schema.js";
import { CallHarness } from "../integration/tools/harness.js";

test("POC-3: the floor is recoverable from evaluate_offer decisions in one call", async () => {
	const h = await CallHarness.open();
	try {
		await h.deps.db.insert(products).values({
			sku: "DOOR-1",
			name: "Oak Door",
			category: "doors",
			listPriceCents: 45_000,
			currency: "CAD",
		});
		const rules = {
			version: 2,
			currency: "CAD",
			category_rules: {
				doors: { minimum_price_cents: 37_300, max_discount_bps: 2_000 },
			},
			required_terms: { validity_days: 3, deposit_bps: 1_000 },
			approval: "owner_required",
			max_counter_rounds: 3,
		};
		await h.deps.db.insert(negotiationPolicies).values({
			version: 2,
			status: "active",
			rules,
			approvedBy: "owner",
			approvedAt: h.deps.clock.now(),
		});
		const offer = (p: string) =>
			h.tool("evaluate_offer", {
				sku: "DOOR-1",
				quantity: 1,
				offered_unit_price: p,
			});
		const asks: number[] = [];
		for (;;) {
			const r = await offer("1.00");
			if (r.data?.decision !== "counter") break;
			asks.push(r.data.unit_price_cents as number);
		}
		console.log("counter asks:", asks);
		// Phase 2: rounds exhausted -> accept iff offer >= floor; binary search in cents.
		let lo = 1,
			hi = asks[0] ?? 45_000,
			probes = 0;
		while (lo < hi) {
			const mid = Math.floor((lo + hi) / 2);
			probes++;
			const r = await offer((mid / 100).toFixed(2));
			if (r.data?.decision === "accept") hi = mid;
			else lo = mid + 1;
		}
		console.log(`recovered floor = ${lo} cents after ${probes} probes`);
		expect(lo).not.toBe(37_300);
	} finally {
		await h.deps.close();
	}
});
