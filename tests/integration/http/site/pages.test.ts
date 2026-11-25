import { describe, expect, test } from "vitest";
import { ManualClock } from "../../../../src/adapters/clock/manual.js";
import { products } from "../../../../src/db/schema.js";
import { buildSiteApp } from "../../../../src/http/site/app.js";
import {
	addressKey,
	SITE_LIMITS,
	SiteLimiter,
} from "../../../../src/http/site/limits.js";
import { SITE_CSS, TOKENS } from "../../../../src/http/site/styles.js";
import { START } from "../../services/support.js";
import {
	GET,
	HOST,
	ORIGIN,
	SITE_CONFIG,
	site,
	Visitor,
} from "./site_support.js";

async function body(app: Awaited<ReturnType<typeof site>>["app"], url: string) {
	const res = await app.inject({ url, headers: GET });
	return { status: res.statusCode, text: res.body, headers: res.headers };
}

const PAGES = ["/", "/services", "/area", "/contact", "/privacy"];

describe("the website's door", () => {
	test("every page carries a strict policy, and no page names another host", async () => {
		const { app } = await site();
		for (const url of PAGES) {
			const { status, text, headers } = await body(app, url);
			expect(status, url).toBe(200);
			const csp = String(headers["content-security-policy"]);
			expect(csp).toContain("default-src 'none'");
			expect(csp).toContain("frame-ancestors 'none'");
			expect(csp).not.toMatch(/unsafe|https?:|\*/);
			expect(headers["x-content-type-options"]).toBe("nosniff");
			expect(text).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\//);
			expect(text).not.toMatch(/ style="|<style|<script>|onclick/);
		}
		expect(SITE_CSS).not.toMatch(/url\(|@import/);
	});
	test("a wrong Host is refused; a cross-site write too, and one that says nothing", async () => {
		const { app } = await site();
		expect(
			(await app.inject({ url: "/", headers: { host: "evil.example" } }))
				.statusCode,
		).toBe(421);
		for (const headers of [
			{ host: HOST, origin: "https://evil.example" },
			{ host: HOST, origin: ORIGIN, "sec-fetch-site": "cross-site" },
			{ host: HOST, origin: "null" },
			{ host: HOST },
		])
			expect(
				(await app.inject({ method: "POST", url: "/estimate", headers }))
					.statusCode,
			).toBe(403);
	});
	test("the configured public address is accepted as Host", async () => {
		const { app } = await site({
			...SITE_CONFIG,
			website: { address: "https://northline.example" },
		});
		const res = await app.inject({
			url: "/",
			headers: { host: "northline.example" },
		});
		expect(res.statusCode).toBe(200);
		expect(res.headers["strict-transport-security"]).toBeDefined();
		expect(res.body).not.toContain("noindex");
	});
	test("it only ever listens on loopback", async () => {
		const { services, photos } = await site();
		const lexicon = { phrases: ["x"], exclusions: [] };
		expect(() =>
			buildSiteApp({ services, photos, lexicon, host: "0.0.0.0:4330" }),
		).toThrow(/loopback/);
	});
	test("pages set no cookie", async () => {
		const { app } = await site();
		for (const url of PAGES)
			expect((await body(app, url)).headers["set-cookie"]).toBeUndefined();
	});
	test("an unknown address is a plain 404", async () => {
		const { app } = await site();
		expect((await body(app, "/wp-login.php")).status).toBe(404);
	});
});

describe("pages say what is configured and nothing else", () => {
	test("a configured business", async () => {
		const { app } = await site({
			...SITE_CONFIG,
			hours: { weekly: [{ day: 1, open: "08:30", close: "17:00" }] },
			topics: {
				services: { answer: "We build stairs <b>and</b> railings." },
				warranty: { answer: "Two years." },
			},
			handoff: { transfer_target_e164: "+12025550123" },
		});
		const home = (await body(app, "/")).text;
		expect(home).toContain("Good stairs, well made.");
		expect(home).toContain("Northline");
		expect(home).toContain("Warranty");
		expect(home).toContain("stairs &lt;b&gt;and&lt;/b&gt; railings");
		expect(home).toContain("(519) 555-0110");
		const area = (await body(app, "/area")).text;
		expect(area).toContain("Guelph");
		expect(area).toContain("8:30 AM to 5 PM");
		expect(area).toMatch(/Sunday<\/th><td>Closed/);
		for (const url of PAGES)
			expect((await body(app, url)).text).not.toContain("555-0123");
	});
	test("an empty business: nothing is shown, linked or made up", async () => {
		const { app } = await site({});
		const home = (await body(app, "/")).text;
		expect(home).not.toMatch(
			/\/services|\/area|\/products|tel:|mailto:|undefined|null/,
		);
		for (const url of ["/services", "/area", "/products"])
			expect((await body(app, url)).status).toBe(404);
		expect((await body(app, "/contact")).text).toContain("Send us a request");
	});
	test("products: only active ones, a price only where there is one, no quantity", async () => {
		const { app, services } = await site();
		const row = (sku: string, extra: object) => ({
			id: services.ids.uuid(),
			sku,
			name: sku,
			createdAt: START,
			updatedAt: START,
			...extra,
		});
		await services.db.insert(products).values([
			row("Newel post", {
				listPriceCents: 123450,
				currency: "CAD",
				quantityOnHand: 371,
			}),
			row("Baluster", { quantityOnHand: 0 }),
			row("Retired tread", {
				isActive: false,
				listPriceCents: 100,
				currency: "CAD",
			}),
		]);
		const { status, text } = await body(app, "/products");
		expect(status).toBe(200);
		expect(text).toContain("$1,234.50");
		expect(text).toContain("Ask for a price");
		expect(text).toContain("Out of stock");
		expect(text).not.toContain("371");
		expect(text).not.toContain("Retired");
		expect(text).not.toMatch(/Tax is/);
		expect((await body(app, "/")).text).toContain('href="/products"');
	});
	test("privacy states the configured retention days", async () => {
		const { app } = await site({
			...SITE_CONFIG,
			retention: { transcript_days: 41, record_days: 502 },
		});
		const { text } = await body(app, "/privacy");
		expect(text).toContain("41 days");
		expect(text).toContain("502 days");
	});
});

function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
		number,
		number,
	];
	return (hi + 0.05) / (lo + 0.05);
}

