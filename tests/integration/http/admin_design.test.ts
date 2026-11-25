import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	buildAdminApp,
	SECURITY_HEADERS,
} from "../../../src/http/admin/app.js";
import { OFFICE_LIST_PAGES } from "../../../src/http/admin/pages_office.js";
import { STYLESHEET } from "../../../src/http/admin/styles/index.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	activeContentProblems,
	currentPageLinks,
	structureProblems,
	stylesheetOf,
} from "./page_checks.js";
import {
	type AdminFixture,
	buildFixtureLogin,
	createAdminFixture,
	GOOD_AUTH,
} from "./support.js";

/*
 * The guard rails of the pages (2026-11-17, look and shell replaced by UI-02): no active content or external request on any
 * page, one stylesheet, landmarks and headings, designed accessibility details, and the
 * security headers unchanged byte for byte.
 */

let rich: AdminFixture;
let emptyDeps: TestDeps;
let empty: FastifyInstance;

beforeAll(async () => {
	rich = await createAdminFixture({
		locale: { timezone: "America/Toronto", currency: "CAD" },
	});
	emptyDeps = await createTestDeps();
	empty = buildAdminApp({
		services: emptyDeps,
		login: await buildFixtureLogin(),
	});
	await empty.ready();
});
afterAll(async () => {
	await rich.close();
	await empty.close();
	await emptyDeps.close();
});

const get = (app: FastifyInstance, url: string) =>
	app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });

const LIST_PAGES = [
	"/",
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
	...OFFICE_LIST_PAGES.map((p) => p.path),
];
const MESSAGE_PAGES = [
	"/nope",
	"/calls/not-a-uuid",
	"/contacts/00000000-0000-4000-8000-000000000000",
	"/calls?before=yesterday",
];

/** The pages with owner actions. Everything else stays free of controls. */
const FORM_PAGES = [
	"/desk",
	"/functions",
	"/follow-ups",
	"/resale",
	"/resale/stock",
	"/resale/inquiries",
	"/resale/buying",
	"/resale/sales",
	"/unanswered",
	...OFFICE_LIST_PAGES.map((p) => p.path),
];
function pageProblems(url: string, body: string): string[] {
	const problems = activeContentProblems(body);
	if (!FORM_PAGES.includes(url)) return problems;
	return problems.filter(
		(problem) =>
			problem !== "contains <form" &&
			problem !== "contains <button" &&
			(url === "/desk" || problem !== "contains <input") &&
			(url === "/desk" || problem !== "unexpected element <input>") &&
			problem !== "unexpected element <form>" &&
			problem !== "unexpected element <button>",
	);
}

function richPages(): string[] {
	return [
		...LIST_PAGES,
		`/calls/${rich.callId}`,
		`/calls/${rich.simulatedCallId}`,
		`/contacts/${rich.contactId}`,
		...MESSAGE_PAGES,
	];
}

describe("no active content, no external request, one stylesheet", () => {
	test("every page with rich data", async () => {
		for (const url of richPages()) {
			const res = await get(rich.app, url);
			expect(res.headers["content-type"], url).toMatch(/^text\/html/);
			expect(pageProblems(url, res.body), url).toEqual([]);
		}
	});

	test("every page with an empty database", async () => {
		for (const url of [...LIST_PAGES, ...MESSAGE_PAGES]) {
			const res = await get(empty, url);
			expect(pageProblems(url, res.body), url).toEqual([]);
		}
	});

	test("the stylesheet itself loads nothing and names no font file", () => {
		const css = STYLESHEET.toLowerCase();
		for (const needle of ["url(", "@import", "@font-face", "http", "data:"]) {
			expect(css, needle).not.toContain(needle);
		}
	});
});

