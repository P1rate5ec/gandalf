// Lane payments (D-181, D-182): "Send pay link" on the phone's invoice, and the link's state.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FakePayments } from "../../../src/adapters/payments/fake.js";
import {
	invoicePayLinks,
	outboundMessages,
	payments,
} from "../../../src/db/schema.js";
import { openSignals, wordsFor } from "../../../src/owner/push/signals.js";
import { recordPaymentEvent } from "../../../src/services/payments/events.js";
import { type Harness, harness, INVOICE, seed } from "./support.js";

let h: Harness;
let fake: FakePayments;
beforeEach(async () => {
	fake = new FakePayments();
	h = await harness({ extra: { payments: fake } });
	await seed(h.deps);
});
afterEach(async () => {
	await h.close();
});

const seen = { number: 0, total_minor: 250_001, balance_minor: 250_001 };
const ask = async (over: Record<string, unknown> = {}, on: Harness = h) => {
	const inv = (await on.get(`/invoices/${INVOICE}`)).body;
	return on.post(`/invoices/${INVOICE}/pay-link`, {
		...seen,
		number: inv.number,
		channel: "sms",
		...over,
	});
};

describe("phone: pay link", () => {
	test("none at first; online payment is shown as on when a provider is set up", async () => {
		const inv = (await h.get(`/invoices/${INVOICE}`)).body;
		expect(inv.pay_link).toEqual({
			state: "none",
			available: true,
			amount: null,
			created_at: null,
			expires_at: null,
			settled_at: null,
			seen: true,
		});
	});

	test("makes a page for the remaining balance and queues the message for approval; the link state is waiting", async () => {
		const made = await ask();
		expect(made.status).toBe(200);
		expect(made.body).toMatchObject({
			invoice_id: INVOICE,
			amount: { minor: 250_001, currency: "CAD" },
		});
		expect(fake.created).toHaveLength(1);
		expect(fake.created[0]?.amount_minor).toBe(250_001);
		const [message] = await h.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, made.body.message_id));
		expect(message?.status).toBe("pending_approval");
		expect(message?.body).toContain("https://pay.example.test/c/");
		const inv = (await h.get(`/invoices/${INVOICE}`)).body;
		expect(inv.pay_link).toMatchObject({
			state: "waiting",
			available: true,
			amount: { minor: 250_001, currency: "CAD" },
		});
	});

	test("refused: a stale total or balance (409 changed), a bad body (400), a channel that is not written (400); nothing is made", async () => {
		expect((await ask({ total_minor: 1 })).body.error).toBe("changed");
		expect((await ask({ balance_minor: 1 })).body.error).toBe("changed");
		expect((await ask({ channel: "paper" })).status).toBe(400);
		expect((await ask({ balance_minor: 1.5 })).status).toBe(400);
		expect((await ask({ card_number: "4242" })).status).toBe(400);
		expect(fake.created).toEqual([]);
		expect(await h.deps.db.select().from(invoicePayLinks)).toEqual([]);
	});

	test("off without a provider: 409 payments_off, and the detail says it is not available", async () => {
		const off = await harness();
		await seed(off.deps);
		try {
			const answer = await ask({}, off);
			expect(answer.status).toBe(409);
			expect(answer.body.error).toBe("payments_off");
			expect(
				(await off.get(`/invoices/${INVOICE}`)).body.pay_link,
			).toMatchObject({ state: "none", available: false });
		} finally {
			await off.close();
		}
	});

	test("a provider's paid event is settled when the invoice is read: paid online, recorded like a manual payment, then marked seen", async () => {
		const made = (await ask()).body;
		const [link] = await h.deps.db.select().from(invoicePayLinks);
		await recordPaymentEvent(h.deps, {
			provider: "fake",
			event_id: "evt_phone_1",
			kind: "checkout_paid",
			session_id: link?.sessionId ?? "",
			reference: made.link_id,
			amount_minor: 250_001,
			currency: "CAD",
		});
		const inv = (await h.get(`/invoices/${INVOICE}`)).body;
		expect(inv.state).toBe("paid");
		expect(inv.balance).toEqual({ minor: 0, currency: "CAD" });
		expect(inv.pay_link).toMatchObject({ state: "paid_online", seen: false });
		expect(inv.payments).toEqual([
			expect.objectContaining({
				amount: { minor: 250_001, currency: "CAD" },
				method: "card_online",
			}),
		]);
		expect(await h.deps.db.select().from(payments)).toHaveLength(1);
		expect(
			(await h.post(`/invoices/${INVOICE}/pay-link/seen`, {})).body,
		).toEqual({ seen: 1 });
		expect((await h.get(`/invoices/${INVOICE}`)).body.pay_link).toMatchObject({
			state: "paid_online",
			seen: true,
		});
	});

	test("the owner is told: a card on Today and a push signal in fixed words, until the invoice is opened and marked seen", async () => {
		const made = (await ask()).body;
		const [link] = await h.deps.db.select().from(invoicePayLinks);
		await recordPaymentEvent(h.deps, {
			provider: "fake",
			event_id: "evt_phone_2",
			kind: "checkout_paid",
			session_id: link?.sessionId ?? "",
			reference: made.link_id,
			amount_minor: 250_001,
			currency: "CAD",
		});
		// Today settles the event itself: nobody had to open the invoice first.
		const today = (await h.get("/today")).body;
		const card = today.needs_you.find((n: { id: string }) =>
			n.id.startsWith("pay_link:"),
		);
		expect(card).toMatchObject({
			kind: "invoice",
			link: { tab: "money", id: INVOICE },
		});
		expect(card.title).toMatch(/^Invoice \d+ was paid online$/);
		const sources = {
			services: h.deps,
			surface: h.surface,
			messages: undefined,
		};
		const signals = (await openSignals(sources)).filter(
			(s) => s.kind === "payment",
		);
		expect(signals).toEqual([
			expect.objectContaining({
				kind: "payment",
				urgent: false,
				link: { tab: "money", id: INVOICE },
			}),
		]);
		// No amount, name or number on a lock screen.
		expect(wordsFor(signals).body).toBe("A payment came in online.");
		await h.post(`/invoices/${INVOICE}/pay-link/seen`, {});
		expect(
			(await openSignals(sources)).filter((s) => s.kind === "payment"),
		).toEqual([]);
		expect(
			(await h.get("/today")).body.needs_you.filter((n: { id: string }) =>
				n.id.startsWith("pay_link:"),
			),
		).toEqual([]);
	});
});

// FL-411: a void on the phone closes the cancelled link's page at the provider right away.
test("phone: a void closes the open link's page at the provider", async () => {
	expect((await ask()).status).toBe(200);
	const inv = (await h.get(`/invoices/${INVOICE}`)).body;
	const voided = await h.post(`/invoices/${INVOICE}/void`, {
		total_minor: inv.total.minor,
		number: inv.number,
	});
	expect(voided.status).toBe(200);
	expect(fake.expired).toEqual(["cs_fake_0001"]);
});
