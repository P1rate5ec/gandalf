import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { negotiationPolicies, products } from "../../../src/db/schema.js";
import { activateNegotiationPolicy } from "../../../src/services/owner/negotiation_policy.js";
import { auditRows, createTestDeps, START, type TestDeps } from "./support.js";

let deps: TestDeps;

/** The rule of the first unit test: the q>=2 break takes the target to 8500 < 8600. */
const GAP_RULE = {
	target_price_cents: 9_000,
	minimum_price_cents: 8_600,
	quantity_breaks: [
		{ min_quantity: 2, extra_discount_bps: 500 },
		{ min_quantity: 10, extra_discount_bps: 100 },
	],
};
const VALID_RULE = { max_discount_bps: 1_000 };

const rulesOf = (rule: Record<string, unknown>, version: number) => ({
	version,
	currency: "CAD",
	default_rule: rule,
	required_terms: { validity_days: 7 },
	approval: "owner_required",
});

type PolicyStatus = (typeof negotiationPolicies.$inferInsert)["status"];

async function insertPolicy(
	target: TestDeps,
	version: number,
	rules: unknown,
	status: PolicyStatus = "draft",
): Promise<string> {
	const approved = status !== "draft";
	const [row] = await target.db
		.insert(negotiationPolicies)
		.values({
			version,
			status,
			rules,
			approvedBy: approved ? "owner" : null,
			approvedAt: approved ? START : null,
		})
		.returning({ id: negotiationPolicies.id });
	if (row === undefined) throw new Error("insert failed");
	return row.id;
}

async function rowOf(id: string) {
	const [row] = await deps.db
		.select()
		.from(negotiationPolicies)
		.where(eq(negotiationPolicies.id, id));
	return row;
}

beforeEach(async () => {
	deps = await createTestDeps();
	await deps.db.insert(products).values({
		sku: "DOOR-1",
		name: "Oak Door",
		category: "doors",
		listPriceCents: 10_000,
		currency: "CAD",
	});
});
afterEach(async () => {
	await deps.close();
});

test("refuses a policy with catalog issues and leaves it draft", async () => {
	const id = await insertPolicy(deps, 1, rulesOf(GAP_RULE, 1));
	expect(
		await activateNegotiationPolicy(deps, {
			policy_id: id,
			approved_by: "owner",
		}),
	).toMatchObject({
		ok: false,
		error: {
			code: "catalog_issues",
			issues: [
				expect.objectContaining({ code: "target_below_floor", sku: "DOOR-1" }),
			],
		},
	});
	expect((await rowOf(id))?.status).toBe("draft");
	const audits = await auditRows(
		deps.db,
		"negotiation_policy_activation_refused",
	);
	expect(audits).toHaveLength(1);
	expect(audits[0]?.data).toEqual({
		version: 1,
		code: "catalog_issues",
		issue_count: 1,
	});
});

test("refuses floor_above_list_price at activation", async () => {
	const id = await insertPolicy(
		deps,
		1,
		rulesOf({ minimum_price_cents: 20_000 }, 1),
	);
	expect(
		await activateNegotiationPolicy(deps, {
			policy_id: id,
			approved_by: "owner",
		}),
	).toMatchObject({
		ok: false,
		error: {
			code: "catalog_issues",
			issues: [expect.objectContaining({ code: "floor_above_list_price" })],
		},
	});
});

test("activates a valid draft and retires the active one", async () => {
	const v1 = await insertPolicy(deps, 1, rulesOf(VALID_RULE, 1), "active");
	const v2 = await insertPolicy(deps, 2, rulesOf(VALID_RULE, 2));
	expect(
		await activateNegotiationPolicy(deps, {
			policy_id: v2,
			approved_by: "owner",
		}),
	).toMatchObject({ ok: true, value: { version: 2, retired_version: 1 } });
	expect((await rowOf(v1))?.status).toBe("retired");
	const active = await rowOf(v2);
	expect(active?.status).toBe("active");
	expect(active?.approvedBy).toBe("owner");
	expect(active?.approvedAt).toEqual(START);
	const audits = await auditRows(deps.db, "negotiation_policy_activated");
	expect(audits).toHaveLength(1);
	expect(audits[0]?.data).toEqual({ version: 2, retired_version: 1 });
});

test("refuses unparseable rules and a version mismatch", async () => {
	// Versions are unique per table, so the unparseable row lives in its own database.
	const other = await createTestDeps();
	try {
		const bad = await insertPolicy(other, 2, { version: 2, currency: "cad" });
		expect(
			await activateNegotiationPolicy(other, {
				policy_id: bad,
				approved_by: "owner",
			}),
		).toMatchObject({ ok: false, error: { code: "invalid_policy" } });
	} finally {
		await other.close();
	}
	const mismatch = await insertPolicy(deps, 2, rulesOf(VALID_RULE, 3));
	expect(
		await activateNegotiationPolicy(deps, {
			policy_id: mismatch,
			approved_by: "owner",
		}),
	).toEqual({
		ok: false,
		error: {
			code: "invalid_policy",
			issues: ["version: does not match the row"],
		},
	});
});

test("not_found for an unknown uuid and for a non-uuid string; not_draft for an active row and for a retired row", async () => {
	for (const policy_id of [
		"00000000-0000-4000-8000-000000000000",
		"not-a-uuid",
	])
		expect(
			await activateNegotiationPolicy(deps, {
				policy_id,
				approved_by: "owner",
			}),
		).toEqual({ ok: false, error: { code: "not_found" } });
	const active = await insertPolicy(deps, 1, rulesOf(VALID_RULE, 1), "active");
	const retired = await insertPolicy(
		deps,
		2,
		rulesOf(VALID_RULE, 2),
		"retired",
	);
	for (const policy_id of [active, retired])
		expect(
			await activateNegotiationPolicy(deps, {
				policy_id,
				approved_by: "owner",
			}),
		).toEqual({ ok: false, error: { code: "not_draft" } });
});
