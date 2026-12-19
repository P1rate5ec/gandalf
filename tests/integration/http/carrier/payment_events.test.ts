import { createHmac } from "node:crypto";
import { afterEach, expect, test } from "vitest";
import type { PaymentEvent } from "../../../../src/adapters/payments/port.js";
import { stripeWebhook } from "../../../../src/adapters/payments/stripe_webhook.js";
import { type Carrier, startCarrier } from "./fake_carrier.js";

/*
 * Lane payments (D-182): the carrier line takes a payment provider's signed event, writes it down
 * through its port, once, and does nothing else. Off (no secret) is 404; a bad signature is 403
 * with no words; a failure to write is 500 so the provider tries again.
 */

const SECRET = "whsec_test_secret_0123456789";
const NOW = new Date("2030-01-07T15:00:00.000Z");
const T = Math.floor(NOW.getTime() / 1000);
const LINK = "00000000-0000-4000-8000-0000000000aa";

let c: Carrier;
afterEach(async () => {
	await c?.close();
});

const paidEvent = (id = "evt_0001") =>
	JSON.stringify({
		id,
		type: "checkout.session.completed",
		data: {
			object: {
				id: "cs_test_0001",
				payment_status: "paid",
				client_reference_id: LINK,
				amount_total: 100000,
				currency: "cad",
			},
		},
	});

const sign = (raw: string, secret = SECRET) =>
	`t=${T},v1=${createHmac("sha256", secret).update(`${T}.${raw}`).digest("hex")}`;

const post = (raw: string, signature?: string) =>
	fetch(`http://127.0.0.1:${c.port}/payments/events`, {
		method: "POST",
		headers: {
			"content-type": "application/json; charset=utf-8",
			...(signature === undefined ? {} : { "stripe-signature": signature }),
		},
		body: raw,
	});

function withEvents(
	record: (event: PaymentEvent) => Promise<"recorded" | "duplicate">,
) {
	return startCarrier({
		deps: {
			payment_events: {
				webhook: stripeWebhook(SECRET, () => NOW),
				record,
			},
		},
	});
}

test("off without a signing secret: the route answers 404 and reads nothing", async () => {
	c = await startCarrier();
	const raw = paidEvent();
	expect((await post(raw, sign(raw))).status).toBe(404);
});

test("a signed paid event is written down once through the port and answered 200", async () => {
	const kept: PaymentEvent[] = [];
	const seen = new Set<string>();
	c = await withEvents(async (event) => {
		if (seen.has(event.event_id)) return "duplicate";
		seen.add(event.event_id);
		kept.push(event);
		return "recorded";
	});
	const raw = paidEvent();
	expect((await post(raw, sign(raw))).status).toBe(200);
	// The provider tells it again: still 200, still one.
	expect((await post(raw, sign(raw))).status).toBe(200);
	expect(kept).toEqual([
		{
			provider: "stripe",
			event_id: "evt_0001",
			kind: "checkout_paid",
			session_id: "cs_test_0001",
			reference: LINK,
			amount_minor: 100000,
			currency: "CAD",
		},
	]);
});

test("fail closed: no signature, a wrong one, a changed body, another secret are 403 with no words and nothing is written", async () => {
	const kept: PaymentEvent[] = [];
	c = await withEvents(async (event) => {
		kept.push(event);
		return "recorded";
	});
	const raw = paidEvent();
	for (const answer of [
		await post(raw),
		await post(raw, `t=${T},v1=${"0".repeat(64)}`),
		await post(raw.replace("100000", "1"), sign(raw)),
		await post(raw, sign(raw, "whsec_another_secret_000000")),
	]) {
		expect(answer.status).toBe(403);
		expect(await answer.text()).toBe("");
	}
	expect(kept).toEqual([]);
});

test("a verified event about something else is answered 200 and not written", async () => {
	const kept: PaymentEvent[] = [];
	c = await withEvents(async (event) => {
		kept.push(event);
		return "recorded";
	});
	const raw = JSON.stringify({
		id: "evt_0002",
		type: "customer.created",
		data: { object: { id: "cus_0001" } },
	});
	expect((await post(raw, sign(raw))).status).toBe(200);
	expect(kept).toEqual([]);
});

test("a failure to write the event is 500, so the provider tells it again", async () => {
	c = await withEvents(async () => {
		throw new Error("database down");
	});
	const raw = paidEvent();
	expect((await post(raw, sign(raw))).status).toBe(500);
});
