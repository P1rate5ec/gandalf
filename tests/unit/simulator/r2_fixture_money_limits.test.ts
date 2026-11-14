// r2-money-leads RM-3 (D-026): the simulator's fixture schema shares the money and quantity
// limits, so an over-limit seed value is a validation error naming its path, never a driver
// error from the seed insert. Exactly at the limit is accepted.
import { describe, expect, test } from "vitest";
import {
	MAX_AMOUNT_MINOR_UNITS,
	MAX_QUANTITY,
} from "../../../src/domain/pricing/index.js";
import {
	FixtureError,
	parseFixture,
} from "../../../src/simulator/fixture_schema.js";

function fixtureWithProduct(product: Record<string, unknown>) {
	return {
		name: "money_limit_probe",
		description: "A product seeded at or over a limit.",
		covers: ["R-09"],
		setup: {
			products: [{ sku: "P-1", name: "Panel", currency: "CAD", ...product }],
		},
		script: [{ hangup: true }],
	};
}

const FIELDS = [
	["list_price_cents", MAX_AMOUNT_MINOR_UNITS],
	["quantity_on_hand", MAX_QUANTITY],
] as const;

describe("RM-3 fixture seed values share the money and quantity limits", () => {
	test.each(FIELDS)(
		"%s above its limit is refused at its setup.products.0 path",
		(field, limit) => {
			const parse = () =>
				parseFixture(fixtureWithProduct({ [field]: limit + 1 }));
			expect(parse).toThrow(FixtureError);
			expect(parse).toThrow(new RegExp(`setup\\.products\\.0\\.${field}`));
		},
	);

	test.each(FIELDS)(
		"guard: %s exactly at its limit is accepted",
		(field, limit) => {
			const fixture = parseFixture(fixtureWithProduct({ [field]: limit }));
			expect(fixture.setup.products[0]?.[field]).toBe(limit);
		},
	);
});
