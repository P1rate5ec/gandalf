import { describe, expect, test } from "vitest";
import {
	evaluatePurchase,
	parseBuyingLimits,
} from "../../../src/domain/pricing/index.js";

const RULES = {
	currency: "CAD",
	categories: {
		furniture: {
			maximum_unit_minor: 5000,
			opening_bps: 6000,
			maximum_quantity: 4,
		},
	},
};
const limits = { version: 2, rules: RULES } as const;
const ask = (over = {}) =>
	evaluatePurchase({
		limits,
		category: "furniture",
		quantity: 1,
		asking_unit_minor: 4000,
		currency: "CAD",
		...over,
	});

describe("buying limits", () => {
	test("are whole minor units per category, closed, and never empty", () => {
		expect(parseBuyingLimits(RULES).ok).toBe(true);
		for (const bad of [
			{},
			{ ...RULES, currency: "cad" },
			{ ...RULES, categories: {} },
			{ ...RULES, extra: 1 },
			{
				currency: "CAD",
				categories: {
					f: {
						maximum_unit_minor: 1.5,
						opening_bps: 5000,
						maximum_quantity: 1,
					},
				},
			},
			{
				currency: "CAD",
				categories: {
					f: {
						maximum_unit_minor: 100,
						opening_bps: 10001,
						maximum_quantity: 1,
					},
				},
			},
			{
				currency: "CAD",
				categories: {
					f: {
						maximum_unit_minor: 100,
						opening_bps: 5000,
						maximum_quantity: 0,
					},
				},
			},
		])
			expect(parseBuyingLimits(bad).ok, JSON.stringify(bad)).toBe(false);
	});
});

describe("an asking price", () => {
	test("is not judged without active limits, a category in them, a price or the same currency", () => {
		expect(ask({ limits: null })).toEqual({
			decision: "not_judged",
			reason: "no_active_limits",
			version: null,
			counter_unit_minor: null,
		});
		expect(ask({ category: null })).toMatchObject({
			decision: "not_judged",
			reason: "category_unknown",
		});
		expect(ask({ category: "boats" })).toMatchObject({
			decision: "not_judged",
			reason: "category_without_limit",
		});
		expect(ask({ asking_unit_minor: null })).toMatchObject({
			decision: "not_judged",
			reason: "no_asking_price",
		});
		expect(ask({ currency: "USD" })).toMatchObject({
			decision: "not_judged",
			reason: "other_currency",
		});
		expect(ask({ quantity: null })).toMatchObject({
			decision: "not_judged",
			reason: "quantity_unknown",
		});
	});

	test("at or below the opening share is within the limit; between is countered at the opening; above is countered or over", () => {
		expect(ask({ asking_unit_minor: 3000 })).toEqual({
			decision: "within_limit",
			reason: "at_or_below_opening",
			version: 2,
			counter_unit_minor: null,
		});
		expect(ask({ asking_unit_minor: 4000 })).toEqual({
			decision: "counter",
			reason: "within_maximum",
			version: 2,
			counter_unit_minor: 3000,
		});
		expect(ask({ asking_unit_minor: 9000 })).toEqual({
			decision: "counter",
			reason: "above_maximum",
			version: 2,
			counter_unit_minor: 3000,
		});
		expect(ask({ quantity: 5 })).toMatchObject({
			decision: "over_limit",
			reason: "too_many",
			counter_unit_minor: null,
		});
	});

	test("a counter never reaches the asking price or the maximum, and rounds down", () => {
		expect(
			evaluatePurchase({
				limits: {
					version: 1,
					rules: {
						currency: "CAD",
						categories: {
							furniture: {
								maximum_unit_minor: 99,
								opening_bps: 5050,
								maximum_quantity: 1,
							},
						},
					},
				},
				category: "Furniture",
				quantity: 1,
				asking_unit_minor: 80,
				currency: "CAD",
			}).counter_unit_minor,
		).toBe(49);
	});
});
