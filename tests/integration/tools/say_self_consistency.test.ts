import { afterEach, describe, expect, test } from "vitest";
import { negotiationPolicies, products } from "../../../src/db/schema.js";
import {
	debugEffectiveFloor,
	parseNegotiationPolicy,
} from "../../../src/domain/pricing/index.js";
import {
	FactLedger,
	guardSpokenClaims,
	SentenceSplitter,
} from "../../../src/domain/safety/index.js";
import type { ToolResult } from "../../../src/tools/registry.js";
import { CallHarness } from "./harness.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

const FLOOR_CENTS = 4125;
const RULES = {
	version: 1,
	currency: "CAD",
	default_rule: { target_price_cents: 4600, minimum_price_cents: FLOOR_CENTS },
	required_terms: {
		deposit_bps: 2000,
		delivery_fee_cents: 3500,
		tax_note: "Taxes are extra.",
		warranty_text: "One year.",
		validity_days: 7,
	},
	escalation: { quantity_above: 50 },
	approval: "owner_required",
	max_counter_rounds: 2,
};

/**
 * D-145 (2026-11-30, test-day F-7): counters are made only under approval
 * auto_within_policy (spec R-10 as amended); owner_required (the default here) gives an
 * owner decision with no counter price.
 */
async function setup(
	approval: "owner_required" | "auto_within_policy" = "owner_required",
): Promise<void> {
	h = await CallHarness.open({
		config: {
			locale: { default_country: "CA", currency: "CAD" },
			pricing: {
				fees: [
					{
						id: "delivery",
						label: "Delivery fee",
						amount_cents: 2500,
						applies_to: "order",
						currency: "CAD",
					},
				],
				tax: { mode: "added", rate_bps: 825 },
			},
		},
	});
	await h.deps.db.insert(products).values({
		sku: "DEMO-BOARD",
		name: "Demo Deck Board",
		category: "decking",
		listPriceCents: 5000,
		currency: "CAD",
		quantityOnHand: 500,
	});
	await h.deps.db.insert(negotiationPolicies).values({
		version: 1,
		status: "active",
		approvedBy: "owner",
		approvedAt: h.deps.clock.now(),
		rules: { ...RULES, approval },
	});
}

/** A ledger built ONLY from the tool result data, then every sentence of `speak` through the guard. */
function expectSayBackedByData(result: ToolResult): void {
	expect(result.speak).toBeTruthy();
	const ledger = new FactLedger();
	ledger.addFromToolResult(result.data ?? {});
	const splitter = new SentenceSplitter();
	const sentences = [...splitter.push(result.speak ?? ""), ...splitter.flush()];
	expect(sentences.length).toBeGreaterThan(0);
	for (const sentence of sentences) {
		expect(guardSpokenClaims(sentence, ledger), sentence).toEqual({ ok: true });
	}
}

