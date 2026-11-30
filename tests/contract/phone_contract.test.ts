// FROZEN (plan 2026-11-30 owner phone app, Task 3; RED written by the test author). Implementers
// may not edit this file. The routes of `owner:phone`, their methods and their auth rule, against
// buildPhoneApp's own route table, and against docs/phone/contract.md (the doc and the code agree).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildPhoneApp, MAX_WAV } from "../../src/owner/phone/app.js";

type Auth = "bearer" | "code" | "none";
type Method = "GET" | "POST";

/** The contract (plan Task 3 table, plus /healthz from the global constraints). */
const ROUTES: readonly { method: Method; url: string; auth: Auth }[] = [
	{ method: "POST", url: "/phone/pair", auth: "code" },
	{ method: "POST", url: "/phone/key", auth: "bearer" },
	{ method: "POST", url: "/phone/hear", auth: "bearer" },
	{ method: "POST", url: "/phone/say", auth: "bearer" },
	{ method: "GET", url: "/phone/events", auth: "bearer" },
	{ method: "GET", url: "/phone/speech/:turn_id", auth: "bearer" },
	{ method: "GET", url: "/phone/files/:id", auth: "bearer" },
	{ method: "POST", url: "/phone/approvals/:id", auth: "bearer" },
	{ method: "POST", url: "/phone/stop", auth: "bearer" },
	{ method: "POST", url: "/phone/resume", auth: "bearer" },
	{ method: "GET", url: "/healthz", auth: "none" },
];

const HOST = "nick-mac.example.ts.net";
const SECRET = "s".repeat(43);
const DEVICE = {
	id: "00000000-0000-4000-8000-0000000000d1",
	name: "Test phone",
	key_id: null,
	pub: null,
	created_at: new Date("2030-01-07T15:00:00.000Z"),
	removed_at: null,
};

/** Nothing here does any work: the contract is about routes and auth only. */
function fakeDeps() {
	const surface = {
		off_reason: undefined,
		drivers: [],
		submit: async () => ({ ok: true as const, task_id: "t" }),
		stop: async () => true,
		endControl: () => undefined,
		control: async () => [],
		tasks: async () => [],
		task: async () => undefined,
		approvals: async () => [],
		questions: async () => [],
		decide: async () => ({ ok: true as const }),
		answer: async () => ({ ok: true as const }),
		events: async () => [],
		last_event_id: async () => 0,
		voice: {
			next: async () => undefined,
			spoken: () => false,
			heard: async () => "stale" as const,
		},
		close: async () => undefined,
	};
	// The fields this contract relies on; the implementation may add more (unused here).
	return {
		deviceBySecret: async (secret: string) =>
			secret === SECRET ? DEVICE : null,
		surface,
		voice: {
			synthesize: async () => new Uint8Array([0]),
			transcribe: async () => "",
		},
		now: () => Date.parse("2030-01-07T15:00:00.000Z"),
		poll_ms: 20,
	} as unknown as Parameters<typeof buildPhoneApp>[0];
}

let app: FastifyInstance | undefined;
afterEach(async () => {
	await app?.close();
	app = undefined;
});
async function build(): Promise<FastifyInstance> {
	const built: FastifyInstance = buildPhoneApp(fakeDeps(), { host: HOST });
	app = built;
	await built.ready();
	return built;
}
/** A concrete path for a route with parameters. */
const concrete = (url: string) =>
	url
		.replace(":turn_id", "00000000-0000-4000-8000-0000000000aa")
		.replace(":id", "00000000-0000-4000-8000-0000000000bb");
let address = 0;
/** Each request from its own address, so that no rate limit is reached here. */
const fresh = () => `100.64.1.${++address % 250}`;

