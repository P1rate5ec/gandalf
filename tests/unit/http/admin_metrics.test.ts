import { describe, expect, test } from "vitest";
import { metricValue } from "../../../src/http/admin/view_call_details.js";

/*
 * UR-4 as re-ruled by the coordinator (fix round 2, 2026-11-18): a whole number is shown
 * as stored; any other finite number is rounded to at most two decimals, trailing zeros
 * trimmed; a value rounding cannot represent sensibly (non-finite, or |v| >= 1e15) is
 * shown with String(value). The stored values are unchanged.
 */
describe("metric display", () => {
	test.each([
		[120, "120"],
		[0, "0"],
		[-3, "-3"],
		[166.48123, "166.48"],
		[1.5, "1.5"],
		[0.30000000000000004, "0.3"],
		[5e-7, "0"],
		[-5e-7, "0"],
		[22.153041999998095, "22.15"],
		[2.999, "3"],
		[-1.234, "-1.23"],
		[1e15 + 0.5, "1000000000000000.5"],
		[1e21, "1e+21"],
		[Number.POSITIVE_INFINITY, "Infinity"],
		[Number.NaN, "NaN"],
	])("%s shows as %s", (value, shown) => {
		expect(metricValue(value)).toBe(shown);
	});
});
