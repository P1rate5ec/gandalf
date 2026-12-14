import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildBrainApp } from "../../../src/http/brain/app.js";
import {
	AUTH,
	BRAIN_TOKEN,
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "./brain_support.js";

let fx: BrainFixture;
beforeEach(async () => {
	fx = await createBrainFixture({ limits: { max_active_calls: 2 } });
});
afterEach(async () => {
	await fx.close();
});

/** Rebuilds "METHOD /full/path" entries from Fastify's printRoutes() radix-tree text. */
function routeTable(printed: string): string[] {
	const stack: string[] = [];
	const out: string[] = [];
	for (const line of printed.split("\n")) {
		const m = /^((?:│ {3}| {4})*)(?:├── |└── )(.*)$/.exec(line);
		if (m?.[1] === undefined || m[2] === undefined) continue;
		const depth = m[1].length / 4;
		const label = /^(.*?)(?: \(([A-Z, ]+)\))?$/.exec(m[2]);
		stack.length = depth;
		stack[depth] = label?.[1] ?? "";
		const methods = label?.[2];
		if (methods !== undefined) {
			for (const method of methods.split(", ")) {
				out.push(`${method} ${stack.join("")}`);
			}
		}
	}
	return out;
}

const ID = "00000000-0000-4000-8000-0000000000aa";
const ROUTES: { method: "GET" | "POST"; url: string; payload?: object }[] = [
	{
		method: "POST",
		url: "/v1/calls",
		payload: { provider: "p", provider_call_id: "x" },
	},
	{
		method: "POST",
		url: `/v1/calls/${ID}/input`,
		payload: { kind: "silence" },
	},
	{
		method: "POST",
		url: `/v1/calls/${ID}/spoken`,
		payload: { turn_id: "turn-1", text: "x", was_interrupted: false },
	},
	{
		method: "POST",
		url: `/v1/calls/${ID}/transfer-result`,
		payload: { result: "failed" },
	},
	{
		method: "POST",
		url: `/v1/calls/${ID}/end`,
		payload: { reason: "caller_hangup" },
	},
	{ method: "GET", url: "/readyz" },
	{ method: "GET", url: "/calls" },
	{ method: "GET", url: "/v1/calls" },
	{ method: "GET", url: "/admin" },
];

describe("authentication", () => {
	test("every route except /healthz answers 401 without detail when there is no token", async () => {
		for (const route of ROUTES) {
			const res = await fx.app.inject(route);
			expect(res.statusCode, `${route.method} ${route.url}`).toBe(401);
			expect(res.json()).toEqual({ code: "unauthorized" });
		}
	});

	test("a wrong token, a wrong scheme and a prefix of the token all fail", async () => {
		for (const authorization of [
			"Bearer wrong-token-wrong-token-wrong",
			`Bearer ${BRAIN_TOKEN.slice(0, -1)}`,
			`Bearer ${BRAIN_TOKEN}x`,
			`Basic ${BRAIN_TOKEN}`,
			BRAIN_TOKEN,
			"Bearer ",
		]) {
			// A fresh app per header keeps each below the failed-auth limit.
			const app = fx.build();
			for (const route of ROUTES) {
				const res = await app.inject({
					...route,
					headers: { authorization },
				});
				expect(res.statusCode, `${authorization} ${route.url}`).toBe(401);
			}
		}
	});

	test("/healthz needs no token and returns no data", async () => {
		const res = await fx.app.inject({ method: "GET", url: "/healthz" });
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ status: "ok" });
	});

	test("the right token works", async () => {
		const res = await fx.app.inject({
			method: "GET",
			url: "/readyz",
			headers: AUTH,
		});
		expect(res.statusCode).toBe(200);
	});

	test("repeated failures from one address are rate limited, even with the right token afterwards", async () => {
		for (let i = 0; i < 10; i++) {
			const res = await fx.app.inject({
				method: "GET",
				url: "/readyz",
				headers: { authorization: "Bearer nope" },
			});
			expect(res.statusCode).toBe(401);
		}
		const limited = await fx.app.inject({
			method: "GET",
			url: "/readyz",
			headers: AUTH,
		});
		expect(limited.statusCode).toBe(429);
		expect(limited.json()).toEqual({ code: "rate_limited" });
		fx.deps.clock.advance(6 * 60_000);
		const later = await fx.app.inject({
			method: "GET",
			url: "/readyz",
			headers: AUTH,
		});
		expect(later.statusCode).toBe(200);
	});

	test("the app refuses to build with an empty or blank token", () => {
		for (const api_token of ["", "   "]) {
			expect(() => fx.build({ api_token })).toThrow(/BRAIN_API_TOKEN/);
		}
		expect(typeof buildBrainApp).toBe("function");
	});
});

