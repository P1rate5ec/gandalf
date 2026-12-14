import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { hashNewLogin } from "../../../src/http/admin/login_store.js";
import {
	type AdminFixture,
	basic,
	buildFixtureLogin,
	checksumAllTables,
	checksumDatabase,
	createAdminFixture,
	FIXTURE_PASSWORD,
	FIXTURE_USER,
	GOOD_AUTH,
	listRoutes,
	OWN_ORIGIN,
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
			basic(FIXTURE_USER, "wrong-password"),
			basic("root", FIXTURE_PASSWORD),
			basic(FIXTURE_USER.toUpperCase(), FIXTURE_PASSWORD),
			basic("admin", FIXTURE_PASSWORD),
			basic(FIXTURE_USER, ""),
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
		const colon = await hashNewLogin("colon.user", "pa:ss:word1:xyz", {
			N: 1024,
			r: 8,
			p: 1,
			key_len: 32,
		});
		const app = buildAdminApp({ services: fx.deps, login: colon });
		const res = await app.inject({
			method: "GET",
			url: "/healthz",
			headers: { authorization: basic("colon.user", "pa:ss:word1:xyz") },
		});
		expect(res.statusCode).toBe(200);
		await app.close();
	});
});

describe("fail closed and rate limit", () => {
	test("refuses to build without a login record", async () => {
		const good = await buildFixtureLogin();
		const bad: unknown[] = [
			undefined,
			null,
			{},
			"",
			{ ...good, hash_b64: "" },
			{ ...good, version: 2 },
		];
		for (const login of bad) {
			expect(() =>
				buildAdminApp({ services: fx.deps, login: login as never }),
			).toThrow(/login/i);
		}
	});

	test("the old password variable is not read", async () => {
		const app = buildAdminApp({
			services: fx.deps,
			login: await buildFixtureLogin(),
			admin_password: "legacy-password-value",
		} as never);
		const res = await app.inject({
			method: "GET",
			url: "/healthz",
			headers: { authorization: basic("admin", "legacy-password-value") },
		});
		expect(res.statusCode).toBe(401);
		await app.close();
	});

	test("429 after 10 failures in 5 minutes, even with the right password, and recovers after the window", async () => {
		const app = buildAdminApp({
			services: fx.deps,
			login: await buildFixtureLogin(),
		});
		for (let i = 0; i < 10; i++) {
			const res = await app.inject({
				method: "GET",
				url: "/",
				headers: { authorization: basic(FIXTURE_USER, `wrong-${i}`) },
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

describe("slow hash and the limiter", () => {
	test("a burst of concurrent wrong guesses is cut off at the limit, not one scrypt per request", async () => {
		const app = buildAdminApp({
			services: fx.deps,
			login: await buildFixtureLogin(),
		});
		const results = await Promise.all(
			Array.from({ length: 30 }, (_, i) =>
				app.inject({
					method: "GET",
					url: "/",
					headers: { authorization: basic(FIXTURE_USER, `burst-${i}`) },
				}),
			),
		);
		const codes = results.map((r) => r.statusCode);
		expect(codes.filter((c) => c === 401)).toHaveLength(10);
		expect(codes.filter((c) => c === 429)).toHaveLength(20);
		await app.close();
	});

	test("a success is not remembered: the same header fails once the address is limited", async () => {
		const app = buildAdminApp({
			services: fx.deps,
			login: await buildFixtureLogin(),
		});
		const ok = await app.inject({
			method: "GET",
			url: "/healthz",
			headers: { authorization: GOOD_AUTH },
		});
		expect(ok.statusCode).toBe(200);
		for (let i = 0; i < 10; i++) {
			await app.inject({
				method: "GET",
				url: "/healthz",
				headers: { authorization: basic(FIXTURE_USER, `w-${i}`) },
			});
		}
		const again = await app.inject({
			method: "GET",
			url: "/healthz",
			headers: { authorization: GOOD_AUTH },
		});
		expect(again.statusCode).toBe(429);
		await app.close();
	});
});

describe("security headers", () => {
	test("present on 200, 401, 404 and 429-free error paths", async () => {
		const expected: Record<string, string> = {
			"content-security-policy":
				"default-src 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
			"x-content-type-options": "nosniff",
			"referrer-policy": "same-origin",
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
					headers: { authorization: GOOD_AUTH, ...OWN_ORIGIN },
					payload: { x: 1 },
				});
				expect([404, 405], `${method} ${url}`).toContain(res.statusCode);
			}
		}
		expect(await checksumAllTables(fx.deps)).toEqual(before);
	});

	test("every route leaves every table untouched", async () => {
		const before = await checksumAllTables(fx.deps);
		const everything = await checksumDatabase(fx.deps);
		for (const url of listRoutes(fx)) {
			await fx.app.inject({
				method: "GET",
				url,
				headers: { authorization: GOOD_AUTH },
			});
		}
		expect(await checksumAllTables(fx.deps)).toEqual(before);
		expect(await checksumDatabase(fx.deps)).toEqual(everything);
		expect(Object.values(before).every((v) => !v.startsWith("0:"))).toBe(true);
	});

	test("the only writes are the desk's two, the follow-up pages' three, the resale pages' two, the unanswered page's two, the office's one and the photos' two and the approvals' one, the routines' six, the connections' five (D-157), the style page's five (D-155, review F-4), setup's three (D-164), Live now's four (D-165) and the reviews and reports pages' five (D-167)", () => {
		const printed = fx.app.printRoutes({ commonPrefix: false });
		expect(printed).not.toMatch(/PUT|PATCH|DELETE/);
		expect(printed.match(/POST/g)).toHaveLength(41);
		expect(printed).toContain("import (POST)");
		expect(printed).toContain("accept (POST)");
		expect(printed).toContain("reject (POST)");
		for (const style of ["reset", "sample", "preview"])
			expect(printed).toContain(`${style} (POST)`);
		expect(printed).toContain("photo (POST)");
		expect(printed).toContain("uses (POST)");
		expect(printed).toContain("sync (POST)");
		expect(printed).toContain("disconnect (POST)");
		expect(printed).toContain("drafts/:id (POST)");
		expect(printed).toContain("look (POST)");
		expect(printed).toContain("propose (POST)");
		expect(printed).toContain("kill (POST)");
		expect(printed).toContain("approvals/:id (POST)");
		expect(printed).toContain("switch (POST)");
		expect(printed).toContain("simulate (POST)");
		expect(printed).toContain(":action (POST)");
		expect(printed).toContain("photos (GET, POST)");
		expect(printed).toContain(":act (POST)");
		expect(printed).toContain(":answer (POST)");
		for (const routine of ["save", "pause", "resume", "run", "delete"])
			expect(printed).toContain(`${routine} (POST)`);
		for (const live of ["callback", "say", "take-over", "hand-back"])
			expect(printed).toContain(`${live} (POST)`);
		for (const review of ["seen", "write", "reply", "weekly-brief"])
			expect(printed).toContain(`${review} (POST)`);
	});

	test("every one of them is behind the login and refuses another site's form", async () => {
		const id = "00000000-0000-4000-8000-0000000000ff";
		const writes = [
			"/desk/kill",
			`/desk/approvals/${id}`,
			"/functions/1/switch",
			"/functions/1/simulate",
			"/follow-ups/settings",
			"/resale/photo",
			"/resale/intake",
			"/unanswered/look",
			"/unanswered/propose",
			"/office/price",
			`/jobs/${id}/photos`,
			`/jobs/${id}/photos/${id}/remove`,
			"/approvals/message/approve",
			"/routines/propose",
			"/routines/save",
			`/routines/${id}/pause`,
			`/routines/${id}/resume`,
			`/routines/${id}/run`,
			`/routines/${id}/delete`,
			"/connections/gmail/switch",
			"/connections/gmail/uses",
			"/connections/gmail/sync",
			"/connections/gmail/disconnect",
			`/connections/drafts/${id}`,
			"/settings/style/switch",
			"/settings/style/save",
			"/settings/style/reset",
			"/settings/style/sample",
			"/settings/style/preview",
			"/setup/import",
			`/setup/facts/${id}/accept`,
			`/setup/facts/${id}/reject`,
			`/live/${id}/callback`,
			`/live/${id}/say`,
			`/live/${id}/take-over`,
			`/live/${id}/hand-back`,
			`/reviews/${id}/seen`,
			`/reviews/${id}/write`,
			`/reviews/${id}/reply`,
			`/reviews/replies/${id}`,
			"/reports/weekly-brief",
		];
		const printed = fx.app.printRoutes({ commonPrefix: false });
		expect(printed.match(/POST/g)).toHaveLength(writes.length);
		// Every table there is, the style and connection tables included (review F-4).
		const before = await checksumDatabase(fx.deps);
		for (const [i, url] of writes.entries()) {
			const post = (headers: Record<string, string>) =>
				fx.app.inject({
					method: "POST",
					url,
					remoteAddress: `10.9.0.${i + 1}`,
					headers: {
						"content-type": "application/x-www-form-urlencoded",
						...headers,
					},
					payload: "x=1",
				});
			// The login first, whatever the form's origin.
			for (const headers of [OWN_ORIGIN, {}])
				expect((await post(headers)).statusCode, url).toBe(401);
			const { host, origin } = OWN_ORIGIN;
			for (const headers of [
				{ ...OWN_ORIGIN, "sec-fetch-site": "cross-site" },
				{ ...OWN_ORIGIN, "sec-fetch-site": "same-site" },
				{ ...OWN_ORIGIN, "sec-fetch-site": "none" },
				// FL-74: nothing said is not "from here".
				{ host },
				{ host, "sec-fetch-site": "same-origin" },
				{ host, origin: "null", "sec-fetch-site": "same-origin" },
				{ host, origin: "http://evil.example" },
				{ host, origin: origin.replace("4301", "4302") },
			]) {
				const res = await post({ authorization: GOOD_AUTH, ...headers });
				expect(res.statusCode, `${url} ${JSON.stringify(headers)}`).toBe(403);
			}
		}
		expect(await checksumDatabase(fx.deps)).toEqual(before);
	});
});
