import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";

const address = (value: string) => () =>
	parseBusinessConfig({ website: { address: value } });

describe("website section", () => {
	test("states nothing by default", () => {
		expect(parseBusinessConfig({}).website).toEqual({
			services: [],
			areas: [],
			contact: {},
			booking_link_days: 7,
			calendar_details: "first_name_and_area",
		});
	});
	test.each([
		"https://www.example.com",
		"https://example.com:8443",
		"http://127.0.0.1:4330",
	])("%s is an address", (value) => {
		expect(address(value)).not.toThrow();
	});
	test.each([
		"http://example.com",
		"https://example.com/path",
		"https://example.com/",
		"https://user@example.com",
		"http://localhost:1",
		"javascript:alert(1)",
	])("%s is not", (value) => {
		expect(address(value)).toThrow(/website.address/);
	});
	test("unknown keys and a bad phone number are refused", () => {
		expect(() => parseBusinessConfig({ website: { logo: "x" } })).toThrow();
		expect(() =>
			parseBusinessConfig({ website: { contact: { phone_e164: "416" } } }),
		).toThrow(/phone_e164/);
	});
});
