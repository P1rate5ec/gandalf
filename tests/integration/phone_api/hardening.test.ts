// Phone API production hardening (D-159, lane prodready): the Host check (FL-161), rate limits
// on signed-in routes, on /pair and on wrong tokens (FL-162), request ids, and logs that carry
// neither a token nor a body.
import { afterEach, describe, expect, test } from "vitest";
import { ownerAgentPhonePairingCodes } from "../../../src/db/schema.js";
import {
	createPairingCode,
	redeemPairingCode,
} from "../../../src/services/owner/phone_pairing.js";
import { type Harness, harness, KEY, random } from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A pino-like logger that keeps every line it is given. */
function recorder() {
	const lines: { level: string; fields: Record<string, unknown> }[] = [];
	const at =
		(level: string) => (fields: Record<string, unknown>, _message: string) => {
			lines.push({ level, fields });
		};
	return { lines, logger: { error: at("error"), warn: at("warn") } };
}

describe("the Host check (FL-161)", () => {
	test("by default only loopback names are answered, on every route, /healthz included", async () => {
		h = await harness();
		const ask = (host: string, url = "/m/v1/healthz") =>
			h?.app.inject({ method: "GET", url, headers: { host } });
		for (const host of ["localhost:4340", "127.0.0.1:4340", "[::1]:4340"])
			expect((await ask(host))?.statusCode, host).toBe(200);
		for (const host of [
			"evil.example",
			"127.0.0.1.nip.io",
			"gandalf.tail1234.ts.net",
		]) {
			const res = await ask(host);
			expect(res?.statusCode, host).toBe(421);
			expect(res?.json()).toEqual({
				error: "wrong_host",
				message:
					"This computer does not answer to that name. Use the address pnpm phone:pair shows.",
			});
		}
		// A signed-in route with a good token is refused too, before the token is looked at.
		const res = await h.app.inject({
			method: "GET",
			url: "/m/v1/me",
			headers: { host: "evil.example", authorization: `Bearer ${h.token}` },
		});
		expect(res.statusCode).toBe(421);
	});

	test("a configured name is answered, and only the configured names", async () => {
		h = await harness({
			extra: { allowed_hosts: ["gandalf.tail1234.ts.net"] },
		});
		const res = await h.app.inject({
			method: "GET",
			url: "/m/v1/me",
			headers: {
				host: "Gandalf.tail1234.ts.net",
				authorization: `Bearer ${h.token}`,
			},
		});
		expect(res.statusCode).toBe(200);
		const local = await h.app.inject({
			method: "GET",
			url: "/m/v1/healthz",
			headers: { host: "localhost" },
		});
		expect(local.statusCode).toBe(421);
	});

	test("an allowed list with nothing usable in it refuses to build", async () => {
		await expect(
			harness({ extra: { allowed_hosts: ["https://x/"] } }),
		).rejects.toThrow(/allowed host/);
	});
});

