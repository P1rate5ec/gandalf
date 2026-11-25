import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";
import { statesMoney } from "../../../src/domain/automations/run/templates.js";
import { createBookingLinks } from "../../../src/services/website/booking_links.js";

const KEY = "k".repeat(32);
const config = parseBusinessConfig({
	website: { address: "https://northline.example", booking_link_days: 3 },
});
const links = createBookingLinks(config, KEY);
if (links === undefined) throw new Error("links");
const FROM = new Date("2030-01-07T15:00:30Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(FROM.getTime() + days * DAY);
const tokenOf = (link: string | undefined) => link?.split("/b/")[1] ?? "";

describe("booking links", () => {
	test("a link is the same each time, reads back, and ends when it says", () => {
		const id = randomUUID();
		const link = links.linkFor("call", id, FROM);
		expect(link).toMatch(/^https:\/\/northline\.example\/b\/c1[a-z2-7]{58}$/);
		expect(links.linkFor("call", id, FROM)).toBe(link);
		expect(links.read(tokenOf(link), at(2.99))).toEqual({
			kind: "call",
			source_id: id,
		});
		expect(links.read(tokenOf(link), at(3.01))).toBeUndefined();
	});
	test("no changed token and no other key or kind is accepted", () => {
		const token = tokenOf(links.linkFor("inquiry", randomUUID(), FROM));
		for (let i = 0; i < token.length; i++) {
			const swapped = token[i] === "a" ? "b" : "a";
			expect(
				links.read(token.slice(0, i) + swapped + token.slice(i + 1), FROM),
			).toBeUndefined();
		}
		for (const bad of [
			"",
			token.toUpperCase(),
			`${token}a`,
			token.replace("i1", "c1"),
			"../admin",
			token.slice(0, -1),
		])
			expect(links.read(bad, FROM)).toBeUndefined();
		expect(
			createBookingLinks(config, "z".repeat(32))?.read(token, FROM),
		).toBeUndefined();
	});
	test("no address or no key: no links", () => {
		expect(createBookingLinks(config, undefined)).toBeUndefined();
		expect(createBookingLinks(parseBusinessConfig({}), KEY)).toBeUndefined();
		expect(links.linkFor("call", "not-an-id", FROM)).toBeUndefined();
	});
	test("a link never reads as money in a message", () => {
		for (let i = 0; i < 500; i++)
			expect(statesMoney(links.linkFor("call", randomUUID(), FROM) ?? "")).toBe(
				false,
			);
	});
});
