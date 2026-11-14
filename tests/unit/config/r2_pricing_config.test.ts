// r2-money-leads $2 (CORE-5) and $3 (CORE-10), configuration half: every fee carries an
// ISO-4217 currency; a configuration that can only produce pricing_misconfigured is refused at
// load, and the error names the path and the allowed values.
import { describe, expect, test } from "vitest";
import {
	ConfigError,
	loadBusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";

const FEE = {
	id: "delivery",
	label: "Delivery fee",
	amount_cents: 2_500,
	applies_to: "order",
	currency: "CAD",
};

const withFee = (fee: Record<string, unknown>, extra: object = {}) => ({
	...extra,
	pricing: { fees: [fee] },
});

describe("$2 a fee has a currency", () => {
	test("a fee without currency fails validation at pricing.fees.0.currency", () => {
		const { currency: _omitted, ...noCurrency } = FEE;
		const parse = () => parseBusinessConfig(withFee(noCurrency));
		expect(parse).toThrow(ConfigError);
		expect(parse).toThrow(/pricing\.fees\.0\.currency/);
	});

	test("a fee with an ISO-4217 currency is accepted and keeps it", () => {
		const config = parseBusinessConfig(withFee(FEE));
		expect(config.pricing.fees).toEqual([FEE]);
	});

	test.each(["cad", "CA", "CADX", "", "C4D"])(
		"a fee currency not written like CAD (%j) fails at its path",
		(currency) => {
			const parse = () => parseBusinessConfig(withFee({ ...FEE, currency }));
			expect(parse).toThrow(ConfigError);
			expect(parse).toThrow(/pricing\.fees\.0\.currency/);
		},
	);

	test("a fee in a currency other than the business currency fails at load, naming both", () => {
		const parse = () =>
			parseBusinessConfig(
				withFee({ ...FEE, currency: "USD" }, { locale: { currency: "CAD" } }),
			);
		expect(parse).toThrow(ConfigError);
		expect(parse).toThrow(/pricing\.fees\.0\.currency/);
		expect(parse).toThrow(/USD/);
		expect(parse).toThrow(/CAD/);
	});

	test("guard: a fee in the business currency is accepted", () => {
		const config = parseBusinessConfig(
			withFee(FEE, { locale: { currency: "CAD" } }),
		);
		expect(config.pricing.fees[0]?.currency).toBe("CAD");
	});

	test("guard: the shipped configuration loads", () => {
		expect(() => loadBusinessConfig()).not.toThrow();
	});
});

describe("RM-1 all configured fees share one currency, even with locale.currency unset", () => {
	const fees = (...currencies: string[]) => ({
		pricing: {
			fees: currencies.map((currency, index) => ({
				...FEE,
				id: `fee_${index}`,
				currency,
			})),
		},
	});

	test("a second fee in another currency fails at its path, naming both codes", () => {
		const parse = () => parseBusinessConfig(fees("CAD", "USD"));
		expect(parse).toThrow(ConfigError);
		expect(parse).toThrow(/pricing\.fees\.1\.currency/);
		expect(parse).toThrow(/USD/);
		expect(parse).toThrow(/CAD/);
	});

	test("the path named is the first fee that differs", () => {
		const parse = () => parseBusinessConfig(fees("CAD", "CAD", "EUR"));
		expect(parse).toThrow(/pricing\.fees\.2\.currency/);
		expect(parse).not.toThrow(/pricing\.fees\.1\.currency/);
		expect(parse).toThrow(/EUR/);
	});

	test("guard: fees that all share one currency load with locale.currency unset", () => {
		const config = parseBusinessConfig(fees("USD", "USD", "USD"));
		expect(config.pricing.fees.map((f) => f.currency)).toEqual([
			"USD",
			"USD",
			"USD",
		]);
	});
});

describe("$3 a configuration that can only misprice is refused at load", () => {
	test("tax.mode added with no rate fails at pricing.tax.rate_bps and names the allowed range", () => {
		const parse = () =>
			parseBusinessConfig({ pricing: { tax: { mode: "added" } } });
		expect(parse).toThrow(ConfigError);
		expect(parse).toThrow(/pricing\.tax\.rate_bps/);
		expect(parse).toThrow(/0\D+10[,_ ]?000/);
	});

	test("guard: tax added with a rate, and tax included or unknown without one, are accepted", () => {
		expect(
			parseBusinessConfig({
				pricing: { tax: { mode: "added", rate_bps: 1300 } },
			}).pricing.tax,
		).toEqual({ mode: "added", rate_bps: 1300 });
		expect(
			parseBusinessConfig({ pricing: { tax: { mode: "included" } } }).pricing
				.tax,
		).toEqual({ mode: "included" });
		expect(parseBusinessConfig({}).pricing.tax).toEqual({ mode: "unknown" });
	});

	test.each(["per_item", "Order", "units", "products", "all", ""])(
		"applies_to %j fails at its path and lists order and unit",
		(applies_to) => {
			const parse = () => parseBusinessConfig(withFee({ ...FEE, applies_to }));
			expect(parse).toThrow(ConfigError);
			expect(parse).toThrow(/pricing\.fees\.0\.applies_to/);
			expect(parse).toThrow(/"order"/);
			expect(parse).toThrow(/"unit"/);
		},
	);

	test.each(["order", "unit"] as const)(
		"applies_to %j is accepted",
		(applies_to) => {
			expect(
				parseBusinessConfig(withFee({ ...FEE, applies_to })).pricing.fees[0]
					?.applies_to,
			).toBe(applies_to);
		},
	);

	test("a fee above the money limit fails at pricing.fees.0.amount_cents", () => {
		const parse = () =>
			parseBusinessConfig(withFee({ ...FEE, amount_cents: 2_147_483_648 }));
		expect(parse).toThrow(ConfigError);
		expect(parse).toThrow(/pricing\.fees\.0\.amount_cents/);
	});

	test("guard: a fee exactly at the money limit is accepted", () => {
		expect(
			parseBusinessConfig(withFee({ ...FEE, amount_cents: 2_147_483_647 }))
				.pricing.fees[0]?.amount_cents,
		).toBe(2_147_483_647);
	});
});