describe("a tool's say text is backed by its own data (R-10, R-11)", () => {
	// D-145: the counter step needs auto_within_policy, the only mode that still counters.
	test("evaluate_offer: counter, accept and escalate with required terms", async () => {
		await setup("auto_within_policy");
		// F-7 S-1 (D-145): evaluate_offer evaluates only a figure the caller said.
		await h.callerSays("Ten boards for $30 each?");
		const counter = await h.tool("evaluate_offer", {
			sku: "DEMO-BOARD",
			quantity: 10,
			offered_unit_price: "30",
		});
		expect(counter.code).toBe("counter");
		expectSayBackedByData(counter);

		// R-10 changed (2026-11-12): only an offer at or above the target (4600) is
		// accepted, so the accept step offers 46 (was 44, which is now a counter).
		await h.callerSays("Fine, $46 each for the ten.");
		const accept = await h.tool("evaluate_offer", {
			sku: "DEMO-BOARD",
			quantity: 10,
			offered_unit_price: "46",
		});
		expect(accept.code).toBe("proposed_agreement");
		for (const part of ["$92.00", "20%", "$35.00", "$460.00", "$46.00"])
			expect(accept.speak).toContain(part);
		expectSayBackedByData(accept);

		await h.callerSays("And a hundred at $10 each?");
		const escalate = await h.tool("evaluate_offer", {
			sku: "DEMO-BOARD",
			quantity: 100,
			offered_unit_price: "10",
		});
		expect(escalate.code).toBe("escalated");
		expectSayBackedByData(escalate);
	});

	test("evaluate_offer: disabled and stopped carry no unbacked figure", async () => {
		await setup();
		await h.tool("transfer_to_human", { reason: "caller_request" });
		await h.callerSays("I'd pay $40 for one.");
		const stopped = await h.tool("evaluate_offer", {
			sku: "DEMO-BOARD",
			quantity: 1,
			offered_unit_price: "40",
		});
		expect(stopped.code).toBe("negotiation_stopped");
		expectSayBackedByData(stopped);
	});

	test("the floor is in neither data nor say (unless it is the accepted offer)", async () => {
		await setup();
		const parsed = parseNegotiationPolicy(RULES);
		if (!parsed.ok) throw new Error("policy");
		const floor = debugEffectiveFloor({
			policy: parsed.value,
			product: {
				sku: "DEMO-BOARD",
				category: "decking",
				list_price_cents: 5000,
				currency: "CAD",
			},
			quantity: 10,
			offered_unit_price_cents: 0,
			claimed_conditions: [],
			bundle_skus: [],
			prior_rounds: 0,
			caller_asked_for_human: false,
		});
		expect(floor).toBe(FLOOR_CENTS);
		for (const offer of ["30", "38", "44"]) {
			// F-7 S-1 (D-145): the caller says each offer first.
			await h.callerSays(`Ten boards at $${offer} each.`);
			const result = await h.tool("evaluate_offer", {
				sku: "DEMO-BOARD",
				quantity: 10,
				offered_unit_price: offer,
			});
			const text = JSON.stringify(result);
			expect(text).not.toMatch(/\b4125\b|41\.25|412\.50|41250/);
		}
		// R-10 changed (2026-11-12): an offer exactly at the floor after the rounds is
		// escalated like every other below-target offer (was: accepted at the floor).
		await h.callerSays("Ten boards at $41.25 each.");
		const atFloor = await h.tool("evaluate_offer", {
			sku: "DEMO-BOARD",
			quantity: 10,
			offered_unit_price: "41.25",
		});
		expect(atFloor.data?.decision).toBe("escalate");
		expect(atFloor.data?.unit_price_cents).toBeUndefined();
		expect(JSON.stringify(atFloor)).not.toMatch(/minimum|floor|below your/i);
	});

	test("evaluate_offer: the evaluation cap answers stopped, says no figure, and keeps one owner task", async () => {
		await setup();
		const results: ToolResult[] = [];
		// F-7 S-1 (D-145): the caller says the offer; the model then evaluates it five times.
		await h.callerSays("Ten boards at $30 each.");
		for (let i = 0; i < 5; i++) {
			results.push(
				await h.tool("evaluate_offer", {
					sku: "DEMO-BOARD",
					quantity: 10,
					offered_unit_price: "30",
				}),
			);
		}
		// D-145 (2026-11-30, test-day F-7): under owner_required no counter is made (was
		// counter, counter, escalate, escalate, stopped); every below-target offer is an owner
		// decision with no price until the cap (max_counter_rounds + 2 = 4) stops the call.
		expect(results.map((r) => r.data?.decision)).toEqual([
			"escalate",
			"escalate",
			"escalate",
			"escalate",
			"stopped",
		]);
		for (const r of results.slice(0, 4)) {
			expect(r.code).toBe("owner_decides");
			expect(r.data?.unit_price_cents).toBeUndefined();
			expect(r.data?.allowed_amounts_cents).toEqual([]);
			expect(r.speak).not.toMatch(/best I can offer/i);
		}
		const capped = results[4] as ToolResult;
		expect(capped.code).toBe("negotiation_limit_reached");
		expectSayBackedByData(capped);
		for (const r of results)
			expect(JSON.stringify(r)).not.toMatch(/minimum|floor|below your/i);
	});

	test("get_product_quote: every amount in say is in data", async () => {
		await setup();
		const quote = await h.tool("get_product_quote", {
			sku: "DEMO-BOARD",
			quantity: 3,
		});
		expect(quote.status).toBe("ok");
		expectSayBackedByData(quote);
	});
});
