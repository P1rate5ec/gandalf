// O-6 part 2 (T-10): spend caps per caller number and per day are configuration.
import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";

describe("limits.max_calls_per_number_per_day / max_calls_per_day", () => {
	test("defaults are 20 calls per number and 500 calls per day", () => {
		const config = parseBusinessConfig({});
		expect(config.limits.max_calls_per_number_per_day).toBe(20);
		expect(config.limits.max_calls_per_day).toBe(500);
	});
	test("both can be lowered to 1", () => {
		const config = parseBusinessConfig({
			limits: { max_calls_per_number_per_day: 1, max_calls_per_day: 1 },
		});
		expect(config.limits.max_calls_per_number_per_day).toBe(1);
		expect(config.limits.max_calls_per_day).toBe(1);
	});
	test.each([0, -1, 1.5, "10"])("rejects %s", (bad) => {
		expect(() =>
			parseBusinessConfig({ limits: { max_calls_per_number_per_day: bad } }),
		).toThrow();
		expect(() =>
			parseBusinessConfig({ limits: { max_calls_per_day: bad } }),
		).toThrow();
	});
});