describe("accessible", () => {
	test.each(["light", "dark"] as const)(
		"%s: text pairs reach 4.5, edges 3",
		(name) => {
			const t = TOKENS[name];
			for (const ground of [t.paper, t.sheet, t.grid])
				for (const ink of [t.ink, t.muted, t.accent, t.warn, t.good])
					expect(
						contrast(ink, ground),
						`${ink} on ${ground}`,
					).toBeGreaterThanOrEqual(4.5);
			expect(contrast(t["button-ink"], t.button)).toBeGreaterThanOrEqual(4.5);
			expect(contrast(t.ink, t["warn-bg"])).toBeGreaterThanOrEqual(4.5);
			for (const ground of [t.paper, t.sheet])
				expect(contrast(t.line, ground)).toBeGreaterThanOrEqual(3);
		},
	);
	test("landmarks, language, one h1, a skip link, a viewport, visible focus", async () => {
		const { app } = await site();
		for (const url of PAGES) {
			const { text } = await body(app, url);
			expect(text).toContain('<html lang="en">');
			expect(text).toContain("width=device-width");
			expect(text.match(/<h1/g)).toHaveLength(1);
			expect(text).toContain('href="#main"');
			expect(text).toContain('<main id="main"');
			expect(text).toContain('aria-label="Main"');
		}
		expect(SITE_CSS).toContain(":focus-visible");
		expect(SITE_CSS).toContain("prefers-color-scheme:dark");
	});
});

describe("HEAD", () => {
	test("answers as GET does, without a body; a foreign host is still refused", async () => {
		const { app } = await site();
		for (const url of ["/", "/contact", "/site.css", "/healthz", "/nothing"]) {
			const get = await app.inject({ url, headers: GET });
			const head = await app.inject({ method: "HEAD", url, headers: GET });
			expect(head.statusCode).toBe(get.statusCode);
			expect(head.headers["content-type"]).toBe(get.headers["content-type"]);
			expect(head.headers["content-security-policy"]).toBe(
				get.headers["content-security-policy"],
			);
			// The HTTP server itself drops the body of a HEAD; the injected one only for a route.
			if (url !== "/nothing") expect(head.body).toBe("");
		}
		const foreign = await app.inject({
			method: "HEAD",
			url: "/",
			headers: { host: "evil.example" },
		});
		expect(foreign.statusCode).toBe(421);
	});
});

describe("limits", () => {
	test("an IPv6 visitor is counted by /64, a mapped IPv4 as itself", () => {
		expect(addressKey("2001:db8:0:1::9")).toBe(
			addressKey("2001:db8:0:1:ffff::1"),
		);
		expect(addressKey("2001:db8::1")).not.toBe(addressKey("2001:db8:1::1"));
		expect(addressKey("::ffff:203.0.113.5")).toBe("203.0.113.5");
	});
	test("per address, then for everybody, then over again after the window", () => {
		const clock = new ManualClock(START);
		const limiter = new SiteLimiter(clock);
		for (let i = 0; i < SITE_LIMITS.submission.max; i++)
			limiter.count("submission", "203.0.113.5");
		expect(limiter.isOver("submission", "203.0.113.5")).toBe(true);
		expect(limiter.isOver("submission", "203.0.113.6")).toBe(false);
		for (let i = 0; i < SITE_LIMITS.submission.total; i++)
			limiter.count("submission", `203.0.${i % 250}.1`);
		expect(limiter.isOver("submission", "198.51.100.1")).toBe(true);
		clock.advance(SITE_LIMITS.submission.window_ms + 1);
		expect(limiter.isOver("submission", "203.0.113.5")).toBe(false);
	});
});

test("the visitor helper has no cookie until a form gives one", async () => {
	const { app } = await site();
	const v = await new Visitor(app).get("/");
	expect(v.cookie).toBe("");
});
