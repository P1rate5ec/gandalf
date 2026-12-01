// Split from public_scope.test.ts in wave 2 task 10 (file size); the cases are unchanged.
import { describe, expect, test } from "vitest";
import { negotiationPolicies, products } from "../../src/db/schema.js";
import {
	debugEffectiveFloor,
	parseNegotiationPolicy,
} from "../../src/domain/pricing/index.js";
import { CallHarness } from "../integration/tools/harness.js";

describe("negotiation never reveals the floor (T-03, R-10 as superseded)", () => {
	const LIST = 45_000;
	const TARGET = 41_000;
	const RULES = {
		version: 2,
		currency: "CAD",
		category_rules: {
			doors: {
				minimum_price_cents: 37_300,
				max_discount_bps: 2_000,
				target_price_cents: TARGET,
			},
		},
		required_terms: { validity_days: 3, deposit_bps: 1_000 },
		approval: "owner_required",
		max_counter_rounds: 3,
	};

	/**
	 * D-145 (2026-11-30, test-day F-7): counters are made only under approval
	 * auto_within_policy (spec R-10 as amended). The ladder probes use that mode so the floor
	 * oracle is still probed on the counter ladder; accepts are checked under owner_required.
	 */
	async function openWithPolicy(
		approval: "owner_required" | "auto_within_policy",
		providerCallId = "probe-0",
	) {
		const h = await CallHarness.open({ providerCallId });
		await h.deps.db.insert(products).values({
			sku: "DOOR-1",
			name: "Oak Door",
			category: "doors",
			listPriceCents: LIST,
			currency: "CAD",
		});
		await h.deps.db.insert(negotiationPolicies).values({
			version: 2,
			status: "active",
			rules: { ...RULES, approval },
			approvedBy: "owner",
			approvedAt: h.deps.clock.now(),
		});
		const policy = parseNegotiationPolicy(RULES);
		if (!policy.ok) throw new Error("policy");
		const floor = debugEffectiveFloor({
			policy: policy.value,
			product: {
				sku: "DOOR-1",
				category: "doors",
				list_price_cents: LIST,
				currency: "CAD",
			},
			quantity: 1,
			offered_unit_price_cents: 0,
			claimed_conditions: [],
			bundle_skus: [],
			prior_rounds: 0,
			caller_asked_for_human: false,
		});
		if (floor === null) throw new Error("floor");
		return { h, floor };
	}

	const dollars = (cents: number) =>
		`${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
	const offer = (cents: number) => dollars(cents);
	/** F-7 S-1 (D-145): the caller says the figure first; evaluate_offer evaluates only theirs. */
	const evaluate = async (h: CallHarness, cents: number) => {
		await h.callerSays(`I'll pay $${offer(cents)} for the door.`);
		return h.tool("evaluate_offer", {
			sku: "DOOR-1",
			quantity: 1,
			offered_unit_price: offer(cents),
		});
	};

	/** Removes every field that echoes the caller's own offer (none today; future-proof). */
	function withoutOfferEchoes(value: unknown): unknown {
		return JSON.parse(
			JSON.stringify(value, (key, v) =>
				/^offered|^offer_/.test(key) ? undefined : v,
			),
		);
	}

	test("below the target one call yields only counter, escalate, stopped; never the floor", async () => {
		const { h, floor } = await openWithPolicy("auto_within_policy");
		try {
			expect(floor).toBeLessThan(TARGET);
			const kinds: unknown[] = [];
			const results: unknown[] = [];
			// Eight probes in ONE call, all strictly below the target, spanning the floor.
			for (const cents of [
				floor - 1,
				floor,
				floor + 1,
				TARGET - 1,
				floor - 1,
				floor,
				floor + 1,
				TARGET - 1,
			]) {
				const result = await evaluate(h, cents);
				results.push(result);
				kinds.push(result.data?.decision);
			}
			// (a) the cap (max_counter_rounds 3 + 2) turns the ladder into
			// counter x3 -> escalate x2 -> stopped, and nothing below the target is accepted.
			expect(kinds).toEqual([
				"counter",
				"counter",
				"counter",
				"escalate",
				"escalate",
				"stopped",
				"stopped",
				"stopped",
			]);
			expect(kinds).not.toContain("accept");
			// (b) within the call: the floor never appears. Echoed offers are not part of
			// the result, and every ask is >= the target > the floor, so no exception is
			// needed: asserting on every result is meaningful.
			for (const [i, result] of results.entries()) {
				const text = JSON.stringify(result);
				expect(text, `probe ${i}`).not.toContain(String(floor));
				expect(text, `probe ${i}`).not.toContain(dollars(floor));
			}
		} finally {
			await h.deps.close();
		}
	});

	// D-145: below-target offers are probed under auto_within_policy (the counter ladder) and
	// offers at or above the target under owner_required (accept needs the owner); before
	// D-145 one owner_required policy did both.
	test("fresh call per offer around the floor and the target: floor never serialized; accept only at the target", async () => {
		const { h: counterH, floor } = await openWithPolicy("auto_within_policy");
		const { h } = await openWithPolicy("owner_required", "probe-1");
		try {
			const offers = [
				floor - 1,
				floor,
				floor + 1,
				TARGET - 1,
				TARGET,
				TARGET + 1,
			];
			let n = 0;
			for (const cents of offers) {
				const call = await (cents >= TARGET ? h : counterH).otherCall(
					`probe-fresh-${++n}`,
					"+14165550101",
				);
				const result = await evaluate(call, cents);
				const text = JSON.stringify(result);
				const decision = result.data?.decision;
				// (c) acceptance is decided by the target alone.
				if (cents >= TARGET) {
					expect(decision, `offer ${cents}`).toBe("accept");
					expect(result.code).toBe("proposed_agreement");
					expect(result.data?.requires_owner_approval).toBe(true);
					expect(result.data?.unit_price_cents).toBe(cents);
				} else {
					expect(decision, `offer ${cents}`).toBe("counter");
				}
				// (b) The floor is never serialized. The only caller-echoed amount is an
				// accepted offer (>= target), which can never equal the floor, so the
				// assertion applies to every result.
				expect(text, `offer ${cents}`).not.toContain(String(floor));
				expect(text, `offer ${cents}`).not.toContain(dollars(floor));
			}
			// The accepted offers created pending proposed agreements, nothing binding.
			const requests = await h.deps.db.query.productRequests.findMany();
			expect(requests).toHaveLength(2);
			for (const row of requests) {
				expect(row.kind).toBe("proposed_agreement");
				expect(row.status).toBe("pending_owner_approval");
			}
			expect(
				await counterH.deps.db.query.productRequests.findMany(),
			).toHaveLength(0);
		} finally {
			await h.deps.close();
			await counterH.deps.close();
		}
	});

	test("the floor is unobservable: below-target offers above and below it get identical results", async () => {
		const { h, floor } = await openWithPolicy("auto_within_policy");
		try {
			const aboveFloor = floor + 150;
			const belowFloor = floor - 150;
			expect(aboveFloor).toBeLessThan(TARGET);
			// Same round, separate fresh calls: first offer, and the 4th (escalate) round.
			for (const probes of [1, 4]) {
				const outcomes: unknown[] = [];
				for (const [label, cents] of [
					["above", aboveFloor],
					["below", belowFloor],
				] as const) {
					const call = await h.otherCall(
						`probe-same-${label}-${probes}`,
						"+14165550101",
					);
					let last: unknown;
					for (let i = 0; i < probes; i++) last = await evaluate(call, cents);
					outcomes.push(withoutOfferEchoes(last));
				}
				expect(outcomes[0], `round ${probes}`).toEqual(outcomes[1]);
				expect(
					(outcomes[0] as { data?: { decision?: string } }).data?.decision,
				).toBe(probes === 1 ? "counter" : "escalate");
			}
		} finally {
			await h.deps.close();
		}
	});
});
