import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	negotiationEvents,
	negotiationPolicies,
	productRequests,
	products,
	tasks,
	toolInvocations,
} from "../../../src/db/schema.js";
import {
	debugEffectiveFloor,
	parseNegotiationPolicy,
} from "../../../src/domain/pricing/index.js";
import { startCall } from "../../../src/services/calls.js";
import {
	getQuote,
	requestHold,
	searchProducts,
} from "../../../src/services/catalog.js";
import { saveConfirmedCallerDetails } from "../../../src/services/contacts.js";
import { evaluateOffer } from "../../../src/services/negotiation.js";
import { auditRows, createTestDeps, type TestDeps } from "./support.js";

let deps: TestDeps;
let callId: string;

async function seed(config: unknown = {}) {
	deps = await createTestDeps(config);
	await deps.db.insert(products).values([
		{
			sku: "TILE-01",
			name: "Slate Tile",
			category: "tile",
			listPriceCents: 10_000,
			currency: "CAD",
			quantityOnHand: 40,
		},
		{
			sku: "TILE-02",
			name: "Marble Tile",
			category: "tile",
			listPriceCents: null,
			currency: null,
			quantityOnHand: 0,
		},
		{
			sku: "OLD-01",
			name: "Old Tile",
			category: "tile",
			listPriceCents: 500,
			currency: "CAD",
			isActive: false,
		},
	]);
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: "c1",
		from_e164: "+14165550101",
		to_e164: null,
		is_simulated: true,
	});
	callId = call.id;
}
afterEach(async () => {
	await deps.close();
});

describe("catalog (R-09)", () => {
	beforeEach(async () => {
		await seed({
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
			},
		});
	});

	test("searchProducts matches name, sku and category case-insensitively and never returns a price", async () => {
		const found = await searchProducts(deps, "TILE");
		expect(found.map((p) => p.sku).sort()).toEqual(["TILE-01", "TILE-02"]);
		expect(found.find((p) => p.sku === "TILE-01")).toEqual({
			sku: "TILE-01",
			name: "Slate Tile",
			category: "tile",
			availability: "in_stock",
			has_price: true,
		});
		expect(found.find((p) => p.sku === "TILE-02")?.availability).toBe(
			"out_of_stock",
		);
		expect(JSON.stringify(found)).not.toContain("10000");
		expect(await searchProducts(deps, "%")).toEqual([]);
	});

	test("getQuote names every fee and leaves the total null when tax is unknown", async () => {
		const quote = await getQuote(deps, {
			call_id: callId,
			sku: "TILE-01",
			quantity: 3,
		});
		expect(quote.ok).toBe(true);
		if (!quote.ok) return;
		expect(quote.value.quote).toMatchObject({
			unit_price_cents: 10_000,
			subtotal_cents: 30_000,
			fees: [{ id: "delivery", label: "Delivery fee", amount_cents: 2500 }],
			tax: { status: "unknown" },
			total_cents: null,
			currency: "CAD",
		});
	});

	test("unknown product and unknown price are typed results plus one product_inquiry task per sku", async () => {
		expect(
			await getQuote(deps, { call_id: callId, sku: "NOPE", quantity: 1 }),
		).toMatchObject({ ok: false, error: { code: "unknown_product" } });
		expect(
			await getQuote(deps, { call_id: callId, sku: "TILE-02", quantity: 1 }),
		).toMatchObject({ ok: false, error: { code: "price_unknown" } });
		await getQuote(deps, { call_id: callId, sku: "TILE-02", quantity: 2 });
		expect(
			await getQuote(deps, { call_id: callId, sku: "OLD-01", quantity: 1 }),
		).toMatchObject({ ok: false, error: { code: "unknown_product" } });
		const inquiries = await deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "product_inquiry"));
		expect(inquiries).toHaveLength(3);
	});

	test("requestHold creates a pending hold request and an owner task", async () => {
		const saved = await saveConfirmedCallerDetails(deps, callId, {
			full_name: "Ana",
			phone_e164: "+14165550101",
		});
		const hold = await requestHold(deps, {
			call_id: callId,
			contact_id: saved.contact_id,
			sku: "TILE-01",
			quantity: 5,
		});
		expect(hold.ok).toBe(true);
		const [request] = await deps.db.select().from(productRequests);
		expect(request).toMatchObject({
			kind: "hold",
			status: "pending_owner_approval",
			quantity: 5,
		});
		expect(
			await deps.db.select().from(tasks).where(eq(tasks.kind, "follow_up")),
		).toHaveLength(1);
	});
});

const POLICY = {
	version: 3,
	currency: "CAD",
	category_rules: {
		tile: { minimum_price_cents: 8_100, max_discount_bps: 1_900 },
	},
	escalation: { quantity_above: 100 },
	required_terms: { validity_days: 7, deposit_bps: 2_500 },
	approval: "owner_required",
	max_counter_rounds: 2,
};

/**
 * D-145 (2026-11-30, test-day F-7): counters are made only under approval
 * auto_within_policy (spec R-10 as amended). The counter-ladder, round and cap tests below
 * use this mode so the R-10 ladder stays covered; every floor and cap assertion is kept.
 */
