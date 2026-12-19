import { describe, expect, test } from "vitest";
import {
	paymentPortOf,
	paymentWebhookOf,
} from "../../../src/adapters/payments/from_settings.js";
import { StripeCheckout } from "../../../src/adapters/payments/stripe_checkout.js";
import { loadEnv, SECRET_KEYS } from "../../../src/config/env.js";
import { paymentsSettings } from "../../../src/config/payments_env.js";

const KEY = "sk_test_ABCDEFGH12345678";
const HOOK = "whsec_test_secret_0123456789";
const RETURN = "https://example.test/thanks";
const now = () => new Date("2030-01-07T15:00:00.000Z");

describe("payment settings (D-181)", () => {
	test("off by default: no port, no webhook, no problem", () => {
		const { settings, problems } = paymentsSettings({});
		expect(settings).toEqual({ provider: "off" });
		expect(problems).toEqual([]);
		expect(paymentPortOf(settings)).toBeUndefined();
		expect(paymentWebhookOf(settings, now)).toBeUndefined();
		// A key alone switches nothing on.
		const keyOnly = paymentsSettings({
			STRIPE_SECRET_KEY: KEY,
			STRIPE_WEBHOOK_SECRET: HOOK,
			PAYMENTS_RETURN_URL: RETURN,
		});
		expect(paymentPortOf(keyOnly.settings)).toBeUndefined();
		expect(paymentWebhookOf(keyOnly.settings, now)).toBeUndefined();
	});

	test("stripe with its key and return address builds the HTTP port; building calls nothing", () => {
		let called = 0;
		const { settings, problems } = paymentsSettings({
			PAYMENTS_PROVIDER: "stripe",
			STRIPE_SECRET_KEY: KEY,
			STRIPE_WEBHOOK_SECRET: HOOK,
			PAYMENTS_RETURN_URL: RETURN,
		});
		expect(problems).toEqual([]);
		const port = paymentPortOf(settings, {
			fetch_impl: async () => {
				called++;
				return new Response("{}");
			},
		});
		expect(port).toBeInstanceOf(StripeCheckout);
		expect(paymentWebhookOf(settings, now)?.provider).toBe("stripe");
		expect(called).toBe(0);
	});

	test("fail closed: stripe without its key or return address makes no port and names what is missing, never a value", () => {
		const { settings, problems } = paymentsSettings({
			PAYMENTS_PROVIDER: "stripe",
		});
		expect(paymentPortOf(settings)).toBeUndefined();
		expect(paymentWebhookOf(settings, now)).toBeUndefined();
		expect(problems).toEqual([
			"STRIPE_SECRET_KEY is required with PAYMENTS_PROVIDER=stripe",
			"PAYMENTS_RETURN_URL is required with PAYMENTS_PROVIDER=stripe",
		]);
	});

	test("a value that is not right is refused by name, and payments stay off", () => {
		const bad = paymentsSettings({
			PAYMENTS_PROVIDER: "stripe",
			STRIPE_SECRET_KEY: "pk_test_publishable_key_1234",
			PAYMENTS_RETURN_URL: "http://example.test/thanks",
		});
		expect(bad.settings).toEqual({ provider: "off" });
		expect(bad.problems).toEqual([
			"STRIPE_SECRET_KEY is not valid",
			"PAYMENTS_RETURN_URL is not valid",
		]);
		expect(bad.problems.join(" ")).not.toContain("pk_test");
		expect(paymentsSettings({ PAYMENTS_PROVIDER: "paypal" }).problems).toEqual([
			"PAYMENTS_PROVIDER is not valid",
		]);
	});

	test("the key and the signing secret are secrets: redacted when the environment is shown", () => {
		expect(SECRET_KEYS).toContain("STRIPE_SECRET_KEY");
		expect(SECRET_KEYS).toContain("STRIPE_WEBHOOK_SECRET");
		const env = loadEnv({
			PAYMENTS_PROVIDER: "stripe",
			STRIPE_SECRET_KEY: KEY,
			STRIPE_WEBHOOK_SECRET: HOOK,
		});
		const shown = JSON.stringify(env);
		expect(shown).not.toContain(KEY);
		expect(shown).not.toContain(HOOK);
	});
});