describe("scope", () => {
	test("Fastify's own route table is exactly the documented list", () => {
		const registered = routeTable(fx.app.printRoutes()).sort();
		expect(registered).toEqual(
			[
				"GET /healthz",
				"GET /readyz",
				"POST /v1/calls",
				"POST /v1/calls/:id/end",
				"POST /v1/calls/:id/input",
				"POST /v1/calls/:id/spoken",
				"POST /v1/calls/:id/transfer-result",
				"POST /v1/text/messages",
				// D-165: a web chat asks for the owner's lines while he has taken it over.
				"POST /v1/text/updates",
			].sort(),
		);
	});

	test("anything else is 404 (with the token) and no listing route exists", async () => {
		for (const route of [
			{ method: "GET" as const, url: "/v1/calls" },
			{ method: "GET" as const, url: "/v1/contacts" },
			{ method: "GET" as const, url: "/owner/tools" },
			{ method: "POST" as const, url: "/v1/owner/call", payload: {} },
			{ method: "GET" as const, url: `/v1/calls/${ID}` },
			{ method: "DELETE" as const, url: `/v1/calls/${ID}` },
		]) {
			const res = await fx.app.inject({ ...route, headers: AUTH });
			expect(res.statusCode, `${route.method} ${route.url}`).toBe(404);
		}
	});

	test("unknown and malformed call ids give identical 404 bodies on every id route", async () => {
		for (const [suffix, payload] of [
			["input", { kind: "silence" }],
			["spoken", { turn_id: "turn-1", text: "x", was_interrupted: false }],
			["transfer-result", { result: "failed" }],
			["end", { reason: "caller_hangup" }],
		] as const) {
			const bodies = new Set<string>();
			for (const id of [ID, "not-a-uuid", "12345", "%27%20OR%201=1"]) {
				const res = await fx.app.inject({
					method: "POST",
					url: `/v1/calls/${id}/${suffix}`,
					headers: AUTH,
					payload,
				});
				expect(res.statusCode, `${id}/${suffix}`).toBe(404);
				bodies.add(res.body);
			}
			expect([...bodies]).toEqual([JSON.stringify({ code: "call_not_found" })]);
		}
	});
});

