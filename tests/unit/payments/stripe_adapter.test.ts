import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import { FakePayments } from "../../../src/adapters/payments/fake.js";
import { StripeCheckout } from "../../../src/adapters/payments/stripe_checkout.js";
import { readStripeEvent } from "../../../src/adapters/payments/stripe_webhook.js";

// No test here reaches a provider: every request goes to a fetch written in this file.
const KEY = "sk_test_not_a_real_key_0000";
const LINK = "11111111-2222-4333-8444-555555555555";
const EXPIRES = new Date("2030-01-02T12:00:00Z");
const REQUEST = {
	reference: LINK,
	amount_minor: 250_001,
	currency: "CAD",
	description: "Invoice 12, Example Build Co",
	expires_at: EXPIRES,
};

type Call = { url: string; init: RequestInit };
const fetcher = (answer: () => Response | Promise<Response>) => {
	const calls: Call[] = [];
	const impl = (async (url: unknown, init?: RequestInit) => {
		calls.push({ url: String(url), init: init ?? {} });
		return answer();
	}) as typeof fetch;
	return { calls, impl };
};
const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status });
const SESSION = {
	id: "cs_test_a1B2",
	url: "https://checkout.stripe.com/c/pay/cs_test_a1B2#abc",
	amount_total: 250_001,
	currency: "cad",
	client_reference_id: LINK,
	expires_at: 1_893_585_600,
};

// FL-371: the hosted-checkout adapter (Stripe Checkout's shape), never run against the provider.
describe("StripeCheckout", () => {
	test("asks for one page at the exact amount, with the link's id, and reads the page back", async () => {
		const f = fetcher(() => json(SESSION));
		const stripe = new StripeCheckout({
			api_key: KEY,
			return_url: "https://example.test/thanks",
			fetch_impl: f.impl,
		});
		expect(await stripe.createCheckout(REQUEST)).toEqual({
			ok: true,
			value: {
				session_id: "cs_test_a1B2",
				url: SESSION.url,
				expires_at: new Date(1_893_585_600_000),
			},
		});
		expect(f.calls).toHaveLength(1);
		const [call] = f.calls;
		expect(call?.url).toBe("https://api.stripe.com/v1/checkout/sessions");
		const headers = call?.init.headers as Record<string, string>;
		expect(headers.authorization).toBe(`Bearer ${KEY}`);
		expect(headers["idempotency-key"]).toBe(`gandalf-pay-link-${LINK}`);
		expect(call?.init.redirect).toBe("error");
		const form = new URLSearchParams(String(call?.init.body));
		expect(Object.fromEntries(form)).toEqual({
			mode: "payment",
			client_reference_id: LINK,
			"metadata[pay_link_id]": LINK,
			"line_items[0][quantity]": "1",
			"line_items[0][price_data][currency]": "cad",
			"line_items[0][price_data][unit_amount]": "250001",
			"line_items[0][price_data][product_data][name]":
				"Invoice 12, Example Build Co",
			success_url: "https://example.test/thanks",
			cancel_url: "https://example.test/thanks",
			expires_at: String(EXPIRES.getTime() / 1000),
		});
	});

	test("a page that is not the one asked for is refused: other amount, currency, link or address", async () => {
		for (const wrong of [
			{ amount_total: 250_000 },
			{ currency: "usd" },
			{ client_reference_id: "someone-else" },
			{ url: "https://checkout.stripe.com.evil.test/c/pay" },
			{ url: "http://checkout.stripe.com/c/pay" },
			{ id: "../x" },
		]) {
			const stripe = new StripeCheckout({
				api_key: KEY,
				return_url: "https://example.test/thanks",
				fetch_impl: fetcher(() => json({ ...SESSION, ...wrong })).impl,
			});
			expect(
				await stripe.createCheckout(REQUEST),
				JSON.stringify(wrong),
			).toEqual({ ok: false, code: "bad_answer" });
		}
	});

	test("failures are told by kind and never carry the key or the provider's words", async () => {
		const cases: [() => Response, string][] = [
			[() => json({ error: { message: `bad ${KEY}` } }, 401), "not_configured"],
			[() => json({ error: {} }, 400), "rejected"],
			[() => json({}, 429), "unavailable"],
			[() => json({}, 503), "unavailable"],
			[() => new Response("<html>", { status: 200 }), "bad_answer"],
			[
				() => {
					throw new Error(`network down ${KEY}`);
				},
				"unavailable",
			],
		];
		for (const [answer, code] of cases) {
			const stripe = new StripeCheckout({
				api_key: KEY,
				return_url: "https://example.test/thanks",
				fetch_impl: fetcher(answer).impl,
			});
			const result = await stripe.createCheckout(REQUEST);
			expect(result).toEqual({ ok: false, code });
			expect(JSON.stringify(result)).not.toContain(KEY);
		}
	});

	test("nothing is sent for an amount, currency or reference that is not right", async () => {
		const f = fetcher(() => json(SESSION));
		const stripe = new StripeCheckout({
			api_key: KEY,
			return_url: "https://example.test/thanks",
			fetch_impl: f.impl,
		});
		for (const bad of [
			{ amount_minor: 0 },
			{ amount_minor: 10.5 },
			{ amount_minor: -5 },
			{ currency: "cad" },
			{ reference: "not-a-uuid" },
			{ description: " \n " },
		])
			expect(await stripe.createCheckout({ ...REQUEST, ...bad })).toEqual({
				ok: false,
				code: "rejected",
			});
		expect(await stripe.expireCheckout("cs/../../x")).toEqual({
			ok: false,
			code: "rejected",
		});
		expect(f.calls).toHaveLength(0);
		expect(
			() => new StripeCheckout({ api_key: KEY, return_url: "http://x.test" }),
		).toThrow();
	});

	test("closing a page posts to that page's expire address", async () => {
		const f = fetcher(() => json({ id: "cs_test_a1B2", status: "expired" }));
		const stripe = new StripeCheckout({
			api_key: KEY,
			return_url: "https://example.test/thanks",
			fetch_impl: f.impl,
		});
		expect(await stripe.expireCheckout("cs_test_a1B2")).toEqual({
			ok: true,
			value: null,
		});
		expect(f.calls[0]?.url).toBe(
			"https://api.stripe.com/v1/checkout/sessions/cs_test_a1B2/expire",
		);
	});
});

