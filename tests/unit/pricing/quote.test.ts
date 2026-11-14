import { describe, expect, test } from "vitest";
import {
	describeQuoteForSpeech,
	formatMoneyForSpeech,
	type Quote,
	quoteProduct,
} from "../../../src/domain/pricing/index.js";

const product = {
	sku: "CP-1",
	name: "Cedar post",
	list_price_cents: 1250,
	currency: "USD",
	quantity_on_hand: 10,
	is_active: true,
};
const noTax = { mode: "unknown" } as const;

function quote(overrides: Partial<Parameters<typeof quoteProduct>[0]> = {}) {
	return quoteProduct({
		product,
		quantity: 3,
		tax: noTax,
		fees: [],
		...overrides,
	});
}
function value(r: ReturnType<typeof quote>): Quote {
	if (!r.ok) throw new Error(`expected ok, got ${r.error.code}`);
	return r.value;
}

describe("quoteProduct: errors", () => {
	test("price_unknown when list price is null", () => {
		const r = quote({ product: { ...product, list_price_cents: null } });
		expect(!r.ok && r.error.code).toBe("price_unknown");
	});
	test.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
		"price_unknown for invalid list price %s",
		(p) => {
			const r = quote({ product: { ...product, list_price_cents: p } });
			expect(!r.ok && r.error.code).toBe("price_unknown");
		},
	);
	test("currency_unknown", () => {
		for (const currency of [null, ""]) {
			const r = quote({ product: { ...product, currency } });
			expect(!r.ok && r.error.code).toBe("currency_unknown");
		}
	});
	test("inactive_product wins over other problems", () => {
		const r = quote({
			product: { ...product, is_active: false, list_price_cents: null },
			quantity: 0,
		});
		expect(!r.ok && r.error.code).toBe("inactive_product");
	});
	test.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
		"invalid_quantity %s",
		(q) => {
			const r = quote({ quantity: q });
			expect(!r.ok && r.error.code).toBe("invalid_quantity");
		},
	);
	test("invalid fee amount", () => {
		for (const amount_cents of [-1, 1.5, Number.NaN]) {
			const r = quote({
				fees: [
					{
						id: "f",
						label: "Fee",
						amount_cents,
						applies_to: "order",
						currency: "USD",
					},
				],
			});
			expect(!r.ok && r.error.code).toBe("invalid_fee");
		}
	});
	test("invalid tax rate when added", () => {
		for (const rate_bps of [undefined, -1, 10_001, 1.5]) {
			const r = quote({
				tax:
					rate_bps === undefined
						? { mode: "added" }
						: { mode: "added", rate_bps },
			});
			expect(!r.ok && r.error.code).toBe("invalid_tax");
		}
	});
	test("overflow is an error, not a wrong number", () => {
		const r = quote({
			// D-026: an in-range unit price whose product with the quantity passes the limit.
			product: { ...product, list_price_cents: 2_147_483_647 },
			quantity: 2,
		});
		expect(!r.ok && r.error.code).toBe("amount_overflow");
	});
});

describe("quoteProduct: arithmetic", () => {
	test("tax unknown: total is null, never guessed", () => {
		const q = value(quote());
		expect(q).toMatchObject({
			sku: "CP-1",
			quantity: 3,
			unit_price_cents: 1250,
			subtotal_cents: 3750,
			total_cents: null,
			tax: { status: "unknown" },
			currency: "USD",
		});
	});
	test("tax included: total is subtotal plus fees", () => {
		const q = value(
			quote({
				tax: { mode: "included" },
				fees: [
					{
						id: "d",
						label: "Delivery fee",
						amount_cents: 2000,
						applies_to: "order",
						currency: "USD",
					},
				],
			}),
		);
		expect(q.tax).toEqual({ status: "included" });
		expect(q.total_cents).toBe(5750);
	});
	test("fees: order fee once, unit fee times quantity, all listed", () => {
		const q = value(
			quote({
				tax: { mode: "included" },
				fees: [
					{
						id: "d",
						label: "Delivery fee",
						amount_cents: 2000,
						applies_to: "order",
						currency: "USD",
					},
					{
						id: "e",
						label: "Eco fee",
						amount_cents: 25,
						applies_to: "unit",
						currency: "USD",
					},
				],
			}),
		);
		expect(q.fees).toEqual([
			{ id: "d", label: "Delivery fee", amount_cents: 2000 },
			{ id: "e", label: "Eco fee", amount_cents: 75 },
		]);
		expect(q.total_cents).toBe(3750 + 2000 + 75);
	});
	test("tax added rounds half up on subtotal plus fees", () => {
		const q = value(
			quote({
				tax: { mode: "added", rate_bps: 825 },
				fees: [
					{
						id: "d",
						label: "Delivery fee",
						amount_cents: 2000,
						applies_to: "order",
						currency: "USD",
					},
				],
			}),
		);
		// base 5750 * 825 / 10000 = 474.375 -> 474
		expect(q.tax).toEqual({
			status: "added",
			rate_bps: 825,
			amount_cents: 474,
		});
		expect(q.total_cents).toBe(5750 + 474);
	});
	test.each([
		[1, 5000, 1], // 0.5 -> rounds up to 1
		[1, 4999, 0],
		[3, 5000, 2], // 1.5 -> 2
	])("tax rounding base=%i rate=%i => %i", (base, rate, expected) => {
		const q = value(
			quote({
				product: { ...product, list_price_cents: base },
				quantity: 1,
				tax: { mode: "added", rate_bps: rate },
			}),
		);
		expect(q.tax).toMatchObject({ amount_cents: expected });
	});
	test("zero rate and free product are valid", () => {
		const q = value(
			quote({
				product: { ...product, list_price_cents: 0 },
				tax: { mode: "added", rate_bps: 0 },
			}),
		);
		expect(q.total_cents).toBe(0);
	});
	// D-026 (r2-money-leads ruling 1): totals are bounded by MAX_AMOUNT_MINOR_UNITS (2^31 - 1).
	// Large values up to the limit are still computed exactly; one minor unit over is refused.
	test.each([
		["exactly the limit (1 x 2^31 - 1)", 1, 2_147_483_647, 2_147_483_647],
		["exactly the limit (2^31 - 1 x 1)", 2_147_483_647, 1, 2_147_483_647],
		["just under the limit (46,340 x 46,340)", 46_340, 46_340, 2_147_395_600],
		["one minor unit under the limit", 1, 2_147_483_646, 2_147_483_646],
	])(
		"large amount up to the limit is exact: %s",
		(_n, unit, quantity, total) => {
			const q = value(
				quote({
					product: { ...product, list_price_cents: unit },
					quantity,
					tax: { mode: "included" },
				}),
			);
			expect(q.subtotal_cents).toBe(total);
			expect(q.total_cents).toBe(total);
		},
	);
	test("one minor unit over the limit (2 x 2^30) is amount_overflow", () => {
		const r = quote({
			product: { ...product, list_price_cents: 2 },
			quantity: 1_073_741_824,
			tax: { mode: "included" },
		});
		expect(!r.ok && r.error.code).toBe("amount_overflow");
	});
	test("facts list every cents amount in the quote", () => {
		const q = value(
			quote({
				tax: { mode: "added", rate_bps: 1000 },
				fees: [
					{
						id: "d",
						label: "Delivery fee",
						amount_cents: 2000,
						applies_to: "order",
						currency: "USD",
					},
				],
			}),
		);
		for (const n of [
			q.unit_price_cents,
			q.subtotal_cents,
			2000,
			q.tax.status === "added" ? q.tax.amount_cents : -1,
			q.total_cents ?? -1,
		]) {
			expect(q.facts).toContain(n);
		}
	});
});

