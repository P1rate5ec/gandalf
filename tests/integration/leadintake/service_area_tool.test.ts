// Lane leadintake (D-187, FL-406): the receptionist's check_service_area says inside, outside or
// unknown from configuration alone; a trip fee is said only when one is configured, by the server.
import { afterEach, describe, expect, test } from "vitest";
import { SCHEDULING_CONFIG } from "../services/support.js";
import { CallHarness } from "../tools/harness.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

const AREA = {
	zones: [
		{
			id: "near",
			label: "Near",
			postal_prefixes: ["L4N", "L4M"],
			towns: ["Barrie"],
		},
		{
			id: "far",
			postal_prefixes: ["L3V"],
			towns: ["Orillia"],
			trip_fee: { amount_cents: 7500, currency: "CAD" },
		},
	],
};

const open = (service_area?: unknown) =>
	CallHarness.open({
		config: {
			...SCHEDULING_CONFIG,
			...(service_area === undefined ? {} : { service_area }),
		},
	});

describe("check_service_area", () => {
	test("with no area configured every place is unknown and someone follows up", async () => {
		h = await open();
		const got = await h.tool("check_service_area", {
			place_kind: "postal_code",
			place: "L4N 2B7",
		});
		expect(got).toMatchObject({
			status: "unknown",
			code: "not_configured",
			data: { area: "unknown" },
		});
		expect(got.speak).toMatch(/follow up/);
	});

	test("inside by postal code, with no fee when none is configured", async () => {
		h = await open(AREA);
		const got = await h.tool("check_service_area", {
			place_kind: "postal_code",
			place: "l4n2b7",
		});
		expect(got).toMatchObject({
			status: "ok",
			data: { area: "inside", zone: "Near", trip_fee: "not_stated" },
		});
		expect(got.speak).toBe("Yes, that is in the area we serve.");
	});

	test("inside by town, and the configured trip fee is said through pricing", async () => {
		h = await open(AREA);
		const got = await h.tool("check_service_area", {
			place_kind: "address",
			place: "88 Linden Row, Orillia",
		});
		expect(got).toMatchObject({
			status: "ok",
			data: { area: "inside", zone: "far", trip_fee: "stated" },
		});
		expect(got.speak).toMatch(
			/^Yes, that is in the area we serve\. A trip fee of .*75/,
		);
	});

	test("a place not listed is unknown unless the owner said the list is the whole area", async () => {
		h = await open(AREA);
		expect(
			await h.tool("check_service_area", {
				place_kind: "postal_code",
				place: "M5V 1A1",
			}),
		).toMatchObject({ status: "unknown", code: "not_listed" });
		await h.deps.close();
		h = await open({ ...AREA, outside_when_unlisted: true });
		const got = await h.tool("check_service_area", {
			place_kind: "postal_code",
			place: "M5V 1A1",
		});
		expect(got).toMatchObject({ status: "ok", data: { area: "outside" } });
		expect(got.speak).toMatch(/outside the area we serve/);
	});

	test("nothing to check is refused as a bad call, never answered", async () => {
		h = await open(AREA);
		for (const input of [
			{},
			{ place_kind: "postal_code" },
			{ place_kind: "postal_code", place: "L4" },
			{ place_kind: "town", place: "   " },
			{ postal_code: "L4N 2B7" },
		]) {
			const got = await h.tool("check_service_area", input);
			expect(got.status).not.toBe("ok");
			expect(got.data?.area).toBeUndefined();
		}
	});
});