const SECRET = "whsec_test_secret_not_real_0000";
const NOW = new Date("2030-01-01T12:00:00Z");
const T = NOW.getTime() / 1000;
const sign = (raw: string, t = T, secret = SECRET) =>
	`t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
const event = (over: Record<string, unknown> = {}, session = {}) =>
	JSON.stringify({
		id: "evt_1AbC",
		type: "checkout.session.completed",
		data: {
			object: {
				id: "cs_test_a1B2",
				payment_status: "paid",
				amount_total: 250_001,
				currency: "cad",
				client_reference_id: LINK,
				...session,
			},
		},
		...over,
	});
const read = (raw: string, signature: string | undefined, now = NOW) =>
	readStripeEvent(SECRET, () => now, {
		raw,
		headers: { "stripe-signature": signature },
	});

// FL-372: the provider's events are taken only with its signature, and fail closed.
describe("readStripeEvent", () => {
	test("a signed paid event is read as the page, the link, the amount and the currency", () => {
		const raw = event();
		expect(read(raw, sign(raw))).toEqual({
			provider: "stripe",
			event_id: "evt_1AbC",
			kind: "checkout_paid",
			session_id: "cs_test_a1B2",
			reference: LINK,
			amount_minor: 250_001,
			currency: "CAD",
		});
		// A second signature beside the right one (the provider's key rotation) is fine.
		expect(read(raw, `${sign(raw)},v1=${"0".repeat(64)}`)).not.toBeUndefined();
	});

	test("a lapsed page is read; other events and an unpaid completion are ignored", () => {
		const lapsed = event({ type: "checkout.session.expired" });
		expect(read(lapsed, sign(lapsed))).toMatchObject({
			kind: "checkout_expired",
		});
		const other = event({ type: "payment_intent.created" });
		expect(read(other, sign(other))).toBe("ignored");
		const unpaid = event({}, { payment_status: "unpaid" });
		expect(read(unpaid, sign(unpaid))).toBe("ignored");
	});

	test("refused: no signature, a wrong one, a changed body, another secret, an old or future stamp", () => {
		const raw = event();
		expect(read(raw, undefined)).toBeUndefined();
		expect(read(raw, "")).toBeUndefined();
		expect(read(raw, `t=${T},v1=${"0".repeat(64)}`)).toBeUndefined();
		expect(read(`${raw} `, sign(raw))).toBeUndefined();
		expect(
			read(raw, sign(raw, T, "whsec_another_secret_000000")),
		).toBeUndefined();
		expect(read(raw, sign(raw, T - 301))).toBeUndefined();
		expect(read(raw, sign(raw, T + 301))).toBeUndefined();
		expect(read(raw, `${sign(raw)},t=${T - 1}`)).toBeUndefined();
		expect(read("not json", sign("not json"))).toBeUndefined();
		// A secret that is not one refuses everything.
		expect(
			readStripeEvent("", () => NOW, {
				raw,
				headers: { "stripe-signature": sign(raw, T, "") },
			}),
		).toBeUndefined();
	});

	test("what is not a link id, an amount or a currency is null, never a guess", () => {
		const raw = event(
			{},
			{ client_reference_id: "x", amount_total: "250001", currency: 5 },
		);
		expect(read(raw, sign(raw))).toMatchObject({
			reference: null,
			amount_minor: null,
			currency: null,
		});
	});
});

describe("FakePayments", () => {
	test("hands out a made-up page and remembers what was asked", async () => {
		const fake = new FakePayments();
		const made = await fake.createCheckout(REQUEST);
		expect(made).toEqual({
			ok: true,
			value: {
				session_id: "cs_fake_0001",
				url: "https://pay.example.test/c/cs_fake_0001",
				expires_at: EXPIRES,
			},
		});
		expect(fake.created).toEqual([REQUEST]);
		fake.failNext = ["unavailable"];
		expect(await fake.createCheckout(REQUEST)).toEqual({
			ok: false,
			code: "unavailable",
		});
	});
});
