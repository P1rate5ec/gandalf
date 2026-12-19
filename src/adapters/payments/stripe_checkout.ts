import { payLinkHostsOf } from "./link_hosts.js";
import {
	type CheckoutRequest,
	type CheckoutSession,
	type PaymentFailure,
	type PaymentPort,
	type PaymentResult,
	SESSION_ID,
} from "./port.js";

/*
 * A hosted checkout page over a plain HTTPS API, in the shape of Stripe Checkout (D-181):
 *   POST /v1/checkout/sessions            form-encoded, bearer key, `Idempotency-Key`
 *   POST /v1/checkout/sessions/{id}/expire
 * mode=payment, one line item priced inline (`price_data`) at the exact amount in the currency's
 * minor units, the pay link's id as `client_reference_id` and `metadata[pay_link_id]`, and
 * `expires_at` in seconds. No SDK: only this file knows the wire format. It is written from the
 * provider's public documentation and has NEVER been run against the provider (docs/limitations.md,
 * FL-371); every test hands it a fetch of its own.
 *
 * Off unless the process is given a key (PAYMENTS_PROVIDER=stripe and STRIPE_SECRET_KEY, both set
 * by Bobby). The key goes into one header and nowhere else: never a log, an error or a result.
 */

export const STRIPE_API = "https://api.stripe.com";
const MAX_ANSWER = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHECKOUT_URL =
	/^https:\/\/[a-z0-9.-]+\.stripe\.com\/[\x21-\x7e]{1,2000}$/;

export interface StripeCheckoutOptions {
	readonly api_key: string;
	/** Where the customer lands after paying: a plain https address of the business's own. */
	readonly return_url: string;
	readonly base_url?: string;
	readonly fetch_impl?: typeof fetch;
	readonly timeout_ms?: number;
}

const oneLine = (text: string): string =>
	text
		.replace(/\p{Cc}+/gu, " ")
		.trim()
		.slice(0, 200);

const fail = <T>(code: PaymentFailure): PaymentResult<T> => ({
	ok: false,
	code,
});

const failureOf = (status: number): PaymentFailure =>
	status === 401 || status === 403
		? "not_configured"
		: status === 429 || status >= 500
			? "unavailable"
			: "rejected";

export class StripeCheckout implements PaymentPort {
	readonly provider = "stripe";
	readonly link_hosts = payLinkHostsOf("stripe");

	constructor(private readonly options: StripeCheckoutOptions) {
		if (!/^https:\/\/[^\s@]+$/.test(options.return_url))
			throw new Error("StripeCheckout: the return address must be https");
	}

	private async post(
		path: string,
		form: URLSearchParams,
		key: string,
	): Promise<PaymentResult<unknown>> {
		let response: Response;
		try {
			response = await (this.options.fetch_impl ?? fetch)(
				`${this.options.base_url ?? STRIPE_API}${path}`,
				{
					method: "POST",
					headers: {
						authorization: `Bearer ${this.options.api_key}`,
						"content-type": "application/x-www-form-urlencoded",
						"idempotency-key": key,
					},
					body: form.toString(),
					redirect: "error",
					signal: AbortSignal.timeout(this.options.timeout_ms ?? 10_000),
				},
			);
		} catch {
			return fail("unavailable");
		}
		if (response.status < 200 || response.status >= 300) {
			// The answer's words are not read: an error body is never kept or shown.
			await response.body?.cancel().catch(() => undefined);
			return fail(failureOf(response.status));
		}
		try {
			const text = await response.text();
			if (text.length > MAX_ANSWER) return fail("bad_answer");
			return { ok: true, value: JSON.parse(text) };
		} catch {
			return fail("bad_answer");
		}
	}

	async createCheckout(
		request: CheckoutRequest,
	): Promise<PaymentResult<CheckoutSession>> {
		const { reference, amount_minor, currency } = request;
		const description = oneLine(request.description);
		if (
			!UUID.test(reference) ||
			!Number.isSafeInteger(amount_minor) ||
			amount_minor <= 0 ||
			!/^[A-Z]{3}$/.test(currency) ||
			description === "" ||
			Number.isNaN(request.expires_at.getTime())
		)
			return fail("rejected");
		const form = new URLSearchParams({
			mode: "payment",
			client_reference_id: reference,
			"metadata[pay_link_id]": reference,
			"line_items[0][quantity]": "1",
			"line_items[0][price_data][currency]": currency.toLowerCase(),
			"line_items[0][price_data][unit_amount]": String(amount_minor),
			"line_items[0][price_data][product_data][name]": description,
			success_url: this.options.return_url,
			cancel_url: this.options.return_url,
			expires_at: String(Math.floor(request.expires_at.getTime() / 1000)),
		});
		const answer = await this.post(
			"/v1/checkout/sessions",
			form,
			`gandalf-pay-link-${reference}`,
		);
		if (!answer.ok) return answer;
		const body = answer.value as Record<string, unknown> | null;
		const id = body?.id;
		const url = body?.url;
		const expires = body?.expires_at;
		// What came back must be the page that was asked for: same amount, same currency, same link.
		if (
			typeof id !== "string" ||
			!SESSION_ID.test(id) ||
			typeof url !== "string" ||
			!CHECKOUT_URL.test(url) ||
			body?.amount_total !== amount_minor ||
			body?.currency !== currency.toLowerCase() ||
			body?.client_reference_id !== reference
		)
			return fail("bad_answer");
		return {
			ok: true,
			value: {
				session_id: id,
				url,
				expires_at:
					typeof expires === "number" && Number.isSafeInteger(expires)
						? new Date(expires * 1000)
						: request.expires_at,
			},
		};
	}

	async expireCheckout(session_id: string): Promise<PaymentResult<null>> {
		if (!SESSION_ID.test(session_id)) return fail("rejected");
		const answer = await this.post(
			`/v1/checkout/sessions/${session_id}/expire`,
			new URLSearchParams(),
			`gandalf-pay-link-expire-${session_id}`,
		);
		return answer.ok ? { ok: true, value: null } : answer;
	}
}
