// P6b-1 fix round 1, MAJOR (R-10: no spoken price that was never stored; invariant 4). bf972a3
// treats evaluate_offer, repeated with no new caller turn, as the earlier evaluation repeated when
// only the decision KIND matches: it decides again with the current policy and list price and, if
// the kind is the same, returns that new decision without storing it (and, for an accept, the id of
// the agreement stored earlier). If the active policy version, the list price, the total or the
// concessions changed in between, the caller hears a price no stored event holds, and an accept
// points at an agreement whose price and terms are not the ones spoken.
//
// Pinned here: such a repeat is a fresh evaluation (a new stored negotiation event, counted as a
// fresh one would be); what the tool returns (and the caller hears) is in the stored events; an
// accept returns a product_request_id whose stored price and terms equal the decision. Nit: with
// the clock frozen, two agreements share createdAt and the repeat returns the latest by event
// order. All amounts are integer minor units (CAD cents). Fictional data: example skus.
import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	negotiationEvents,
	negotiationPolicies,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import { evaluateOffer } from "../../../src/services/negotiation.js";
import type { ToolResult } from "../../../src/tools/registry.js";
import { CallHarness } from "./harness.js";

const TILE = {
	sku: "TILE-07",
	name: "Harbour Tile",
	category: "tile",
	listPriceCents: 10_000,
	currency: "CAD",
	quantityOnHand: 40,
};

