import { readdirSync, readFileSync } from "node:fs";
import type * as fastify from "fastify";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { seedPreviewRows } from "../../../src/cli/ui_preview_rows.js";
import { PREVIEW_LOCALE } from "../../../src/cli/ui_preview_settings.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { JPEG } from "../../support/photos.js";
import { visibleText } from "../cli/preview_checks.js";
import { createResaleWorld, stocked } from "../resale/support.js";
import {
	type AdminFixture,
	buildFixtureLogin,
	checksumDatabase,
	createAdminFixture,
	GOOD_AUTH,
	OWN_ORIGIN,
} from "./support.js";

/*
 * FL-74: no page of this server can be made to write by another site. The login is no protection
 * (the browser sends it with that site's form too), so every write needs this server's own Origin.
 * The routes are taken from the server as it registers them: one added later is tested the day it
 * is added.
 */

const registered = vi.hoisted(() => [] as { method: string; url: string }[]);
vi.mock("fastify", async (original) => {
	const real = await original<typeof fastify>();
	const make = ((options: never) => {
		const app = real.default(options);
		app.addHook("onRoute", ({ method, url }) => {
			for (const one of [method].flat()) registered.push({ method: one, url });
		});
		return app;
	}) as unknown as typeof real.default;
	return { ...real, default: make, fastify: make };
});

const ID = "00000000-0000-4000-8000-0000000000ff";
const REFUSAL =
	"This can only be sent from these pages. Go back and try again.";
const READS = new Set(["GET", "HEAD"]);
let fx: AdminFixture;
let routes: { method: string; url: string }[];
/** Bodies handed to a parser, and handlers entered: neither may happen for a forged write. */
let parsed = 0;
let handled = 0;

beforeAll(async () => {
	fx = await createAdminFixture(
		{
			business: { name: "Example Build Co" },
			locale: { timezone: "America/Toronto", currency: "CAD" },
		},
		(app) => {
			app.addHook("preParsing", async () => {
				parsed++;
			});
			app.addHook("preHandler", async () => {
				handled++;
			});
		},
	);
	routes = registered.splice(0);
});
afterAll(async () => {
	await fx.close();
});

const at = (pattern: string) =>
	pattern.replace(/:[A-Za-z]+/g, ID).replace("*", "anything");
let address = 0;
const send = (
	method: string,
	url: string,
	headers: Record<string, string>,
	payload: string | Buffer = "x=1",
) =>
	fx.app.inject({
		method: method as "POST",
		url,
		// A distinct address each time keeps the walk clear of the rate limit.
		remoteAddress: `10.${2 + (address >> 16)}.${(address >> 8) & 255}.${address++ & 255}`,
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			...headers,
		},
		payload,
	});

const { host, origin } = OWN_ORIGIN;
const FORGED: Readonly<Record<string, Record<string, string>>> = {
	"says nothing": { host },
	"names no origin, though its browser says same-origin": {
		host,
		"sec-fetch-site": "same-origin",
	},
	"has our address as its referer only": { host, referer: `${origin}/` },
	"a null origin": { host, origin: "null", "sec-fetch-site": "same-origin" },
	"another site": { host, origin: "http://evil.example" },
	"another port": { host, origin: "http://127.0.0.1:4320" },
	"another name of this computer": { host, origin: "http://localhost:4301" },
	"a name that begins like ours": { host, origin: `${origin}.evil.example` },
	"a name that hides ours": { host, origin: "http://127.0.0.1:4301@evil" },
	"two origins": { host, origin: `${origin}, ${origin}` },
	"another site, says the browser": {
		...OWN_ORIGIN,
		"sec-fetch-site": "cross-site",
	},
	"a neighbour, says the browser": {
		...OWN_ORIGIN,
		"sec-fetch-site": "same-site",
	},
	"no page, says the browser": { ...OWN_ORIGIN, "sec-fetch-site": "none" },
};

