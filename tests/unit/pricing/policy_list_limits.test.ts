import { expect, test } from "vitest";
import {
	POLICY_LIST_LIMITS,
	parseNegotiationPolicy,
} from "../../../src/domain/pricing/index.js";

test("the list limits are 6 conditions, 4 breaks, 4 bundles, 4 skus per bundle", () => {
	expect(POLICY_LIST_LIMITS).toEqual({
		conditions: 6,
		quantity_breaks: 4,
		bundle: 4,
		bundle_skus: 4,
	});
});

test.each([
	[
		"conditions",
		{
			max_discount_bps: 1_000,
			conditions: Array.from({ length: 7 }, (_, i) => ({
				id: `c${i}`,
				extra_discount_bps: 0,
			})),
		},
	],
	[
		"quantity_breaks",
		{
			max_discount_bps: 1_000,
			quantity_breaks: [2, 3, 4, 5, 6].map((q) => ({
				min_quantity: q,
				extra_discount_bps: 0,
			})),
		},
	],
	[
		"bundle",
		{
			max_discount_bps: 1_000,
			bundle: [0, 1, 2, 3, 4].map((i) => ({
				with_skus: [`S${i}`],
				extra_discount_bps: 0,
			})),
		},
	],
	[
		"with_skus",
		{
			max_discount_bps: 1_000,
			bundle: [{ with_skus: ["A", "B", "C", "D", "E"], extra_discount_bps: 0 }],
		},
	],
])(
	"one entry over the limit on %s is rejected by the schema",
	(field, rule) => {
		const r = parseNegotiationPolicy({
			version: 1,
			currency: "CAD",
			default_rule: rule,
			required_terms: { validity_days: 7 },
			approval: "owner_required",
		});
		expect(r.ok).toBe(false);
		expect(!r.ok && r.error.issues.some((i) => i.includes(field))).toBe(true);
	},
);

test("exactly at every limit is accepted", () => {
	const r = parseNegotiationPolicy({
		version: 1,
		currency: "CAD",
		required_terms: { validity_days: 7 },
		approval: "owner_required",
		default_rule: {
			max_discount_bps: 1_000,
			conditions: Array.from({ length: 6 }, (_, i) => ({
				id: `c${i}`,
				extra_discount_bps: 0,
			})),
			quantity_breaks: [2, 3, 4, 5].map((q) => ({
				min_quantity: q,
				extra_discount_bps: 0,
			})),
			bundle: [0, 1, 2, 3].map((i) => ({
				with_skus: [`S${i}`, "B", "C", "D"],
				extra_discount_bps: 0,
			})),
		},
	});
	expect(r.ok).toBe(true);
});
