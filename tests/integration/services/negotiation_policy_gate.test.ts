import { eq } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import { negotiationPolicies, products } from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import { evaluateOffer } from "../../../src/services/negotiation.js";
import { auditRows, createTestDeps, START, type TestDeps } from "./support.js";

let deps: TestDeps;
let call_id: string;

/** The rule of the first unit test: the q>=2 break takes the target to 8500 < 8600. */
const GAP_RULE = {
	target_price_cents: 9_000,
	minimum_price_cents: 8_600,
	quantity_breaks: [
		{ min_quantity: 2, extra_discount_bps: 500 },
		{ min_quantity: 10, extra_discount_bps: 100 },
	],
};

type ProductRow = typeof products.$inferInsert;

async function seed(
	rule: Record<string, unknown>,
	extraProducts: ProductRow[] = [],
): Promise<void> {
	deps = await createTestDeps();
	await deps.db.insert(products).values([
		{
			sku: "DOOR-1",
			name: "Oak Door",
			category: "doors",
			listPriceCents: 10_000,
			currency: "CAD",
		},
		...extraProducts,
	]);
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: "gate-1",
		from_e164: "+14165550101",
		to_e164: null,
		is_simulated: true,
	});
	call_id = call.id;
	await deps.db.insert(negotiationPolicies).values({
		version: 1,
		status: "active",
		approvedBy: "owner",
		approvedAt: START,
		rules: {
			version: 1,
			currency: "CAD",
			default_rule: rule,
			required_terms: { validity_days: 7 },
			approval: "owner_required",
		},
	});
}

afterEach(async () => {
	await deps.close();
});

/**
 * What a below-target offer gets while the owner_required policy is ACTIVE (not disabled by
 * the gate). D-145 (2026-11-30, test-day F-7): no counter price under owner_required (was
 * `{ kind: "counter" }`); the offer is an owner decision with no price.
 */
const ACTIVE_OWNER_REQUIRED = {
	kind: "escalate",
	policy_version: 1,
	reasons: ["offer_below_target", "owner_decides"],
	requires_owner_approval: true,
	speakable: { allowed_amounts_cents: [], allowed_percent_bps: [] },
};

const offer = (q: number) => ({
	call_id,
	sku: "DOOR-1",
	quantity: q,
	offered_unit_price_cents: 100,
	claimed_conditions: [] as string[],
	bundle_skus: [] as string[],
});

test("a policy with a below-floor combination is no policy, at every quantity", async () => {
	await seed(GAP_RULE);
	for (const q of [1, 2, 10])
		expect(await evaluateOffer(deps, offer(q))).toMatchObject({
			ok: true,
			value: {
				decision: { kind: "disabled", reasons: ["no_active_policy"] },
			},
		});
	const audits = await auditRows(deps.db, "negotiation_policy_invalid");
	expect(audits).toHaveLength(3);
	expect(audits[0]?.data).toEqual({
		version: 1,
		problem: "catalog_check_failed",
		issue_codes: ["target_below_floor"],
		issue_count: 1,
	});
});

test("catalog drift disables an active policy", async () => {
	// rule { target_discount_bps: 1_000, minimum_price_cents: 8_600 }: list 10000 -> target 9000, valid.
	await seed({ target_discount_bps: 1_000, minimum_price_cents: 8_600 });
	expect(await evaluateOffer(deps, offer(1))).toMatchObject({
		ok: true,
		value: { decision: ACTIVE_OWNER_REQUIRED },
	});
	await deps.db
		.update(products)
		.set({ listPriceCents: 9_500 })
		.where(eq(products.sku, "DOOR-1")); // target 8550 < 8600
	expect(await evaluateOffer(deps, offer(1))).toMatchObject({
		ok: true,
		value: {
			decision: { kind: "disabled", reasons: ["no_active_policy"] },
		},
	});
	expect(
		(await auditRows(deps.db, "negotiation_policy_invalid"))[0]?.data,
	).toMatchObject({ problem: "catalog_check_failed" });
});

test("a valid policy with concessions still negotiates; inactive products are not checked", async () => {
	// DOOR-OLD would be target 6885 < 8000 if it were checked; it is inactive.
	await seed(
		{
			target_discount_bps: 1_000,
			minimum_price_cents: 8_000,
			conditions: [{ id: "pickup", extra_discount_bps: 500 }],
		},
		[
			{
				sku: "DOOR-OLD",
				name: "Old Door",
				category: "doors",
				listPriceCents: 8_100,
				currency: "CAD",
				isActive: false,
			},
		],
	);
	expect(
		await evaluateOffer(deps, { ...offer(1), claimed_conditions: ["pickup"] }),
	).toMatchObject({ ok: true, value: { decision: ACTIVE_OWNER_REQUIRED } });
});

test("a floor above one product's list price disables that product only", async () => {
	await seed({ minimum_price_cents: 9_000, max_discount_bps: 1_000 }, [
		{
			sku: "CHEAP-1",
			name: "Cheap Door",
			category: "doors",
			listPriceCents: 5_000,
			currency: "CAD",
		},
	]);
	expect(
		await evaluateOffer(deps, { ...offer(1), sku: "CHEAP-1" }),
	).toMatchObject({
		value: {
			decision: { kind: "disabled", reasons: ["policy_floor_above_list"] },
		},
	});
	expect(await evaluateOffer(deps, offer(1))).toMatchObject({
		value: { decision: ACTIVE_OWNER_REQUIRED },
	});
});

test("a policy over a list limit is no policy", async () => {
	// rules with 7 conditions -> audit problem "invalid_rules" (existing path), decision disabled
	await seed({
		max_discount_bps: 1_000,
		conditions: Array.from({ length: 7 }, (_, i) => ({
			id: `c${i}`,
			extra_discount_bps: 0,
		})),
	});
	expect(await evaluateOffer(deps, offer(1))).toMatchObject({
		ok: true,
		value: {
			decision: { kind: "disabled", reasons: ["no_active_policy"] },
		},
	});
	const audits = await auditRows(deps.db, "negotiation_policy_invalid");
	expect(audits).toHaveLength(1);
	expect(audits[0]?.data).toMatchObject({ problem: "invalid_rules" });
});