describe("request validation", () => {
	const start = (payload: unknown) =>
		fx.app.inject({
			method: "POST",
			url: "/v1/calls",
			headers: AUTH,
			payload: payload as object,
		});

	test("start rejects unknown keys, missing fields and wrong types", async () => {
		for (const payload of [
			{ provider: "p", provider_call_id: "x", extra: 1 },
			{ provider: "p" },
			{ provider: 5, provider_call_id: "x" },
			{ provider: "", provider_call_id: "x" },
			{},
		]) {
			const res = await start(payload);
			expect(res.statusCode, JSON.stringify(payload)).toBe(400);
			expect(res.json().code).toBe("invalid_request");
		}
	});

	test("input validation: unknown key, oversize text, bad digits, bad confidence, bad kind", async () => {
		const { callId } = await startCall(fx.app);
		const input = (payload: unknown) =>
			fx.app.inject({
				method: "POST",
				url: `/v1/calls/${callId}/input`,
				headers: AUTH,
				payload: payload as object,
			});
		const secret = "CALLER-SECRET-TEXT";
		for (const payload of [
			{ kind: "speech", text: "hi", sneaky: true },
			{ kind: "speech", text: `${secret}${"x".repeat(2001)}` },
			{ kind: "speech", text: "" },
			{ kind: "speech", text: "hi", confidence: 1.5 },
			{ kind: "dtmf", digits: "12a" },
			{ kind: "dtmf", digits: "1".repeat(33) },
			{ kind: "dtmf", digits: "" },
			{ kind: "silence", text: "x" },
			{ kind: "shout" },
			{},
		]) {
			const res = await input(payload);
			expect(res.statusCode, JSON.stringify(payload).slice(0, 60)).toBe(400);
			expect(res.json().code).toBe("invalid_request");
			expect(res.body).not.toContain(secret);
		}
	});

	test("spoken, transfer-result and end validate their bodies", async () => {
		const { callId } = await startCall(fx.app);
		for (const [suffix, payload] of [
			["spoken", { turn_id: "turn-1", text: "x" }],
			["spoken", { turn_id: "turn-1", text: "x", was_interrupted: "no" }],
			["transfer-result", { result: "maybe" }],
			["end", { reason: "because" }],
			["end", {}],
			["end", { reason: "caller_hangup", more: 1 }],
		] as const) {
			const res = await fx.app.inject({
				method: "POST",
				url: `/v1/calls/${callId}/${suffix}`,
				headers: AUTH,
				payload,
			});
			expect(res.statusCode, `${suffix} ${JSON.stringify(payload)}`).toBe(400);
		}
	});

	test("malformed JSON is 400, a body over 64 KiB is 413, errors carry only a code", async () => {
		const bad = await fx.app.inject({
			method: "POST",
			url: "/v1/calls",
			headers: { ...AUTH, "content-type": "application/json" },
			payload: "{not json",
		});
		expect(bad.statusCode).toBe(400);
		expect(bad.json()).toEqual({ code: "invalid_json" });
		const big = await fx.app.inject({
			method: "POST",
			url: "/v1/calls",
			headers: { ...AUTH, "content-type": "application/json" },
			payload: JSON.stringify({
				provider: "p",
				provider_call_id: "y".repeat(70 * 1024),
			}),
		});
		expect(big.statusCode).toBe(413);
		expect(big.json()).toEqual({ code: "payload_too_large" });
	});
});

describe("limits", () => {
	test("more than max_active_calls live sessions gets 429 too_many_calls; a repeat start still resumes", async () => {
		const a = await startCall(fx.app, "a");
		await startCall(fx.app, "b");
		const over = await fx.app.inject({
			method: "POST",
			url: "/v1/calls",
			headers: AUTH,
			payload: { provider: "testvoice", provider_call_id: "c" },
		});
		expect(over.statusCode).toBe(429);
		expect(over.json()).toEqual({ code: "too_many_calls" });
		const again = await startCall(fx.app, "a");
		expect(again.lines).toEqual([
			{ type: "call", call_id: a.callId, resumed: true },
		]);
		await fx.app.inject({
			method: "POST",
			url: `/v1/calls/${a.callId}/end`,
			headers: AUTH,
			payload: { reason: "caller_hangup" },
		});
		const ok = await startCall(fx.app, "c");
		expect(ok.res.statusCode).toBe(200);
	});
});

describe("readiness", () => {
	test("/readyz reports database readiness and whether an LLM client is configured", async () => {
		const ready = await fx.app.inject({
			method: "GET",
			url: "/readyz",
			headers: AUTH,
		});
		expect(ready.json()).toEqual({
			status: "ready",
			database: "ok",
			llm_configured: true,
		});
		const noLlm = fx.build({ llm: undefined });
		const res = await noLlm.inject({
			method: "GET",
			url: "/readyz",
			headers: AUTH,
		});
		expect(res.statusCode).toBe(503);
		expect(res.json()).toMatchObject({ llm_configured: false });
		const start = await noLlm.inject({
			method: "POST",
			url: "/v1/calls",
			headers: AUTH,
			payload: { provider: "p", provider_call_id: "z" },
		});
		expect(start.statusCode).toBe(503);
		expect(start.json()).toEqual({ code: "llm_not_configured" });
	});
});