const POLICY_AUTO = { ...POLICY, approval: "auto_within_policy" };

async function activatePolicy(rules: unknown, version = 3, approved = true) {
	await deps.db.insert(negotiationPolicies).values({
		version,
		status: "active",
		rules,
		approvedBy: approved ? "owner" : null,
		approvedAt: approved ? deps.clock.now() : null,
	});
}

const offer = (cents: number, quantity = 2) => ({
	call_id: callId,
	sku: "TILE-01",
	quantity,
	offered_unit_price_cents: cents,
	claimed_conditions: [],
	bundle_skus: [],
});

function floor(): number {
	const policy = parseNegotiationPolicy(POLICY);
	if (!policy.ok) throw new Error("policy");
	const value = debugEffectiveFloor({
		policy: policy.value,
		product: {
			sku: "TILE-01",
			category: "tile",
			list_price_cents: 10_000,
			currency: "CAD",
		},
		quantity: 2,
		offered_unit_price_cents: 0,
		claimed_conditions: [],
		bundle_skus: [],
		prior_rounds: 0,
		caller_asked_for_human: false,
	});
	if (value === null) throw new Error("no floor");
	return value;
}

describe("evaluateOffer (R-10)", () => {
	beforeEach(async () => {
		await seed();
	});

	test("no policy: disabled, and the event is still logged", async () => {
		const result = await evaluateOffer(deps, offer(9_000));
		expect(result).toMatchObject({
			ok: true,
			value: { decision: { kind: "disabled" } },
		});
		const events = await deps.db.select().from(negotiationEvents);
		expect(events).toHaveLength(1);
		expect(events[0]?.decision).toBe("disabled");
	});

	test("an invalid active policy is treated as no policy and audited", async () => {
		await activatePolicy({ version: 3, currency: "cad" });
		const result = await evaluateOffer(deps, offer(9_000));
		expect(result).toMatchObject({
			ok: true,
			value: { decision: { kind: "disabled" } },
		});
		expect(await auditRows(deps.db, "negotiation_policy_invalid")).toHaveLength(
			1,
		);
	});

	test("an active policy without an owner approval is treated as no policy", async () => {
		await activatePolicy(POLICY, 3, false);
		const result = await evaluateOffer(deps, offer(9_900));
		expect(result).toMatchObject({
			ok: true,
			value: { decision: { kind: "disabled" } },
		});
	});

	test("a policy whose version disagrees with its row is invalid", async () => {
		await activatePolicy(POLICY, 4);
		const result = await evaluateOffer(deps, offer(9_900));
		expect(result).toMatchObject({
			ok: true,
			value: { decision: { kind: "disabled" } },
		});
	});

	test("accept creates a pending proposed agreement and an offer_review task", async () => {
		await activatePolicy(POLICY);
		const result = await evaluateOffer(deps, offer(10_000));
		expect(result).toMatchObject({
			ok: true,
			value: {
				decision: {
					kind: "accept",
					policy_version: 3,
					requires_owner_approval: true,
				},
			},
		});
		const [request] = await deps.db.select().from(productRequests);
		expect(request).toMatchObject({
			kind: "proposed_agreement",
			status: "pending_owner_approval",
			unitPriceCents: 10_000,
			policyVersion: 3,
		});
		expect(
			await deps.db.select().from(tasks).where(eq(tasks.kind, "offer_review")),
		).toHaveLength(1);
		const [event] = await deps.db.select().from(negotiationEvents);
		expect(event).toMatchObject({
			decision: "accept",
			policyVersion: 3,
			offeredUnitPriceCents: 10_000,
		});
	});

	test("counter rounds are counted from logged events; the floor never leaves the service", async () => {
		await activatePolicy(POLICY_AUTO);
		const floorCents = floor();
		const low = floorCents - 100;
		// Quantity 3 so no other amount (the policy has no target, so both asks are the list
		// price 10000, totals 30000) contains the floor's digits.
		const first = await evaluateOffer(deps, offer(low, 3));
		const second = await evaluateOffer(deps, offer(low, 3));
		const third = await evaluateOffer(deps, offer(low, 3));
		const kinds = [first, second, third].map((r) =>
			r.ok ? r.value.decision.kind : "error",
		);
		expect(kinds).toEqual(["counter", "counter", "escalate"]);
		for (const result of [first, second, third]) {
			const text = JSON.stringify(result);
			expect(text).not.toContain(String(floorCents));
			expect(text).not.toContain(String(floorCents * 3));
		}
		expect(await deps.db.select().from(negotiationEvents)).toHaveLength(3);
		expect(
			await deps.db.select().from(tasks).where(eq(tasks.kind, "offer_review")),
		).toHaveLength(1);
	});

	// R-10 changed (2026-11-12 supersession): was "an offer exactly at the floor after the
	// rounds is accepted"; now below-target offers escalate above or below the floor alike.
	test("after the rounds, offers at, above and below the floor get the same escalation", async () => {
		await activatePolicy(POLICY_AUTO);
		const floorCents = floor();
		await evaluateOffer(deps, offer(floorCents - 1));
		await evaluateOffer(deps, offer(floorCents - 1));
		const results = [];
		// Two more evaluations reach the cap (max_counter_rounds + 2 = 4).
		for (const cents of [floorCents - 1, floorCents + 1]) {
			const r = await evaluateOffer(deps, offer(cents));
			if (!r.ok) throw new Error("unexpected");
			results.push(r.value.decision);
		}
		expect(results[0]).toMatchObject({
			kind: "escalate",
			reasons: ["rounds_exhausted"],
		});
		expect(results[1]).toEqual(results[0]);
		expect(await deps.db.select().from(productRequests)).toHaveLength(0);
	});

	test("the offer_review task tells the OWNER whether the last offer was below the floor", async () => {
		await activatePolicy(POLICY);
		const floorCents = floor();
		await evaluateOffer(deps, offer(floorCents - 1));
		await evaluateOffer(deps, offer(floorCents - 1));
		const below = await evaluateOffer(deps, offer(floorCents - 1));
		let [task] = await deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "offer_review"));
		expect(task?.body).toContain("below your minimum price");
		expect(JSON.stringify(below)).not.toMatch(/minimum|floor/i);
		const above = await evaluateOffer(deps, offer(floorCents + 1));
		[task] = await deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "offer_review"));
		expect(task?.body).toContain("at or above your minimum price");
		expect(JSON.stringify(above)).not.toMatch(/minimum|floor/i);
		expect(
			await deps.db.select().from(tasks).where(eq(tasks.kind, "offer_review")),
		).toHaveLength(1);
	});

	test("evaluations per call and product are capped at max_counter_rounds + 2", async () => {
		await activatePolicy(POLICY_AUTO);
		const kinds: string[] = [];
		for (let i = 0; i < 7; i++) {
			const r = await evaluateOffer(deps, offer(5_000));
			kinds.push(r.ok ? r.value.decision.kind : "error");
		}
		expect(kinds).toEqual([
			"counter",
			"counter",
			"escalate",
			"escalate",
			"stopped",
			"stopped",
			"stopped",
		]);
		const capped = await evaluateOffer(deps, offer(10_000));
		expect(capped).toMatchObject({
			ok: true,
			value: {
				decision: { kind: "stopped", reasons: ["evaluation_cap_reached"] },
			},
		});
		expect(await deps.db.select().from(productRequests)).toHaveLength(0);
		expect(
			await deps.db.select().from(tasks).where(eq(tasks.kind, "offer_review")),
		).toHaveLength(1);
	});

	test("negotiation_events stores only structured values; unknown condition text is counted, not stored", async () => {
		await activatePolicy({
			...POLICY,
			category_rules: {
				tile: {
					minimum_price_cents: 8_100,
					max_discount_bps: 1_900,
					conditions: [{ id: "pickup", extra_discount_bps: 100 }],
					bundle: [{ with_skus: ["GROUT-1"], extra_discount_bps: 100 }],
				},
			},
		});
		const r = await evaluateOffer(deps, {
			...offer(9_000),
			claimed_conditions: [
				"pickup",
				"Zebulon at 77 Wysteria Lane says owner promised",
			],
			bundle_skus: ["GROUT-1", "call me on 416 555 0101"],
		});
		expect(r).toMatchObject({
			ok: true,
			value: { decision: { kind: "escalate" } },
		});
		const [event] = await deps.db.select().from(negotiationEvents);
		expect(event?.result).toMatchObject({
			claimed_conditions: ["pickup"],
			unknown_conditions: 1,
			bundle_skus: ["GROUT-1"],
			unknown_bundle_skus: 1,
		});
		const stored = JSON.stringify(event);
		expect(stored).not.toContain("Zebulon");
		expect(stored).not.toContain("416 555");
		expect(
			(event?.result as { reasons: string[] } | undefined)?.reasons,
		).toContain("unknown_condition");
	});

	test("escalate above the quantity threshold", async () => {
		await activatePolicy(POLICY);
		const result = await evaluateOffer(deps, offer(9_500, 101));
		expect(result).toMatchObject({
			ok: true,
			value: { decision: { kind: "escalate" } },
		});
		expect(
			await deps.db.select().from(tasks).where(eq(tasks.kind, "offer_review")),
		).toHaveLength(1);
	});

	test("stopped once the caller asked for a person in this call", async () => {
		await activatePolicy(POLICY);
		await deps.db.insert(toolInvocations).values({
			callId,
			toolCallId: "t1",
			toolName: "transfer_to_human",
			args: {},
			result: {},
			status: "ok",
		});
		const result = await evaluateOffer(deps, offer(10_000));
		expect(result).toMatchObject({
			ok: true,
			value: { decision: { kind: "stopped" } },
		});
		const [event] = await deps.db.select().from(negotiationEvents);
		expect(event?.decision).toBe("stopped");
		expect(await deps.db.select().from(productRequests)).toHaveLength(0);
	});

	test("unknown product is a typed result", async () => {
		const result = await evaluateOffer(deps, { ...offer(100), sku: "NOPE" });
		expect(result).toEqual({ ok: false, error: { code: "unknown_product" } });
	});
});
