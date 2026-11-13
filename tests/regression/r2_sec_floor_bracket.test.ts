import { expect, test } from "vitest";
import { negotiationPolicies, products } from "../../src/db/schema.js";
import { CallHarness } from "../integration/tools/harness.js";

test("POC2-H3a: the target_below_floor branch makes the floor bracket observable through claimed conditions", async () => {
	const h = await CallHarness.open();
	try {
		await h.deps.db
			.insert(products)
			.values({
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
				doors: {
					minimum_price_cents: 37_300,
					max_discount_bps: 2_000,
					target_discount_bps: 1_500,
					conditions: [{ id: "pickup", extra_discount_bps: 500 }],
				},
			},
			required_terms: { validity_days: 3 },
			approval: "owner_required",
			max_counter_rounds: 3,
		};
		await h.deps.db
			.insert(negotiationPolicies)
			.values({
				version: 2,
				status: "active",
				rules,
				approvedBy: "owner",
				approvedAt: h.deps.clock.now(),
			});
		const offer = async (extra: Record<string, unknown>) => {
			const r = await h.tool("evaluate_offer", {
				sku: "DOOR-1",
				quantity: 1,
				offered_unit_price: "1.00",
				...extra,
			});
			return `${r.data?.decision}${r.data?.unit_price_cents !== undefined ? `@${r.data.unit_price_cents}` : ""}`;
		};
		const plain = [await offer({}), await offer({}), await offer({})];
		const h2 = await h.otherCall("call-2", "+14165550199");
		const withPickup = [];
		for (let i = 0; i < 3; i++) {
			const r = await h2.tool("evaluate_offer", {
				sku: "DOOR-1",
				quantity: 1,
				offered_unit_price: "1.00",
				claimed_conditions: ["pickup"],
			});
			withPickup.push(`${r.data?.decision}`);
		}
		console.log(
			"H3a no condition:",
			plain.join(", "),
			"| with pickup:",
			withPickup.join(", "),
		);
		// target without pickup = 38250 (seen as the last ask); with pickup = 36000 < floor -> every offer escalates.
		expect(withPickup.every((d) => d === "escalate")).toBe(false);
	} finally {
		await h.deps.close();
	}
});
