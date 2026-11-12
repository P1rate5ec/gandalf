import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import {
	ADMIN_PASSWORD,
	type AdminFixture,
	basic,
	checksumAllTables,
	createAdminFixture,
	GOOD_AUTH,
	listRoutes,
} from "./support.js";

let fx: AdminFixture;
beforeAll(async () => {
	fx = await createAdminFixture();
});
afterAll(async () => {
	await fx.close();
});

describe("authentication on every route", () => {
	test("401 with a Basic challenge and no detail without credentials", async () => {
		for (const url of [...listRoutes(fx), "/nope", "/static/app.css"]) {
			const res = await fx.app.inject({ method: "GET", url });
			expect(res.statusCode, url).toBe(401);
			expect(res.headers["www-authenticate"]).toBe('Basic realm="inspection"');
			expect(res.body, url).toBe("");
		}
	});

	test("401 with a wrong password, wrong user, or malformed header", async () => {
		const bad = [
			basic("admin", "wrong-password"),
			basic("root", ADMIN_PASSWORD),
			basic("admin", ""),
			"Basic !!!not-base64",
			"Bearer abc",
			"Basic",
		];
		let n = 0;
		for (const url of listRoutes(fx)) {
			for (const authorization of bad) {
				// A distinct address per request keeps this test clear of the rate limit.
				const res = await fx.app.inject({
					method: "GET",
					url,
					remoteAddress: `10.1.0.${++n}`,
					headers: { authorization },
				});
				expect(res.statusCode, `${url} ${authorization}`).toBe(401);
				expect(res.body).toBe("");
			}
		}
	});

	test("200 with correct credentials on every route", async () => {
		for (const url of listRoutes(fx)) {
			const res = await fx.app.inject({
				method: "GET",
				url,
				headers: { authorization: GOOD_AUTH },
			});
			expect(res.statusCode, url).toBe(200);
		}
	});

	test("a password containing a colon still authenticates", async () => {
		const app = buildAdminApp({
			services: fx.deps,
			admin_password: "pa:ss:word1",
		});
		const res = await app.inject({
			method: "GET",
			url: "/healthz",
			headers: { authorization: basic("admin", "pa:ss:word1") },
		});
		expect(res.statusCode).toBe(200);
		await app.close();
	});
});

describe("fail closed and rate limit", () => {
	test("refuses to build without a password", () => {
		for (const admin_password of ["", "   ", undefined as unknown as string]) {
			expect(() =>
				buildAdminApp({ services: fx.deps, admin_password }),
			).toThrow(/ADMIN_PASSWORD/);
		}
	});

	test("429 after 10 failures in 5 minutes, even with the right password, and recovers after the window", async () => {
		const app = buildAdminApp({
			services: fx.deps,
			admin_password: ADMIN_PASSWORD,
		});
		for (let i = 0; i < 10; i++) {
			const res = await app.inject({
				method: "GET",
				url: "/",
				headers: { authorization: basic("admin", `wrong-${i}`) },
			});
			expect(res.statusCode).toBe(401);
		}
		const blocked = await app.inject({
			method: "GET",
			url: "/",
			headers: { authorization: GOOD_AUTH },
		});
		expect(blocked.statusCode).toBe(429);
		expect(blocked.body).toBe("");
		fx.deps.clock.advance(5 * 60_000 + 1);
		const later = await app.inject({
			method: "GET",
			url: "/",
			headers: { authorization: GOOD_AUTH },
		});
		expect(later.statusCode).toBe(200);
		await app.close();
	});
});

describe("security headers", () => {
	test("present on 200, 401, 404 and 429-free error paths", async () => {
		const expected: Record<string, string> = {
			"content-security-policy":
				"default-src 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
			"x-content-type-options": "nosniff",
			"referrer-policy": "no-referrer",
			"cache-control": "no-store",
			"x-frame-options": "DENY",
		};
		const cases = [
			{ url: "/", authorization: GOOD_AUTH },
			{ url: "/", authorization: "Basic nope" },
			{ url: "/missing", authorization: GOOD_AUTH },
			{ url: "/calls/not-a-uuid", authorization: GOOD_AUTH },
		];
		for (const c of cases) {
			const res = await fx.app.inject({
				method: "GET",
				url: c.url,
				headers: { authorization: c.authorization },
			});
			for (const [name, value] of Object.entries(expected)) {
				expect(res.headers[name], `${c.url} ${name}`).toBe(value);
			}
		}
	});

	test("html responses are utf-8 html and set no cookies", async () => {
		const res = await fx.app.inject({
			method: "GET",
			url: "/",
			headers: { authorization: GOOD_AUTH },
		});
		expect(res.headers["content-type"]).toMatch(/^text\/html; charset=utf-8/);
		expect(res.headers["set-cookie"]).toBeUndefined();
		expect(res.body).not.toMatch(/<script/i);
		expect(res.body).not.toMatch(/(src|href)="https?:/i);
	});
});

describe("read-only", () => {
	test("non-GET methods are rejected and change nothing", async () => {
		const before = await checksumAllTables(fx.deps);
		for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
			for (const url of ["/", "/calls", `/calls/${fx.callId}`, "/tasks"]) {
				const res = await fx.app.inject({
					method,
					url,
					headers: { authorization: GOOD_AUTH },
					payload: { x: 1 },
				});
				expect([404, 405], `${method} ${url}`).toContain(res.statusCode);
			}
		}
		expect(await checksumAllTables(fx.deps)).toEqual(before);
	});

	test("every route leaves every table untouched", async () => {
		const before = await checksumAllTables(fx.deps);
		for (const url of listRoutes(fx)) {
			await fx.app.inject({
				method: "GET",
				url,
				headers: { authorization: GOOD_AUTH },
			});
		}
		expect(await checksumAllTables(fx.deps)).toEqual(before);
		expect(Object.values(before).every((v) => !v.startsWith("0:"))).toBe(true);
	});

	test("only GET routes are registered", () => {
		const printed = fx.app.printRoutes({ commonPrefix: false });
		expect(printed).not.toMatch(/POST|PUT|PATCH|DELETE/);
	});
});