/** Version 3: target is list (no target discount), two counter rounds. */
const POLICY_V3 = {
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

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

async function negotiating(): Promise<CallHarness> {
	h = await CallHarness.open();
	await h.deps.db.insert(products).values(TILE);
	await h.deps.db.insert(negotiationPolicies).values({
		version: 3,
		status: "active",
		rules: POLICY_V3,
		approvedBy: "owner",
		approvedAt: h.deps.clock.now(),
	});
	return h;
}

/** The owner replaces the active policy with another approved version, mid-call. */
async function activate(
	c: CallHarness,
	rules: { version: number; [key: string]: unknown },
) {
	await c.deps.db
		.update(negotiationPolicies)
		.set({ status: "retired" })
		.where(eq(negotiationPolicies.status, "active"));
	await c.deps.db.insert(negotiationPolicies).values({
		version: rules.version,
		status: "active",
		rules,
		approvedBy: "owner",
		approvedAt: c.deps.clock.now(),
	});
}

async function setListPrice(c: CallHarness, cents: number) {
	await c.deps.db
		.update(products)
		.set({ listPriceCents: cents })
		.where(eq(products.sku, TILE.sku));
}

const offer = (price: string, quantity = 2) => ({
	sku: TILE.sku,
	quantity,
	offered_unit_price: price,
});

async function eventsOf(c: CallHarness) {
	return c.deps.db
		.select()
		.from(negotiationEvents)
		.where(eq(negotiationEvents.callId, c.callId))
		.orderBy(asc(negotiationEvents.id));
}

async function agreementsOf(c: CallHarness) {
	return c.deps.db
		.select()
		.from(productRequests)
		.where(eq(productRequests.callId, c.callId));
}

type Stored = { unit_price_cents?: unknown; total_cents?: unknown };

/** Every amount the tool gave the model to speak is held by a stored event of this call. */
async function expectSpokenIsStored(c: CallHarness, result: ToolResult) {
	const data = result.data as {
		unit_price_cents?: number;
		total_cents?: number;
	};
	const stored = (await eventsOf(c)).map((e) => e.result as Stored);
	expect(
		stored.map((s) => [s.unit_price_cents, s.total_cents]),
		"a stored event holds the spoken unit price and total",
	).toContainEqual([data.unit_price_cents, data.total_cents]);
}

describe("evaluate_offer repeated with no new caller turn after the facts changed", () => {
	test("the list price changed: the repeated counter is a fresh, stored evaluation counted as round two", async () => {
		const c = await negotiating();
		await c.callerSays("would you take fifty each");
		const first = await c.tool("evaluate_offer", offer("50"), "tc-offer-1");
		expect(first).toMatchObject({
			status: "ok",
			code: "counter",
			data: { unit_price_cents: 10_000, total_cents: 20_000 },
		});

		// The owner reprices the tile; the model then regenerates its turn (no new caller words).
		await setListPrice(c, 12_000);
		const again = await c.tool("evaluate_offer", offer("50"), "tc-offer-2");
		expect(again).toMatchObject({ status: "ok", code: "counter" });

		const events = await eventsOf(c);
		expect(
			events,
			"the changed repeat is stored as its own event",
		).toHaveLength(2);
		const latest = events[1]?.result as Stored & { reasons?: unknown };
		expect(latest.reasons, "counted as a fresh evaluation would be").toEqual([
			"counter_round_2",
		]);
		expect(again.data).toMatchObject({
			unit_price_cents: latest.unit_price_cents,
			total_cents: latest.total_cents,
		});
		await expectSpokenIsStored(c, again);
	});

	test("the active policy version changed: the repeated counter is a fresh, stored evaluation under the new version", async () => {
		const c = await negotiating();
		await c.callerSays("would you take fifty each");
		const first = await c.tool("evaluate_offer", offer("50"), "tc-offer-1");
		expect(first).toMatchObject({ status: "ok", code: "counter" });

		// Version 4: a 10% target discount and three counter rounds.
		await activate(c, {
			...POLICY_V3,
			version: 4,
			category_rules: {
				tile: {
					minimum_price_cents: 8_100,
					max_discount_bps: 1_900,
					target_discount_bps: 1_000,
				},
			},
			max_counter_rounds: 3,
		});
		const again = await c.tool("evaluate_offer", offer("50"), "tc-offer-2");
		expect(again).toMatchObject({ status: "ok", code: "counter" });

		const events = await eventsOf(c);
		expect(
			events,
			"the changed repeat is stored as its own event",
		).toHaveLength(2);
		expect(events[1]?.policyVersion).toBe(4);
		// Round two of version 4's ladder: 10_000 - floor(1_000 * 2 / 3) = 9_334 each.
		expect(again.data).toMatchObject({
			unit_price_cents: 9_334,
			total_cents: 18_668,
		});
		await expectSpokenIsStored(c, again);
	});

	test("the list price changed under an accept: the repeat stores a new agreement, and the spoken price is a stored one", async () => {
		const c = await negotiating();
		await c.callerSays("I'll pay the full hundred each");
		const first = await c.tool("evaluate_offer", offer("100"), "tc-offer-1");
		expect(first).toMatchObject({
			status: "ok",
			code: "proposed_agreement",
			data: { unit_price_cents: 10_000, total_cents: 20_000 },
		});

		// The tile is marked down to 90.00: the same offer is now above list (D-026: accept at list).
		await setListPrice(c, 9_000);
		const again = await c.tool("evaluate_offer", offer("100"), "tc-offer-2");
		expect(again).toMatchObject({ status: "ok", code: "proposed_agreement" });
		const data = again.data as {
			unit_price_cents: number;
			total_cents: number;
		};

		await expectSpokenIsStored(c, again);
		const agreed = (await agreementsOf(c)).map((a) => [
			a.unitPriceCents,
			(a.terms as { total_cents?: unknown }).total_cents,
		]);
		expect(
			agreed,
			"an agreement holds the spoken price and total",
		).toContainEqual([data.unit_price_cents, data.total_cents]);
	});

	test("service: an accept repeat after the list price changed returns an agreement whose stored price and terms are the decision's", async () => {
		const c = await negotiating();
		await c.callerSays("I'll pay the full hundred each");
		const input = {
			call_id: c.callId,
			sku: TILE.sku,
			quantity: 2,
			offered_unit_price_cents: 10_000,
			claimed_conditions: [],
			bundle_skus: [],
			once_per_caller_turn: true as const,
		};
		const first = await evaluateOffer(c.deps, input);
		expect(first.ok && first.value.decision.kind).toBe("accept");

		await setListPrice(c, 9_000);
		const again = await evaluateOffer(c.deps, input);
		if (!again.ok) throw new Error("the repeat failed");
		const { decision, product_request_id } = again.value;
		expect(decision.kind).toBe("accept");
		expect(product_request_id).toBeDefined();
		const [row] = await c.deps.db
			.select()
			.from(productRequests)
			.where(eq(productRequests.id, product_request_id as string));
		expect({
			unit_price_cents: row?.unitPriceCents,
			total_cents: ((row?.terms ?? {}) as { total_cents?: unknown })
				.total_cents,
			required_terms: ((row?.terms ?? {}) as { required_terms?: unknown })
				.required_terms,
		}).toEqual({
			unit_price_cents: decision.unit_price_cents,
			total_cents: decision.total_cents,
			required_terms: decision.required_terms,
		});
	});

	test("service: the policy version and concessions changed under an accept: the returned agreement stores the new version and concessions", async () => {
		const c = await negotiating();
		await c.callerSays("I'll pay the full hundred each");
		const input = {
			call_id: c.callId,
			sku: TILE.sku,
			quantity: 2,
			offered_unit_price_cents: 10_000,
			claimed_conditions: [],
			bundle_skus: [],
			once_per_caller_turn: true as const,
		};
		const first = await evaluateOffer(c.deps, input);
		expect(first.ok && first.value.decision.kind).toBe("accept");

		// Version 4 adds a 5% break from two units: same unit price, new concessions and version.
		await activate(c, {
			...POLICY_V3,
			version: 4,
			category_rules: {
				tile: {
					minimum_price_cents: 8_100,
					max_discount_bps: 1_900,
					quantity_breaks: [{ min_quantity: 2, extra_discount_bps: 500 }],
				},
			},
		});
		const again = await evaluateOffer(c.deps, input);
		if (!again.ok) throw new Error("the repeat failed");
		const { decision, product_request_id } = again.value;
		expect(decision.kind).toBe("accept");
		expect(decision.policy_version).toBe(4);
		expect(decision.concessions.length).toBeGreaterThan(0);
		const [row] = await c.deps.db
			.select()
			.from(productRequests)
			.where(eq(productRequests.id, product_request_id as string));
		expect({
			policy_version: row?.policyVersion,
			unit_price_cents: row?.unitPriceCents,
			concessions: ((row?.terms ?? {}) as { concessions?: unknown })
				.concessions,
		}).toEqual({
			policy_version: decision.policy_version,
			unit_price_cents: decision.unit_price_cents,
			concessions: decision.concessions,
		});
		const events = await eventsOf(c);
		expect(events.map((e) => e.policyVersion)).toEqual([3, 4]);
	});
});

describe("nit: the latest agreement under a frozen clock", () => {
	test("two agreements share createdAt: the repeat of the second returns the second (latest by event order)", async () => {
		const c = await negotiating();
		const input = (quantity: number) => ({
			call_id: c.callId,
			sku: TILE.sku,
			quantity,
			offered_unit_price_cents: 10_000,
			claimed_conditions: [],
			bundle_skus: [],
			once_per_caller_turn: true as const,
		});
		await c.callerSays("two at the full hundred");
		const two = await evaluateOffer(c.deps, input(2));
		await c.callerSays("make that three at the full hundred");
		const three = await evaluateOffer(c.deps, input(3));
		if (!two.ok || !three.ok) throw new Error("an evaluation failed");
		expect(two.value.product_request_id).not.toBe(
			three.value.product_request_id,
		);
		const rows = await agreementsOf(c);
		expect(
			new Set(rows.map((r) => r.createdAt.getTime())).size,
			"setup: the frozen clock gives both agreements one createdAt",
		).toBe(1);

		// A regenerated turn repeats the three-unit offer: same caller turn, same facts.
		for (let i = 0; i < 5; i++) {
			const again = await evaluateOffer(c.deps, input(3));
			if (!again.ok) throw new Error("the repeat failed");
			expect(again.value.product_request_id).toBe(
				three.value.product_request_id,
			);
		}
	});
});
