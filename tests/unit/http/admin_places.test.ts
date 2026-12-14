import { describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { createFormatter } from "../../../src/http/admin/format.js";
import { html } from "../../../src/http/admin/html.js";
import { page } from "../../../src/http/admin/layout.js";
import { BAR, PLACES, placeOf } from "../../../src/http/admin/places.js";
import { currentPageLinks } from "../../integration/http/page_checks.js";

const clock = new ManualClock(new Date("2030-01-07T15:00:00.000Z"));
const fmt = createFormatter(
	{ locale: { timezone: "America/Toronto" } } as never,
	clock,
);
const at = (active: string, detail = false) =>
	page({ title: "T", active, fmt, body: html`<h1>T</h1>`, detail }).value;
const nav = (body: string, cls: string) =>
	new RegExp(`<nav class="${cls}"[\\s\\S]*?</nav>`).exec(body)?.[0] ?? "";

const OLD = [
	"/",
	"/approvals",
	"/calls",
	"/contacts",
	"/leads",
	"/appointments",
	"/tasks",
	"/products",
	"/offers",
	"/desk",
	"/functions",
	"/follow-ups",
	"/resale",
	"/resale/stock",
	"/resale/inquiries",
	"/resale/buying",
	"/resale/sales",
	"/assistant",
	"/unanswered",
	"/money",
	"/estimates",
	"/jobs",
	"/invoices",
	"/suppliers",
	"/price-book",
	// Routines (D-156), under Assistant.
	"/routines",
	// D-157 (2026-12-13): the owner's connections, under Settings.
	"/connections",
	// D-164 (2026-12-13): setup, under Home.
	"/setup",
	// D-165 (2026-12-13): calls and chats in progress, under Inbox.
	"/live",
	// D-167 (2026-12-13): Google reviews under Home, reports under Money.
	"/reviews",
	"/reports",
];

describe("places (UI-02)", () => {
	test("six places, then Assistant and Settings; the bar is four of them", () => {
		expect(PLACES.map((p) => p.label)).toEqual([
			"Home",
			"Inbox",
			"Schedule",
			"Jobs",
			"Money",
			"Shop",
			"Assistant",
			"Settings",
		]);
		expect(BAR).toEqual(["home", "inbox", "assistant", "jobs"]);
	});

	test("every old list address has exactly one tab", () => {
		expect(PLACES.flatMap((p) => p.tabs.map((t) => t.href)).sort()).toEqual(
			[...OLD, "/settings", "/settings/style"].sort(),
		);
		for (const href of OLD)
			expect(placeOf(href)?.tabs.length).toBeGreaterThan(0);
		expect(placeOf("/nope")).toBeUndefined();
		expect(placeOf("")).toBeUndefined();
	});

	test("Approvals is the second tab of Home (F-04)", () => {
		expect(placeOf("/approvals")?.id).toBe("home");
		expect(PLACES[0]?.tabs[1]).toMatchObject({
			href: "/approvals",
			label: "Approvals",
			about: "What waits for your yes",
		});
	});

	test("a place's own address is one of its tabs, and every tab says what it holds", () => {
		for (const p of PLACES) {
			expect(
				p.tabs.some((t) => t.href === p.href),
				p.id,
			).toBe(true);
			for (const t of p.tabs)
				expect(t.about.length, t.href).toBeGreaterThan(10);
		}
	});
});

describe("the shell", () => {
	test("rail, tabs and bar: each labelled, with the places the design names", () => {
		const body = at("/leads");
		expect(nav(body, "rail")).toContain('aria-label="Places"');
		expect(nav(body, "rail").match(/<a /g)).toHaveLength(8);
		expect(nav(body, "tabs")).toContain('aria-label="In Jobs"');
		expect(nav(body, "bar")).toContain('aria-label="Places"');
		expect(
			[...nav(body, "bar").matchAll(/<span>([^<]+)<\/span><\/a>/g)].map(
				(m) => m[1],
			),
		).toEqual(["Home", "Inbox", "Assistant", "Jobs", "More"]);
		// The bar is the last thing on the page, so the page itself comes first for a keyboard.
		expect(body.indexOf("<footer")).toBeLessThan(
			body.indexOf('<nav class="bar"'),
		);
		expect(body).not.toMatch(/<form|<button|<script/);
	});

	test("a place of one tab has no strip; its rail link is the current page", () => {
		const body = at("/appointments");
		expect(nav(body, "tabs")).toBe("");
		expect(currentPageLinks(body)).toEqual(["/appointments"]);
	});

	test("the place is marked in the rail and the bar; More stands for a place not in the bar", () => {
		const jobs = at("/leads");
		expect(nav(jobs, "rail")).toMatch(/<a href="\/jobs" aria-current="true"/);
		expect(nav(jobs, "bar")).toMatch(/<a href="\/jobs" aria-current="true"/);
		expect(nav(jobs, "bar")).not.toMatch(/<a href="\/more" aria-current/);
		const money = at("/invoices");
		expect(nav(money, "bar")).toMatch(/<a href="\/more" aria-current="true"/);
		expect(currentPageLinks(at("/more"))).toEqual(["/more"]);
	});

	test("a record page marks its place and no page, and leads back to its list", () => {
		const body = at("/contacts", true);
		expect(currentPageLinks(body)).toEqual([]);
		expect(nav(body, "rail")).toMatch(/<a href="\/calls" aria-current="true"/);
		expect(body).toMatch(
			/<header class="topbar">[\s\S]*<a href="\/contacts">[\s\S]*Contacts<\/span><\/a>[\s\S]*<\/header>/,
		);
		expect(at("/contacts")).not.toMatch(/<p class="back">/);
	});

	test("a message page marks nothing", () => {
		expect(at("")).not.toMatch(/<a\b[^>]*aria-current=/);
	});

	test("the footer says the zone and what is known about sending", () => {
		expect(at("/calls")).toContain("Times are in America/Toronto.");
		expect(at("/calls")).toContain("Sending: not known");
		const unset = page({
			title: "T",
			active: "/calls",
			fmt: createFormatter({ locale: {} } as never, clock),
			body: html``,
		}).value;
		expect(unset).toContain("Time zone not set: times are in UTC.");
	});
});
