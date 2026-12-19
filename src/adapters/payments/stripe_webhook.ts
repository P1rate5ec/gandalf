import { createHmac, timingSafeEqual } from "node:crypto";
import {
	EVENT_ID,
	type PaymentEvent,
	type PaymentWebhookPort,
	SESSION_ID,
} from "./port.js";

/*
 * The payment provider's signed events, in the shape of Stripe's webhooks (D-181): the header
 * `Stripe-Signature: t=<seconds>,v1=<hex>[,v1=<hex>]`, HMAC-SHA256 over `<t>.<body as received>`
 * with the endpoint's signing secret (`whsec_...`). An event further from now than the tolerance
 * is refused as a replay. Fail closed: a missing header, a short secret, a body that is not the
 * signed bytes or not JSON is undefined, and the caller answers 403 with no words.
 *
 * Only two things are read from an event, and only what is listed here: that a checkout page was
 * paid in full (`checkout.session.completed` or `.async_payment_succeeded` with
 * `payment_status: "paid"`), or that it lapsed (`checkout.session.expired`). Card details are not
 * in these events and nothing else of the body is kept.
 */

const TOLERANCE_S = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAID_TYPES = new Set([
	"checkout.session.completed",
	"checkout.session.async_payment_succeeded",
]);

const field = (body: unknown, name: string): unknown =>
	typeof body === "object" && body !== null
		? (body as Record<string, unknown>)[name]
		: undefined;

function signedBy(secret: string, signed: string, header: string): boolean {
	const expected = createHmac("sha256", secret).update(signed).digest();
	let found = false;
	for (const entry of header.split(",").slice(0, 12)) {
		const [name, value, ...rest] = entry.trim().split("=");
		if (name !== "v1" || value === undefined || rest.length > 0) continue;
		if (!/^[0-9a-f]{64}$/.test(value)) continue;
		const given = Buffer.from(value, "hex");
		if (given.length === expected.length && timingSafeEqual(given, expected))
			found = true;
	}
	return found;
}

export function readStripeEvent(
	secret: string,
	now: () => Date,
	input: {
		readonly raw: string;
		readonly headers: Readonly<Record<string, string | undefined>>;
	},
): PaymentEvent | "ignored" | undefined {
	const header = input.headers["stripe-signature"];
	if (header === undefined || header.length > 2000) return undefined;
	if (!secret.startsWith("whsec_") || secret.length < 16) return undefined;
	const stamps = header
		.split(",")
		.map((entry) => entry.trim().split("="))
		.filter(([name]) => name === "t")
		.map(([, value]) => value);
	const [timestamp] = stamps;
	if (
		stamps.length !== 1 ||
		timestamp === undefined ||
		!/^\d{1,12}$/.test(timestamp)
	)
		return undefined;
	const age = Math.abs(now().getTime() / 1000 - Number(timestamp));
	if (age > TOLERANCE_S) return undefined;
	if (!signedBy(secret, `${timestamp}.${input.raw}`, header)) return undefined;
	let body: unknown;
	try {
		body = JSON.parse(input.raw);
	} catch {
		return undefined;
	}
	const event_id = field(body, "id");
	const type = field(body, "type");
	const session = field(field(body, "data"), "object");
	const session_id = field(session, "id");
	if (
		typeof event_id !== "string" ||
		!EVENT_ID.test(event_id) ||
		typeof type !== "string" ||
		typeof session_id !== "string" ||
		!SESSION_ID.test(session_id)
	)
		return "ignored";
	const paid = PAID_TYPES.has(type);
	if (!paid && type !== "checkout.session.expired") return "ignored";
	// Completed but not paid yet (a delayed method): its own event follows when the money is in.
	if (paid && field(session, "payment_status") !== "paid") return "ignored";
	const given =
		field(session, "client_reference_id") ??
		field(field(session, "metadata"), "pay_link_id");
	const amount = field(session, "amount_total");
	const currency = field(session, "currency");
	return {
		provider: "stripe",
		event_id,
		kind: paid ? "checkout_paid" : "checkout_expired",
		session_id,
		reference: typeof given === "string" && UUID.test(given) ? given : null,
		amount_minor:
			typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0
				? amount
				: null,
		currency:
			typeof currency === "string" && /^[A-Za-z]{3}$/.test(currency)
				? currency.toUpperCase()
				: null,
	};
}

export const stripeWebhook = (
	secret: string,
	now: () => Date,
): PaymentWebhookPort => ({
	provider: "stripe",
	read: (input) => readStripeEvent(secret, now, input),
});