describe("every write there is, taken from the server", () => {
	test("the walk sees what the server prints", () => {
		const writes = routes.filter((route) => !READS.has(route.method));
		const printed = fx.app.printRoutes({ commonPrefix: false });
		expect(writes.length).toBeGreaterThan(11);
		expect(printed.match(/POST/g)).toHaveLength(writes.length);
		expect(printed).not.toMatch(/PUT|PATCH|DELETE/);
	});

	// Catches: a route without the check (a new one, or one a file forgot), a check inside the
	// handlers, a check before the login, and a missing header taken for a good one.
	test.each(Object.entries(FORGED))(
		"a forged form (%s): 401 without the login, 403 with it, and nothing is read or written",
		async (_name, headers) => {
			const before = await checksumDatabase(fx.deps);
			const writes = routes.filter((route) => !READS.has(route.method));
			for (const { method, url } of writes) {
				parsed = 0;
				handled = 0;
				const open = await send(method, at(url), headers);
				expect(open.statusCode, url).toBe(401);
				expect(open.body, url).toBe("");
				const res = await send(method, at(url), {
					authorization: GOOD_AUTH,
					...headers,
				});
				expect(res.statusCode, url).toBe(403);
				expect(res.headers["content-type"], url).toMatch(/^text\/html/);
				expect(
					visibleText(res.body)
						.map((t) => t.text)
						.join(" "),
					url,
				).toContain(REFUSAL);
				expect({ parsed, handled }, url).toEqual({ parsed: 0, handled: 0 });
			}
			expect(await checksumDatabase(fx.deps)).toEqual(before);
		},
	);

	// Catches: a hook that refuses the pages' own forms too.
	test("a form of these pages is let in, with and without Sec-Fetch-Site", async () => {
		parsed = 0;
		handled = 0;
		for (const headers of [OWN_ORIGIN, { host, origin }])
			for (const { method, url } of routes) {
				if (READS.has(method)) continue;
				const res = await send(method, at(url), {
					authorization: GOOD_AUTH,
					...headers,
				});
				expect(res.statusCode, url).not.toBe(403);
				expect(res.statusCode, url).not.toBe(401);
			}
		// The two counts above were not zero for want of counting.
		const writes = routes.filter((route) => !READS.has(route.method)).length;
		expect({ parsed, handled }).toEqual({
			parsed: 2 * writes,
			handled: 2 * writes,
		});
	});

	// Catches: a check tied to the registered routes or to POST alone.
	test("methods and addresses nobody registered are refused too, after the login", async () => {
		for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
			for (const url of ["/nowhere", "/", "/approvals", "/follow-ups/run/x"]) {
				expect((await send(method, url, {})).statusCode, url).toBe(401);
				for (const headers of Object.values(FORGED))
					expect(
						(await send(method, url, { authorization: GOOD_AUTH, ...headers }))
							.statusCode,
						`${method} ${url}`,
					).toBe(403);
			}
		const own = await send("PUT", "/nowhere", {
			authorization: GOOD_AUTH,
			...OWN_ORIGIN,
		});
		expect(own.statusCode).toBe(404);
	});

	// Catches: a check after the body is read (413 or 415 in place of 403).
	test("a body is not read to refuse it: too large, of no known type, broken", async () => {
		for (const [type, payload] of [
			["application/x-www-form-urlencoded", "x".repeat(2 * 1024 * 1024)],
			["application/nonsense", "x"],
			["application/json", "{"],
			["multipart/form-data; boundary=b", "--b\r\nbroken"],
		] as const) {
			parsed = 0;
			const res = await send(
				"POST",
				"/follow-ups/run",
				{ authorization: GOOD_AUTH, "content-type": type, host },
				payload,
			);
			expect(res.statusCode, type).toBe(403);
			expect(parsed, type).toBe(0);
		}
	});

	// Catches: a method override, read from a header or the address, that turns a GET into a write.
	test("a link cannot be made to act as a form", async () => {
		const before = await checksumDatabase(fx.deps);
		for (const { method, url } of routes) {
			if (READS.has(method)) continue;
			await fx.app.inject({
				method: "GET",
				url: `${at(url)}?_method=POST&x=1&decision=approve`,
				headers: {
					authorization: GOOD_AUTH,
					host,
					"x-http-method-override": "POST",
				},
			});
		}
		expect(await checksumDatabase(fx.deps)).toEqual(before);
	});
});