describe("structure and accessibility", () => {
	test("landmarks, one h1, captions, scoped headers, hidden icons, pills with text", async () => {
		for (const url of richPages()) {
			const res = await get(rich.app, url);
			expect(structureProblems(res.body), url).toEqual([]);
		}
		for (const url of [...LIST_PAGES, ...MESSAGE_PAGES]) {
			const res = await get(empty, url);
			expect(structureProblems(res.body), url).toEqual([]);
		}
	});

	test("each list page marks exactly its own nav item as the current page", async () => {
		for (const url of LIST_PAGES) {
			const res = await get(rich.app, url);
			expect(currentPageLinks(res.body), url).toEqual([url]);
		}
	});

	test("detail pages mark their section, not a page; message pages mark nothing", async () => {
		const call = await get(rich.app, `/calls/${rich.callId}`);
		expect(currentPageLinks(call.body)).toEqual([]);
		expect(call.body).toContain(
			'<a href="/calls" class="nav-item" aria-current="true"',
		);
		const contact = await get(rich.app, `/contacts/${rich.contactId}`);
		expect(contact.body).toContain(
			'<a href="/contacts" class="nav-item" aria-current="true"',
		);
		const missing = await get(rich.app, "/nope");
		expect(missing.body).not.toMatch(/<a\b[^>]*\saria-current=/);
	});

	test("a designed empty state replaces an empty table", async () => {
		const res = await get(empty, "/calls");
		expect(res.body).not.toContain("<table");
		expect(res.body).toContain('class="panel empty"');
		expect(res.body).toContain("No calls yet.");
	});

	test("a skip link leads to the main landmark", async () => {
		const res = await get(rich.app, "/");
		expect(res.body).toContain('<a href="#main" class="skip">');
	});
});

describe("the stylesheet's required rules", () => {
	test("light and dark, visible focus, reduced motion, print, touch sizes, wrapping and isolation", async () => {
		const res = await get(rich.app, "/");
		const css = stylesheetOf(res.body);
		expect(css).toBe(STYLESHEET);
		for (const needle of [
			"color-scheme: light dark",
			":focus-visible",
			"outline: var(--focus-outline-width) solid var(--color-accent)",
			"@media (prefers-reduced-motion: reduce)",
			"@media print",
			"@media (pointer: coarse), (width < 768px)",
			"min-height: var(--spacing-11)",
			"overflow-wrap: anywhere",
			"unicode-bidi: isolate",
		]) {
			expect(css, needle).toContain(needle);
		}
	});

	test("one breakpoint", () => {
		const queries = [...STYLESHEET.matchAll(/@media ([^{]+)\{/g)]
			.map((m) => (m[1] ?? "").trim())
			.filter((q) => /width/.test(q));
		expect(new Set(queries)).toEqual(
			new Set(["(width < 768px)", "(pointer: coarse), (width < 768px)"]),
		);
	});

	test("the focus ring is never taken away without one in its place", () => {
		for (const m of STYLESHEET.matchAll(/([^{}]+)\{[^{}]*outline:\s*none/g))
			expect((m[1] ?? "").trim()).toBe(":focus:not(:focus-visible)");
	});

	test("long words wrap wherever caller text is shown", () => {
		// Blocks of definite width may break anywhere; table cells break only a word
		// longer than their clamped box (admin_tables.test.ts, refinement round 1).
		const rule = /([^{}]+)\{[^{}]*overflow-wrap: anywhere[^{}]*\}/g;
		const selectors = [...STYLESHEET.matchAll(rule)]
			.map((m) => m[1] ?? "")
			.join(",");
		for (const selector of ["dd", ".turn p", ".feed-what", "h1"]) {
			expect(selectors, selector).toContain(selector);
		}
		const cell = /([^{}]+)\{[^{}]*overflow-wrap: break-word[^{}]*\}/g;
		const cells = [...STYLESHEET.matchAll(cell)]
			.map((m) => m[1] ?? "")
			.join(",");
		for (const selector of ["td", ".cell-text"]) {
			expect(cells, selector).toContain(selector);
		}
	});

	test("every animation is switched off under reduced motion", () => {
		const block = STYLESHEET.slice(
			STYLESHEET.indexOf("@media (prefers-reduced-motion: reduce)"),
		);
		expect(block).toContain("animation: none !important");
		expect(block).toContain("transition-duration: 0.001ms !important");
	});
});

describe("security headers", () => {
	test("the header set is byte-identical to the one before the redesign", () => {
		expect(JSON.stringify(SECURITY_HEADERS)).toBe(
			JSON.stringify({
				"content-security-policy":
					"default-src 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
				"permissions-policy": "camera=(), microphone=(), geolocation=()",
				"cross-origin-resource-policy": "same-origin",
				"x-content-type-options": "nosniff",
				"referrer-policy": "no-referrer",
				"cache-control": "no-store",
				"x-frame-options": "DENY",
			}),
		);
	});

	test("every page carries them, signed in or not", async () => {
		for (const url of [...LIST_PAGES, "/nope"]) {
			for (const headers of [{ authorization: GOOD_AUTH }, {}]) {
				const res = await empty.inject({ method: "GET", url, headers });
				for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
					expect(res.headers[name], `${url} ${name}`).toBe(value);
				}
			}
		}
	});
});
