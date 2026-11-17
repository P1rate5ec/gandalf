// Held-out HTTP checks by the independent verifier (Phase 1a).
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ScriptedLlmClient } from "../../src/adapters/llm/scripted.js";
import { callTurns } from "../../src/db/schema.js";
import {
	AUTH,
	BRAIN_TOKEN,
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "../integration/http/brain_support.js";
import {
	type AdminFixture,
	createAdminFixture,
	GOOD_AUTH,
	XSS_IMG,
	XSS_SCRIPT,
} from "../integration/http/support.js";

describe("held-out (j) brain API", () => {
	let fx: BrainFixture;
	let llm: ScriptedLlmClient;
	beforeAll(async () => {
		llm = new ScriptedLlmClient([
			{ events: [{ type: "text_delta", text: "Okay. " }, { type: "done" }] },
			{ events: [{ type: "text_delta", text: "Sure. " }, { type: "done" }] },
			{ events: [{ type: "text_delta", text: "Fine. " }, { type: "done" }] },
			{ events: [{ type: "text_delta", text: "Yes. " }, { type: "done" }] },
		]);
		fx = await createBrainFixture({ llm });
	});
	afterAll(async () => {
		await fx.close();
	});
	const ID = "00000000-0000-4000-8000-000000000001";
	const assistantTurns = async (callId: string) =>
		(
			await fx.deps.db
				.select()
				.from(callTurns)
				.where(eq(callTurns.callId, callId))
				.orderBy(asc(callTurns.seq))
		)
			.filter((t) => t.role === "assistant")
			.map((t) => t.text);
	const routes = [
		"/v1/calls",
		`/v1/calls/${ID}/input`,
		`/v1/calls/${ID}/spoken`,
		`/v1/calls/${ID}/transfer-result`,
		`/v1/calls/${ID}/end`,
		"/readyz",
	];

	test("token in query string does not authenticate", async () => {
		for (const url of routes) {
			const res = await fx.app.inject({
				method: url === "/readyz" ? "GET" : "POST",
				url: `${url}?token=${BRAIN_TOKEN}&access_token=${BRAIN_TOKEN}`,
				// Type-only change from the held-out original (exactOptionalPropertyTypes); same requests.
				...(url === "/readyz" ? {} : { payload: {} }),
			});
			expect(res.statusCode, url).toBe(401);
		}
	});

	test("PUT/DELETE/PATCH/OPTIONS on each route never succeed (no 2xx)", async () => {
		for (const url of [...routes, "/healthz"]) {
			for (const method of ["PUT", "DELETE", "PATCH", "OPTIONS"] as const) {
				const res = await fx.app.inject({ method, url, headers: AUTH });
				expect(res.statusCode, `${method} ${url}`).toBeGreaterThanOrEqual(400);
			}
		}
	});

	test("HEAD /readyz without token is not 2xx", async () => {
		const res = await fx.app.inject({ method: "HEAD", url: "/readyz" });
		expect(res.statusCode).toBeGreaterThanOrEqual(400);
	});

	test("wrong content type is rejected with 4xx", async () => {
		const res = await fx.app.inject({
			method: "POST",
			url: "/v1/calls",
			headers: { ...AUTH, "content-type": "text/plain" },
			payload: '{"provider":"x","provider_call_id":"y"}',
		});
		expect(res.statusCode).toBeGreaterThanOrEqual(400);
		expect(res.statusCode).toBeLessThan(500);
	});

	test("path-traversal-ish ids are 4xx, never 5xx", async () => {
		for (const id of [
			"..%2f..%2fetc",
			"%00",
			"a".repeat(600),
			`${ID}%2f..`,
			"../../readyz",
		]) {
			const res = await fx.app.inject({
				method: "POST",
				url: `/v1/calls/${id}/input`,
				headers: AUTH,
				payload: { kind: "silence" },
			});
			expect(res.statusCode, id).toBeGreaterThanOrEqual(400);
			expect(res.statusCode, id).toBeLessThan(500);
		}
	});

	// Superseded by D-024 and EC-8: inside the grace period, input after /end is answered 202
	// `call_ended` (screened and kept); it was "refused" (4xx) before. What stays: no turn runs.
	test("two concurrent inputs on one call: neither is 5xx; input after end runs no turn (202 call_ended: no model call, nothing spoken)", async () => {
		const { callId } = await startCall(fx.app, "ho-conc");
		const send = () =>
			fx.app.inject({
				method: "POST",
				url: `/v1/calls/${callId}/input`,
				headers: AUTH,
				payload: { kind: "speech", text: "I need a deck" },
			});
		const [a, b] = await Promise.all([send(), send()]);
		expect(a.statusCode).toBeLessThan(500);
		expect(b.statusCode).toBeLessThan(500);
		const end = await fx.app.inject({
			method: "POST",
			url: `/v1/calls/${callId}/end`,
			headers: AUTH,
			payload: { reason: "caller_hangup" },
		});
		expect(end.statusCode).toBe(200);
		const spokenBefore = await assistantTurns(callId);
		const requestsBefore = llm.requests.length;
		const after = await send();
		expect(after.statusCode).toBe(202);
		expect(after.json()).toEqual({ code: "call_ended" });
		expect(llm.requests).toHaveLength(requestsBefore);
		expect(await assistantTurns(callId)).toEqual(spokenBefore);
	});
});

describe("held-out (k) inspection UI", () => {
	let fx: AdminFixture;
	beforeAll(async () => {
		fx = await createAdminFixture({
			locale: { timezone: "America/Toronto", currency: "CAD" },
		});
	});
	afterAll(async () => {
		await fx.close();
	});
	const get = (url: string) =>
		fx.app.inject({
			method: "GET",
			url,
			headers: { authorization: GOOD_AUTH },
		});

	test("no raw payload on any page, including contacts pages and query strings", async () => {
		const urls = [
			"/",
			"/calls",
			`/calls/${fx.callId}`,
			`/calls/${fx.simulatedCallId}`,
			"/contacts",
			`/contacts/${fx.contactId}`,
			"/leads",
			"/appointments",
			"/tasks",
			"/products",
			"/offers",
			`/calls?before=${encodeURIComponent(XSS_SCRIPT)}`,
			`/nope${encodeURIComponent(XSS_SCRIPT)}`,
		];
		for (const url of urls) {
			const res = await get(url);
			expect(res.statusCode, url).toBeLessThan(500);
			expect(res.body, url).not.toContain("<script>alert(1)");
			expect(res.body, url).not.toContain("<img src=x");
			expect(res.body, url).not.toContain(XSS_IMG);
			expect(res.body, url).not.toContain(XSS_SCRIPT);
		}
	});

	test("list views never show an unmasked phone number or full email", async () => {
		for (const url of [
			"/",
			"/calls",
			"/contacts",
			"/leads",
			"/appointments",
			"/tasks",
			"/offers",
		]) {
			const res = await get(url);
			expect(res.body, url).not.toMatch(/\+?1?5550100123/);
			expect(res.body, url).not.toContain("+15550100999");
			expect(res.body, url).not.toContain("pat@example.test");
		}
	});
});
