// Lane leadintake (D-187): the service-area check and the trip fee. Every place is made up.
import { describe, expect, test } from "vitest";
import {
	loadBusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { tripFeeFor } from "../../../src/domain/pricing/index.js";
import {
	checkServiceArea,
	type ServiceArea,
} from "../../../src/domain/service_area/index.js";

const area = (over: Partial<ServiceArea> = {}): ServiceArea => ({
	zones: [
		{ id: "core", postal_prefixes: ["L4N", "L4M"], towns: ["Barrie"] },
		{
			id: "far",
			postal_prefixes: ["L9"],
			towns: ["Wasaga Beach", "St. Paul's"],
			trip_fee: { amount_cents: 4500, currency: "CAD" },
		},
	],
	outside_when_unlisted: false,
	...over,
});

describe("inside, outside, unknown", () => {
	test("nothing configured is unknown, whatever is asked", () => {
		expect(checkServiceArea(undefined, { postal_code: "L4N 2B7" })).toEqual({
			status: "unknown",
			reason: "not_configured",
		});
		expect(
			checkServiceArea(
				{ zones: [], outside_when_unlisted: true },
				{ town: "Barrie" },
			),
		).toEqual({ status: "unknown", reason: "not_configured" });
		// The shipped configuration has no area: the receptionist can only say unknown.
		const shipped = loadBusinessConfig().service_area;
		expect(shipped.zones).toEqual([]);
		expect(checkServiceArea(shipped, { postal_code: "L4N 2B7" }).status).toBe(
			"unknown",
		);
	});

	test.each([
		[{ postal_code: "l4n 2b7" }, "core", "postal_code"],
		[{ postal_code: "L9Z1B2" }, "far", "postal_code"],
		[{ town: "  barrie " }, "core", "town"],
		[{ town: "St Pauls" }, "far", "town"],
		[{ address: "12 Maple Court, Barrie, ON L4N 2B7" }, "core", "postal_code"],
		[{ address: "40 Tamarack Lane, Wasaga Beach" }, "far", "town"],
		// The postal code is the more exact of the two.
		[{ postal_code: "L9Z 1B2", town: "Barrie" }, "far", "postal_code"],
	] as const)("%j is inside %s", (place, zone, matched) => {
		const got = checkServiceArea(area(), place);
		expect(got).toMatchObject({ status: "inside", matched });
		expect(got.status === "inside" && got.zone.id).toBe(zone);
	});

	test("a place not listed is unknown unless the owner said the list is the whole area", () => {
		for (const place of [{ postal_code: "M5V 2T6" }, { town: "Toronto" }]) {
			expect(checkServiceArea(area(), place)).toEqual({
				status: "unknown",
				reason: "not_listed",
			});
			expect(
				checkServiceArea(area({ outside_when_unlisted: true }), place),
			).toEqual({ status: "outside" });
		}
	});

	test("outside is never said about a kind of place the zones do not list", () => {
		const townsOnly: ServiceArea = {
			zones: [{ id: "core", postal_prefixes: [], towns: ["Barrie"] }],
			outside_when_unlisted: true,
		};
		expect(checkServiceArea(townsOnly, { postal_code: "M5V 2T6" })).toEqual({
			status: "unknown",
			reason: "not_listed",
		});
	});

	test("nothing usable given is unknown: a street alone, a word that is no town of ours in an address", () => {
		for (const place of [
			{},
			{ address: "12345 Main Street" },
			{ postal_code: "L" },
		])
			expect(
				checkServiceArea(area({ outside_when_unlisted: true }), place),
			).toEqual({ status: "unknown", reason: "no_place_given" });
	});

	test("Barrie Street in another town is a known weakness: a town named in an address counts", () => {
		expect(
			checkServiceArea(area(), { address: "5 Barrie Street, Toronto" }).status,
		).toBe("inside");
	});
});

describe("the trip fee is stated only when configured, by the pricing domain", () => {
	const tax = (mode: "unknown" | "included" | "added") => ({ tax: { mode } });
	test("no fee configured: not stated", () => {
		expect(tripFeeFor(undefined, tax("unknown"))).toEqual({
			status: "not_stated",
		});
	});

	test("a configured fee is said in minor units' own words, with tax only as configured", () => {
		const fee = { amount_cents: 4500, currency: "CAD" };
		expect(tripFeeFor(fee, tax("unknown"), "CAD")).toEqual({
			status: "stated",
			amount_cents: 4500,
			currency: "CAD",
			tax: "unknown",
			words: "A trip fee of $45.00 applies for that area.",
		});
		expect(tripFeeFor(fee, tax("added"))).toMatchObject({
			words: "A trip fee of $45.00 applies for that area, plus tax.",
		});
		expect(tripFeeFor(fee, tax("included"))).toMatchObject({
			words: "A trip fee of $45.00 applies for that area, tax included.",
		});
		expect(
			tripFeeFor({ amount_cents: 0, currency: "CAD" }, tax("added")),
		).toMatchObject({ words: "There is no trip fee for that area." });
	});

	test.each([
		[{ amount_cents: 45.5, currency: "CAD" }, undefined],
		[{ amount_cents: -1, currency: "CAD" }, undefined],
		[{ amount_cents: Number.MAX_SAFE_INTEGER, currency: "CAD" }, undefined],
		[{ amount_cents: 4500, currency: "cad" }, undefined],
		[{ amount_cents: 4500, currency: "USD" }, "CAD"],
	])("%j is refused (fail closed)", (fee, currency) => {
		expect(tripFeeFor(fee, tax("unknown"), currency)).toEqual({
			status: "not_stated",
		});
	});
});

describe("configuration", () => {
	test("a zone's fee must be in the business currency, and zone ids are used once", () => {
		expect(() =>
			parseBusinessConfig({
				locale: { currency: "CAD" },
				service_area: {
					zones: [
						{ id: "a", trip_fee: { amount_cents: 100, currency: "USD" } },
						{ id: "a" },
					],
				},
			}),
		).toThrow(/trip_fee\.currency: is USD[\s\S]*zones\.1\.id: is used/);
	});

	test("defaults: no zones, not complete, no senders; spam screening on with its placeholders", () => {
		const config = parseBusinessConfig({});
		expect(config.service_area).toEqual({
			zones: [],
			outside_when_unlisted: false,
		});
		expect(config.lead_intake).toEqual({ senders: {} });
		expect(config.spam).toEqual({
			screening: true,
			phrases: [],
			repeat_calls: 3,
			repeat_window_hours: 24,
		});
	});

	test("senders are domains or whole addresses, of a known source", () => {
		expect(
			parseBusinessConfig({
				lead_intake: { senders: { website_form: ["Forms@Birchline.example"] } },
			}).lead_intake.senders,
		).toEqual({ website_form: ["forms@birchline.example"] });
		expect(() =>
			parseBusinessConfig({
				lead_intake: { senders: { yelp: ["not a domain"] } },
			}),
		).toThrow(/must be a domain/);
		expect(() =>
			parseBusinessConfig({
				lead_intake: { senders: { craigslist: ["x.com"] } },
			}),
		).toThrow();
	});
});