test("a refused upload writes no file; the same one from the page does", async () => {
	const w = await createResaleWorld();
	const app = buildAdminApp({
		services: w.deps,
		login: await buildFixtureLogin(),
		resale: { photos: w.deps.photos as NonNullable<typeof w.deps.photos> },
	});
	try {
		const { item_id } = await stocked(w);
		const form = new FormData();
		form.set("item_id", item_id);
		form.set("photo", new Blob([new Uint8Array(JPEG)]), "chair.jpg");
		const request = new Request("http://x/", { method: "POST", body: form });
		const type = request.headers.get("content-type") ?? "";
		const payload = Buffer.from(await request.arrayBuffer());
		const before = await checksumDatabase(w.deps);
		const files = () => readdirSync(w.dir, { recursive: true });
		const upload = (headers: Record<string, string>) =>
			app.inject({
				method: "POST",
				url: "/resale/photo",
				headers: {
					authorization: GOOD_AUTH,
					"content-type": type,
					...headers,
				},
				payload,
			});
		const empty = files();
		for (const [name, headers] of Object.entries(FORGED))
			expect((await upload(headers)).statusCode, name).toBe(403);
		expect(files()).toEqual(empty);
		expect(await checksumDatabase(w.deps)).toEqual(before);
		expect((await upload(OWN_ORIGIN)).statusCode).toBe(303);
		expect(files().length).toBeGreaterThan(empty.length);
	} finally {
		await app.close();
		await w.close();
	}
});

// A GET is not checked (a link from a letter opens a page), so none may write.
test("GET never writes: every page is opened, and every record page through its links", async () => {
	const rich = await createAdminFixture({ locale: PREVIEW_LOCALE });
	registered.length = 0;
	try {
		await seedPreviewRows(rich.deps, rich.deps.clock, PREVIEW_LOCALE);
		const before = await checksumDatabase(rich.deps);
		const gets = routes.filter((route) => READS.has(route.method));
		const seen = new Set<string>();
		const policies = new Set<unknown>();
		const todo = gets.map((route) =>
			route.url.includes(":") ? at(route.url) : route.url,
		);
		for (const url of todo) {
			if (seen.has(url)) continue;
			seen.add(url);
			const res = await rich.app.inject({
				method: "GET",
				url,
				// Another site's link reaches a page as any link does.
				headers: {
					authorization: GOOD_AUTH,
					host,
					origin: "http://evil.example",
					"sec-fetch-site": "cross-site",
				},
			});
			expect(res.statusCode, url).not.toBe(403);
			expect(res.statusCode, url).toBeLessThan(500);
			policies.add(res.headers["referrer-policy"]);
			for (const [, href = ""] of res.body.matchAll(/\shref="(\/[^"#]*)"/g))
				if (!seen.has(href)) todo.push(href.replaceAll("&amp;", "&"));
		}
		// The record pages were reached with records, not with an id nobody has.
		for (const path of ["calls", "contacts", "estimates", "jobs", "invoices"])
			expect(
				[...seen].filter(
					(url) => url.startsWith(`/${path}/`) && !url.includes(ID),
				).length,
				path,
			).toBeGreaterThan(0);
		expect(seen.size).toBeGreaterThan(40);
		expect(await checksumDatabase(rich.deps)).toEqual(before);
		// With no-referrer a browser sends "Origin: null" with these pages' own forms.
		expect([...policies]).toEqual(["same-origin"]);
	} finally {
		await rich.close();
	}
});

describe("one place decides", () => {
	test("no page file decides for itself where a form came from", () => {
		const own = readdirSync("src/http/admin").filter(
			(file) =>
				file.endsWith(".ts") &&
				file !== "own_origin.ts" &&
				/sameOriginWrite|sec-fetch-site|crossSite/.test(
					readFileSync(`src/http/admin/${file}`, "utf8"),
				),
		);
		expect(own).toEqual([]);
	});
});