describe("the route table", () => {
	test("every route of the contract is served, with its method", async () => {
		const a = await build();
		for (const route of ROUTES)
			expect(
				a.hasRoute({ method: route.method, url: route.url }),
				`${route.method} ${route.url}`,
			).toBe(true);
	});

	test("no route answers to the other method", async () => {
		const a = await build();
		for (const route of ROUTES) {
			const other: Method = route.method === "GET" ? "POST" : "GET";
			expect(
				a.hasRoute({ method: other, url: route.url }),
				`${other} ${route.url}`,
			).toBe(false);
		}
	});

	test("nothing else is served: no card route, no LiveKit token, no owner page", async () => {
		const a = await build();
		for (const url of [
			"/phone/card",
			"/card",
			"/phone/token",
			"/token",
			"/",
			"/api/say",
			"/api/state",
			"/phone/handoff",
			"/phone/learn",
			"/phone/calls",
		]) {
			const res = await a.inject({
				method: "GET",
				url,
				headers: { host: HOST, authorization: `Bearer ${SECRET}` },
				remoteAddress: fresh(),
			});
			expect(res.statusCode, url).toBe(404);
			const post = await a.inject({
				method: "POST",
				url,
				headers: { host: HOST, authorization: `Bearer ${SECRET}` },
				payload: {},
				remoteAddress: fresh(),
			});
			expect(post.statusCode, url).toBe(404);
		}
	});

	test("docs/phone/contract.md lists exactly these routes", () => {
		const doc = readFileSync(
			join(import.meta.dirname, "../../docs/phone/contract.md"),
			"utf8",
		);
		const section = doc.split("## Routes")[1]?.split("\n## ")[0] ?? "";
		const listed = [
			...section.matchAll(/^\| (GET|POST) \| `([^`]+)` \| ([^|]+) \|/gm),
		].map((m) => `${m[1]} ${m[2]}`);
		expect(listed.sort()).toEqual(
			ROUTES.map((r) => `${r.method} ${r.url}`).sort(),
		);
	});
});

describe("the auth rule of every route", () => {
	test("a wrong Host is 421 on every route, with a good secret", async () => {
		const a = await build();
		for (const route of ROUTES) {
			const res = await a.inject({
				method: route.method,
				url: concrete(route.url),
				headers: { host: "127.0.0.1:4330", authorization: `Bearer ${SECRET}` },
				...(route.method === "POST" ? { payload: {} } : {}),
				remoteAddress: fresh(),
			});
			expect(res.statusCode, `${route.method} ${route.url}`).toBe(421);
			expect(res.json()).toEqual({ code: "wrong_host" });
		}
	});

	test("every Bearer route is 401 without the header and with another secret, before its body is read", async () => {
		const a = await build();
		for (const route of ROUTES.filter((r) => r.auth === "bearer"))
			for (const authorization of [
				undefined,
				`Bearer ${"x".repeat(43)}`,
				`Basic ${SECRET}`,
				SECRET,
			]) {
				const res = await a.inject({
					method: route.method,
					url: concrete(route.url),
					headers: {
						host: HOST,
						...(authorization === undefined ? {} : { authorization }),
					},
					...(route.method === "POST" ? { payload: { junk: true } } : {}),
					remoteAddress: fresh(),
				});
				expect(
					res.statusCode,
					`${route.method} ${route.url} ${authorization ?? "(none)"}`,
				).toBe(401);
				expect(res.json()).toEqual({ code: "unauthorized" });
			}
	});

	test("pairing needs no Bearer: a bad body is 400, never 401", async () => {
		const a = await build();
		const res = await a.inject({
			method: "POST",
			url: "/phone/pair",
			headers: { host: HOST },
			payload: { nonsense: 1 },
			remoteAddress: fresh(),
		});
		expect(res.statusCode).toBe(400);
	});

	test("/healthz needs nothing but the Host, and says only ok", async () => {
		const a = await build();
		const res = await a.inject({
			method: "GET",
			url: "/healthz",
			headers: { host: HOST },
			remoteAddress: fresh(),
		});
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ status: "ok" });
	});
});

describe("body limits", () => {
	test("say takes 1 to 2000 characters", async () => {
		const a = await build();
		const say = (text: string) =>
			a.inject({
				method: "POST",
				url: "/phone/say",
				headers: { host: HOST, authorization: `Bearer ${SECRET}` },
				payload: { text },
				remoteAddress: fresh(),
			});
		expect((await say("x".repeat(2001))).statusCode).toBe(400);
		expect((await say("")).statusCode).toBe(400);
		expect((await say("x".repeat(2000))).statusCode).toBe(200);
	});

	test("hear refuses more than MAX_WAV bytes, and anything not audio/wav", async () => {
		const a = await build();
		expect(MAX_WAV).toBeGreaterThan(0);
		expect(MAX_WAV).toBeLessThanOrEqual(16 * 1024 * 1024);
		const big = await a.inject({
			method: "POST",
			url: "/phone/hear",
			headers: {
				host: HOST,
				authorization: `Bearer ${SECRET}`,
				"content-type": "audio/wav",
			},
			payload: Buffer.alloc(MAX_WAV + 1),
			remoteAddress: fresh(),
		});
		expect(big.statusCode).toBe(413);
		const text = await a.inject({
			method: "POST",
			url: "/phone/hear",
			headers: {
				host: HOST,
				authorization: `Bearer ${SECRET}`,
				"content-type": "text/plain",
			},
			payload: "hello",
			remoteAddress: fresh(),
		});
		expect([400, 415]).toContain(text.statusCode);
	});
});
