// R-17 extended (T-10): per-call caps on model calls and tool calls are configuration.
import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";

describe("limits.max_model_calls_per_call / max_tool_calls_per_call", () => {
	test("defaults are 120 model calls and 200 tool calls per call", () => {
		const config = parseBusinessConfig({});
		expect(config.limits.max_model_calls_per_call).toBe(120);
		expect(config.limits.max_tool_calls_per_call).toBe(200);
	});
	test("can be lowered", () => {
		const config = parseBusinessConfig({
			limits: { max_model_calls_per_call: 5, max_tool_calls_per_call: 3 },
		});
		expect(config.limits.max_model_calls_per_call).toBe(5);
		expect(config.limits.max_tool_calls_per_call).toBe(3);
	});
	test.each([0, -1, 1.5, "10"])("rejects %s", (bad) => {
		expect(() =>
			parseBusinessConfig({ limits: { max_model_calls_per_call: bad } }),
		).toThrow();
		expect(() =>
			parseBusinessConfig({ limits: { max_tool_calls_per_call: bad } }),
		).toThrow();
	});
});
