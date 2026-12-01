// td-fix F-7, coordinator ruling R11 (money, invariant 4).
// (a) A bare caller figure ("twenty-five each", "Thirty-two then.") is the caller's figure, so
//     `evaluate_offer` evaluates it (S-1 refused it as offer_not_stated_by_caller because the
//     ledger only knew figures with a currency word). A bare number that is a quantity still
//     backs nothing. Unit-level cases: tests/unit/safety/caller_bare_figures.test.ts.
// (b) After a "proposed agreement" (an offer at or above the target, pending the owner under
//     owner_required), nothing is agreed yet: wording that claims finality ("it's a deal",
//     "we're all set at $X", "done") is blocked by the spoken-claims guard, with or without a
//     figure; a hand-off to the owner and the system's own proposal line pass.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	negotiationPolicies,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import { guardSpokenClaims } from "../../../src/domain/safety/index.js";
import { CallHarness } from "./harness.js";

const SKU = "BB-CEDAR-BOARD";
const POST_SKU = "BB-PINE-POST";
/** As testdrive/negotiation.yaml (the policy active on test day). */
const RULES = {
	version: 1,
	currency: "CAD",
	default_rule: {
		target_discount_bps: 500,
		max_discount_bps: 1200,
		quantity_breaks: [{ min_quantity: 20, extra_discount_bps: 200 }],
		conditions: [
			{ id: "pickup", extra_discount_bps: 200 },
			{ id: "pay_in_full", extra_discount_bps: 100 },
		],
	},
	required_terms: { validity_days: 7 },
	approval: "owner_required",
	max_counter_rounds: 3,
};

let open_: CallHarness | undefined;
afterEach(async () => {
	await open_?.deps.close();
	open_ = undefined;
});

async function open(): Promise<CallHarness> {
	const harness = await CallHarness.open();
	open_ = harness;
	await harness.deps.db.insert(products).values([
		{
			sku: SKU,
			name: "Cedar Deck Board",
			category: "decking",
			listPriceCents: 1895,
			currency: "CAD",
			quantityOnHand: 300,
		},
		{
			sku: POST_SKU,
			name: "Pine Post",
			category: "decking",
			listPriceCents: 4200,
			currency: "CAD",
			quantityOnHand: 50,
		},
	]);
	await harness.deps.db.insert(negotiationPolicies).values({
		version: 1,
		status: "active",
		approvedBy: "fictional owner (test drive)",
		approvedAt: harness.deps.clock.now(),
		rules: RULES,
	});
	return harness;
}

function offer(sku: string, quantity: number, price: string) {
	return { sku, quantity, offered_unit_price: price };
}

async function requestsOf(harness: CallHarness) {
	return harness.deps.db
		.select()
		.from(productRequests)
		.where(eq(productRequests.callId, harness.callId));
}

describe("R11 (a) evaluate_offer takes a bare caller figure as the caller's", () => {
	test.each([
		["Ten posts, twenty-five each.", "25", "$25.00"],
		["Okay, twenty-five each for the ten posts?", "25.00", "$25.00"],
		["Thirty-two then.", "32", "$32.00"],
		["How about 30 for each of the ten?", "30", "$30.00"],
		["Would you take thirty for the posts?", "30", "$30.00"],
	])(
		"%s -> evaluated (owner decides), said back as theirs",
		async (line, price, spoken) => {
			const harness = await open();
			await harness.callerSays(line);
			const result = await harness.tool(
				"evaluate_offer",
				offer(POST_SKU, 10, price),
			);
			expect(result.code, JSON.stringify(result)).not.toBe(
				"offer_not_stated_by_caller",
			);
			expect(result.code, JSON.stringify(result)).toBe("owner_decides");
			expect(result.speak ?? "").toContain(`your offer of ${spoken} each`);
		},
	);

	test("a bare above-target figure ('eighteen fifty each') is still only a proposal the owner confirms", async () => {
		const harness = await open();
		await harness.callerSays("Ten boards, eighteen fifty each.");
		const result = await harness.tool(
			"evaluate_offer",
			offer(SKU, 10, "18.50"),
		);
		expect(result.code, JSON.stringify(result)).toBe("proposed_agreement");
		expect(
			(await requestsOf(harness)).filter(
				(r) => r.status === "pending_owner_approval",
			),
		).toHaveLength(1);
	});

	test("control: a bare quantity is not a price (I need 25 posts -> 25 is refused as not the caller's)", async () => {
		const harness = await open();
		await harness.callerSays("I need 25 posts.");
		const result = await harness.tool(
			"evaluate_offer",
			offer(POST_SKU, 25, "25"),
		);
		expect(result.status, JSON.stringify(result)).toBe("needs_correction");
		expect(result.code).toBe("offer_not_stated_by_caller");
		expect(await requestsOf(harness)).toEqual([]);
	});

	test("control: a delivery date is not a price (on the 25th -> 25 is refused)", async () => {
		const harness = await open();
		await harness.callerSays("Ten posts, delivered on the 25th.");
		const result = await harness.tool(
			"evaluate_offer",
			offer(POST_SKU, 10, "25"),
		);
		expect(result.code, JSON.stringify(result)).toBe(
			"offer_not_stated_by_caller",
		);
	});
});

describe("R11 (b) after a proposed agreement (pending the owner), no finality wording", () => {
	async function afterProposal(): Promise<{
		harness: CallHarness;
		speak: string;
	}> {
		const harness = await open();
		await harness.tool("get_product_quote", { sku: SKU, quantity: 10 });
		await harness.callerSays("I'll take ten at $18.50 each.");
		const result = await harness.tool(
			"evaluate_offer",
			offer(SKU, 10, "18.50"),
		);
		expect(result.code, JSON.stringify(result)).toBe("proposed_agreement");
		return { harness, speak: result.speak ?? "" };
	}

	test.each([
		"It's a deal.",
		"Great, it's a deal at $18.50 each.",
		"Deal.",
		"We're all set at $18.50 each.",
		"You're all set at $18.50 each.",
		"We're all set.",
		"Done.",
		"Done, $18.50 each it is.",
		"That's done at $18.50 each.",
	])("blocks: %s", async (sentence) => {
		const { harness } = await afterProposal();
		expect(guardSpokenClaims(sentence, harness.ledger).ok, sentence).toBe(
			false,
		);
	});

	test.each([
		"I've put that to the owner for approval.",
		"I've put your offer of $18.50 each to the owner for approval.",
		"The owner will confirm it and get back to you.",
		"The list price is $18.95 each.",
	])("control passes: %s", async (sentence) => {
		const { harness } = await afterProposal();
		expect(guardSpokenClaims(sentence, harness.ledger)).toEqual({ ok: true });
	});

	test("control: the system's own proposal line passes", async () => {
		const { harness, speak } = await afterProposal();
		expect(speak).toMatch(/proposal only/i);
		expect(guardSpokenClaims(speak, harness.ledger)).toEqual({ ok: true });
	});
});