describe("quoteProduct: availability", () => {
	test.each([
		[10, 3, "in_stock"],
		[3, 3, "in_stock"],
		[2, 3, "insufficient_stock"],
		[0, 3, "out_of_stock"],
		[null, 3, "unknown"],
		[-4, 3, "unknown"],
		[1.5, 3, "unknown"],
	] as const)("on hand %s, want %s => %s", (onHand, qty, expected) => {
		const q = value(
			quote({
				product: { ...product, quantity_on_hand: onHand },
				quantity: qty,
			}),
		);
		expect(q.availability).toBe(expected);
	});
});

describe("formatMoneyForSpeech", () => {
	test.each([
		[124950, "USD", "$1,249.50"],
		[120000, "USD", "$1,200.00"],
		[5, "USD", "$0.05"],
		[0, "CAD", "$0.00"],
		[99, "CAD", "$0.99"],
		[100000000, "USD", "$1,000,000.00"],
		[124950, "EUR", "1,249.50 EUR"],
		[1, "gbp", "0.01 GBP"],
		[-500, "USD", "-$5.00"],
	])("%i %s => %s", (cents, currency, expected) => {
		expect(formatMoneyForSpeech(cents, currency)).toBe(expected);
	});
	test("rejects non-integers", () => {
		expect(() => formatMoneyForSpeech(1.5, "USD")).toThrow(RangeError);
	});
});

describe("describeQuoteForSpeech", () => {
	test("tax unknown says so and names unit price, quantity and fees", () => {
		const q = value(
			quote({
				fees: [
					{
						id: "d",
						label: "Delivery fee",
						amount_cents: 2000,
						applies_to: "order",
						currency: "USD",
					},
				],
			}),
		);
		const text = describeQuoteForSpeech(q, product.name);
		expect(text).toContain("$12.50");
		expect(text).toContain("3");
		expect(text).toContain("$37.50");
		expect(text).toContain("delivery fee");
		expect(text).toContain("$20.00");
		expect(text).toContain(
			"plus applicable taxes, which I can't calculate yet",
		);
		expect(text).not.toContain("$57.50");
	});
	test("tax added mentions tax and total; included says included", () => {
		const added = value(quote({ tax: { mode: "added", rate_bps: 1000 } }));
		expect(describeQuoteForSpeech(added, product.name)).toContain("$41.25");
		const inc = value(quote({ tax: { mode: "included" } }));
		expect(describeQuoteForSpeech(inc, product.name)).toMatch(
			/taxes are included/i,
		);
	});
	test("availability is stated without invented numbers", () => {
		const out = value(quote({ product: { ...product, quantity_on_hand: 0 } }));
		expect(describeQuoteForSpeech(out, product.name)).toMatch(/out of stock/i);
		const unk = value(
			quote({ product: { ...product, quantity_on_hand: null } }),
		);
		expect(describeQuoteForSpeech(unk, product.name)).toMatch(/can't confirm/i);
	});
	test("is deterministic and every amount spoken is in facts", () => {
		const q = value(
			quote({
				tax: { mode: "added", rate_bps: 825 },
				fees: [
					{
						id: "d",
						label: "Delivery fee",
						amount_cents: 2000,
						applies_to: "order",
						currency: "USD",
					},
				],
			}),
		);
		const a = describeQuoteForSpeech(q, product.name);
		expect(describeQuoteForSpeech(q, product.name)).toBe(a);
		const amounts = [...a.matchAll(/\$([\d,]+)\.(\d{2})/g)];
		expect(amounts.length).toBeGreaterThan(0);
		for (const m of amounts) {
			const cents = Number(`${m[1]?.replaceAll(",", "")}${m[2]}`);
			expect(q.facts).toContain(cents);
		}
	});
});
