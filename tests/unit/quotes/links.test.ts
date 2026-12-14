import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	createEstimateLinks,
	linkUntil,
} from "../../../src/services/quotes/links.js";
import { createBookingLinks } from "../../../src/services/website/booking_links.js";

const SECRET = "a-test-only-link-key-of-forty-characters!";
const CONFIG = parseBusinessConfig({
	business: { name: "Example Build Co" },
	website: { address: "https://example.test", estimate_link_days: 30 },
});
const ID = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const NOW = new Date("2030-01-10T12:00:00Z");
const UNTIL = new Date("2030-02-01T00:00:00Z");

const links = () => {
	const made = createEstimateLinks(CONFIG, SECRET);
	if (made === undefined) throw new Error("no links");
	return made;
};
const tokenOf = (link: string | undefined) => {
	if (link === undefined) throw new Error("no link");
	return link.slice(link.lastIndexOf("/") + 1);
};

describe("estimate links (D-166)", () => {
	test("a link names one version of one estimate, on the site's address", () => {
		const link = links().linkFor(ID, 3, UNTIL);
		expect(link).toMatch(/^https:\/\/example\.test\/e\/e1[a-z2-7]{64}$/);
		expect(links().read(tokenOf(link), NOW)).toEqual({
			estimate_id: ID,
			version: 3,
		});
	});

	test("the same version always has the same link (no clock, no randomness)", () => {
		expect(links().linkFor(ID, 3, UNTIL)).toBe(links().linkFor(ID, 3, UNTIL));
		expect(links().linkFor(ID, 4, UNTIL)).not.toBe(
			links().linkFor(ID, 3, UNTIL),
		);
	});

	test("every changed character is refused", () => {
		const token = tokenOf(links().linkFor(ID, 1, UNTIL));
		for (let i = 2; i < token.length; i++) {
			const swapped = token[i] === "a" ? "b" : "a";
			const altered = `${token.slice(0, i)}${swapped}${token.slice(i + 1)}`;
			expect(links().read(altered, NOW), `position ${i}`).toBeUndefined();
		}
		expect(links().read(`${token}a`, NOW)).toBeUndefined();
		expect(links().read(token.slice(0, -1), NOW)).toBeUndefined();
		expect(links().read(token.toUpperCase(), NOW)).toBeUndefined();
	});

	test("a link stops working after its time", () => {
		const token = tokenOf(links().linkFor(ID, 1, UNTIL));
		expect(links().read(token, new Date(UNTIL.getTime() - 60_000))).toEqual({
			estimate_id: ID,
			version: 1,
		});
		expect(
			links().read(token, new Date(UNTIL.getTime() + 60_000)),
		).toBeUndefined();
	});

	test("another key, or a booking token, is not an estimate token", () => {
		const token = tokenOf(links().linkFor(ID, 1, UNTIL));
		const other = createEstimateLinks(CONFIG, `${SECRET}x`);
		expect(other?.read(token, NOW)).toBeUndefined();
		const booking = createBookingLinks(
			parseBusinessConfig({
				business: { name: "Example Build Co" },
				website: { address: "https://example.test" },
			}),
			SECRET,
		)?.linkFor("call", ID, NOW);
		expect(links().read(tokenOf(booking), NOW)).toBeUndefined();
	});

	test("no address or no key: no links at all (fail closed)", () => {
		expect(createEstimateLinks(CONFIG, undefined)).toBeUndefined();
		expect(createEstimateLinks(CONFIG, "")).toBeUndefined();
		expect(
			createEstimateLinks(
				parseBusinessConfig({ business: { name: "X" } }),
				SECRET,
			),
		).toBeUndefined();
	});

	test("nonsense ids and versions write no link", () => {
		expect(links().linkFor("not-a-uuid", 1, UNTIL)).toBeUndefined();
		expect(links().linkFor(ID, 0, UNTIL)).toBeUndefined();
		expect(links().linkFor(ID, 1.5, UNTIL)).toBeUndefined();
	});

	test("an address hash is keyed, stable and never the address", () => {
		const h = links().hashAddress("203.0.113.7");
		expect(h).toMatch(/^[0-9a-f]{64}$/);
		expect(h).toBe(links().hashAddress("203.0.113.7"));
		expect(h).not.toBe(links().hashAddress("203.0.113.8"));
		expect(
			createEstimateLinks(CONFIG, `${SECRET}x`)?.hashAddress("203.0.113.7"),
		).not.toBe(h);
	});

	test("a link lasts its days, or to the estimate's last day if that is sooner", () => {
		const made = new Date("2030-01-01T00:00:00Z");
		expect(linkUntil(CONFIG, made, null)).toEqual(
			new Date("2030-01-31T00:00:00Z"),
		);
		expect(linkUntil(CONFIG, made, new Date("2030-01-05T00:00:00Z"))).toEqual(
			new Date("2030-01-05T00:00:00Z"),
		);
	});
});
