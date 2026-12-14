import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";

const address = (value: string) => () =>
	parseBusinessConfig({ website: { address: value } });

describe("website section", () => {
	test("states nothing by default", () => {
		expect(parseBusinessConfig({}).website).toEqual({
			limits: {
				forms_per_hour: 6,
				forms_per_hour_everybody: 120,
				form_pages_per_hour: 40,
				form_pages_per_hour_everybody: 2000,
				visit_lookups_per_day: 6,
				visit_lookups_per_day_everybody: 60,
			},
			services: [],
			areas: [],
			contact: {},
			booking_link_days: 7,
			// D-166: how long an estimate's link lasts, never past the estimate's last day.
			estimate_link_days: 30,
			calendar_details: "first_name_and_area",
		});
	});
	test("an estimate's link lasts 1 to 90 days (D-166)", () => {
		expect(
			parseBusinessConfig({ website: { estimate_link_days: 90 } }).website
				.estimate_link_days,
		).toBe(90);
		for (const days of [0, 91, 1.5, "30"])
			expect(() =>
				parseBusinessConfig({ website: { estimate_link_days: days } }),
			).toThrow();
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
