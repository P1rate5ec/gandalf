// td-fix round 2, F-3 (independent review 2026-11-30, MINOR 4): get_business_info finds a topic's
// fee by `id === topic`, so with two fees of one id only the first is ever said; the schema let
// that through. Frozen: the business file is refused when two fees share an id, naming the second
// fee's id path and the id (fail closed at load, not a silent pick at call time). Distinct ids
// are still accepted.
import { describe, expect, test } from "vitest";
import {
	ConfigError,
	parseBusinessConfig,
} from "../../../src/config/business.js";

const FEE = {
	id: "delivery",
	label: "Delivery fee",
	amount_cents: 4_500,
	applies_to: "order",
	currency: "CAD",
};

const withFees = (fees: object[]) => ({
	locale: { currency: "CAD" },
	pricing: { fees },
});

describe("F-3 r2: fee ids are unique in the business file", () => {
	test("two fees with one id are refused at the second fee's id", () => {
		const parse = () =>
			parseBusinessConfig(
				withFees([
					FEE,
					{ ...FEE, label: "Rush delivery fee", amount_cents: 9_000 },
				]),
			);
		expect(parse).toThrow(ConfigError);
		expect(parse).toThrow(/pricing\.fees\.1\.id/);
		expect(parse).toThrow(/delivery/);
	});

	test("a duplicate after other fees is refused at its own index", () => {
		const parse = () =>
			parseBusinessConfig(
				withFees([
					FEE,
					{ ...FEE, id: "disposal", label: "Disposal fee" },
					{ ...FEE, label: "Delivery again" },
				]),
			);
		expect(parse).toThrow(ConfigError);
		expect(parse).toThrow(/pricing\.fees\.2\.id/);
	});

	test("control: distinct ids are accepted", () => {
		const config = parseBusinessConfig(
			withFees([FEE, { ...FEE, id: "disposal", label: "Disposal fee" }]),
		);
		expect(config.pricing.fees.map((f) => f.id)).toEqual([
			"delivery",
			"disposal",
		]);
	});
});