describe("rate limits (FL-162)", () => {
	test("each paired phone has its own bucket; past it: 429 with Retry-After, then it comes back", async () => {
		let now = 0;
		const log = recorder();
		h = await harness({
			extra: {
				now: () => now,
				limits: {
					device: { capacity: 3, per_second: 1 },
					pair: { capacity: 10, per_second: 1 },
					unpaired: { capacity: 10, per_second: 1 },
				},
				logger: log.logger,
			},
		});
		for (let i = 0; i < 3; i++) expect((await h.get("/me")).status).toBe(200);
		const refused = await h.app.inject({
			method: "GET",
			url: "/m/v1/me",
			headers: { authorization: `Bearer ${h.token}` },
		});
		expect(refused.statusCode).toBe(429);
		expect(refused.headers["retry-after"]).toBe("1");
		expect(refused.json()).toEqual({
			error: "rate_limited",
			message:
				"Too many requests from this phone. Wait a moment and try again.",
		});
		// Another phone is not slowed by the first.
		const { code } = await createPairingCode(h.deps, random, KEY);
		const other = await redeemPairingCode(
			h.deps,
			{ code, device_name: "Second phone" },
			random,
			KEY,
		);
		if (!other.ok) throw new Error("could not pair");
		const second = await h.app.inject({
			method: "GET",
			url: "/m/v1/me",
			headers: { authorization: `Bearer ${other.value.token}` },
		});
		expect(second.statusCode).toBe(200);
		now = 1_000;
		expect((await h.get("/me")).status).toBe(200);
		// The refusal is logged by route, with the request id, never the token.
		const warned = log.lines.filter((l) => l.level === "warn");
		expect(warned).toHaveLength(1);
		expect(warned[0]?.fields).toMatchObject({
			event: "phone_api_rate_limited",
			bucket: "device",
			route: "/m/v1/me",
			method: "GET",
			request_id: refused.headers["x-request-id"],
		});
		expect(JSON.stringify(log.lines)).not.toContain(h.token);
	});

	test("/pair is limited before a code is compared, so a flood never locks the owner's code", async () => {
		h = await harness({
			extra: {
				now: () => 0,
				limits: {
					device: { capacity: 10, per_second: 1 },
					pair: { capacity: 2, per_second: 0.1 },
					unpaired: { capacity: 10, per_second: 1 },
				},
			},
		});
		const { code } = await createPairingCode(h.deps, random, KEY);
		const pair = (c: string) =>
			h?.app.inject({
				method: "POST",
				url: "/m/v1/pair",
				headers: { "content-type": "application/json" },
				payload: JSON.stringify({ code: c, device_name: "Phone" }),
			});
		expect((await pair("WRONGWR2"))?.statusCode).toBe(403);
		expect((await pair("WRONGWR3"))?.statusCode).toBe(403);
		const limited = await pair(code);
		expect(limited?.statusCode).toBe(429);
		expect(limited?.headers["retry-after"]).toBe("10");
		const open = (
			await h.deps.db.select().from(ownerAgentPhonePairingCodes)
		).filter((row) => row.usedAt === null);
		expect(open.map((row) => row.failedAttempts)).toEqual([2]);
	});

	test("wrong tokens are limited (429 instead of 401); a paired phone on the same address is not slowed by them", async () => {
		h = await harness({
			extra: {
				now: () => 0,
				limits: {
					device: { capacity: 10, per_second: 1 },
					pair: { capacity: 10, per_second: 1 },
					unpaired: { capacity: 2, per_second: 0.5 },
				},
			},
		});
		const bad = () =>
			h?.app.inject({
				method: "GET",
				url: "/m/v1/me",
				headers: { authorization: `Bearer ${"x".repeat(43)}` },
			});
		expect((await bad())?.statusCode).toBe(401);
		expect((await bad())?.statusCode).toBe(401);
		const limited = await bad();
		expect(limited?.statusCode).toBe(429);
		expect(limited?.headers["retry-after"]).toBe("2");
		expect((await h.get("/me")).status).toBe(200);
	});

	test("the defaults leave a phone's ordinary use alone (a minute of polling and screens)", async () => {
		let now = 0;
		h = await harness({ extra: { now: () => now } });
		// Ask's poll once a second, events every five, and a screen of 10 loads every ten seconds.
		for (let second = 0; second < 60; second++) {
			now = second * 1_000;
			expect((await h.get("/me")).status).toBe(200);
			if (second % 5 === 0) expect((await h.get("/me")).status).toBe(200);
			if (second % 10 === 0)
				for (let i = 0; i < 10; i++)
					expect((await h.get("/me")).status).toBe(200);
		}
	});
});

describe("request ids and logs", () => {
	test("every answer carries its own request id; the caller's is never taken", async () => {
		h = await harness();
		const one = await h.app.inject({
			method: "GET",
			url: "/m/v1/healthz",
			headers: { "x-request-id": "caller-chosen\nforged" },
		});
		const two = await h.app.inject({ method: "GET", url: "/m/v1/nowhere" });
		const a = one.headers["x-request-id"];
		const b = two.headers["x-request-id"];
		expect(a).toMatch(UUID);
		expect(b).toMatch(UUID);
		expect(a).not.toBe(b);
	});

	test("a failed request is logged with its request id, never a token or a body", async () => {
		const log = recorder();
		h = await harness({ extra: { logger: log.logger } });
		(h.surface as unknown as { task: () => Promise<never> }).task =
			async () => {
				throw new TypeError("secret detail in the message");
			};
		const res = await h.app.inject({
			method: "GET",
			url: "/m/v1/ask/00000000-0000-4000-8000-000000000001?note=a-query-that-must-not-be-logged",
			headers: { authorization: `Bearer ${h.token}` },
		});
		expect(res.statusCode).toBe(500);
		expect(log.lines).toEqual([
			{
				level: "error",
				fields: {
					event: "phone_api_request_failed",
					route: "/m/v1/ask/:id",
					method: "GET",
					error_class: "TypeError",
					request_id: res.headers["x-request-id"],
				},
			},
		]);
		const text = JSON.stringify(log.lines);
		for (const never of [h.token, "secret detail", "a-query-that-must-not"])
			expect(text).not.toContain(never);
	});
});
