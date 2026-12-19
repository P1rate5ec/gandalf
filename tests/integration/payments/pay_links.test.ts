import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FakePayments } from "../../../src/adapters/payments/fake.js";
import type { PaymentEvent } from "../../../src/adapters/payments/port.js";
import {
	auditEvents,
	invoicePayLinks,
	invoices,
	outboundMessages,
	paymentEventOutcomes,
	paymentProviderEvents,
	payments,
} from "../../../src/db/schema.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import {
	getInvoice,
	issueInvoice,
	recordPayment,
	setInvoiceDisputed,
	voidInvoice,
} from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	approveOutboundMessage,
	listWaitingMessages,
} from "../../../src/services/owner/outbound_approval.js";
import { closeCancelledPages } from "../../../src/services/payments/close_pages.js";
import { recordPaymentEvent } from "../../../src/services/payments/events.js";
import {
	createPayLink,
	markOnlinePaymentsSeen,
	payLinkOf,
	unseenOnlinePayments,
} from "../../../src/services/payments/pay_links.js";
import { settlePaymentEvents } from "../../../src/services/payments/settle.js";
import { must } from "../follow_ups/support.js";
import { CONFIG, customer, ownerLine, releaseAll } from "../office/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

let deps: TestDeps;
let fake: FakePayments;
let invoice_id: string;
let seen: { invoice_id: string; number: number; total_minor: number };

/** An issued invoice of 1,000.00 CAD, handed over on paper. */
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	fake = new FakePayments();
	const who = await customer(deps);
	const made = await must(
		draftInvoiceFromLines(
			deps,
			{
				contact_id: who.contact_id,
				job_id: "",
				kind: "other",
				title: "Deck repair",
				lines: [ownerLine({ quantity: "1", amount: "1000" })],
			},
			OWNER_PAGE,
		),
	);
	invoice_id = made.invoice_id;
	seen = {
		invoice_id,
		number: made.number,
		total_minor: made.total_minor,
	};
	await must(
		issueInvoice(deps, { ...seen, due_on: "2030-06-30", channel: "paper" }),
	);
});
afterEach(() => deps.close());

const ask = (over: Record<string, unknown> = {}) =>
	createPayLink(deps, fake, {
		...seen,
		balance_minor: 100_000,
		channel: "sms",
		...over,
	});

let n = 0;
const paid = (
	link: { link_id: string },
	over: Partial<PaymentEvent> = {},
): PaymentEvent => ({
	provider: "fake",
	event_id: `evt_${++n}_abc`,
	kind: "checkout_paid",
	session_id: fake.created.length
		? `cs_fake_${String(fake.created.length).padStart(4, "0")}`
		: "cs_fake_0001",
	reference: link.link_id,
	amount_minor: 100_000,
	currency: "CAD",
	...over,
});

// FL-370: the owner asks for a pay link; the amount is pricing's; the message waits for his yes.
describe("createPayLink", () => {
	test("makes one page for exactly what is owed and queues the message for approval; nothing is sent", async () => {
		const made = await must(ask());
		expect(made).toMatchObject({
			invoice_id,
			amount_minor: 100_000,
			currency: "CAD",
		});
		expect(fake.created).toEqual([
			{
				reference: made.link_id,
				amount_minor: 100_000,
				currency: "CAD",
				description: `Invoice ${seen.number}, Example Build Co`,
				expires_at: new Date(deps.clock.now().getTime() + 23 * 3_600_000),
			},
		]);
		const [message] = await deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, made.message_id));
		expect(message).toMatchObject({
			status: "pending_approval",
			channel: "sms",
			toAddress: "+14165550123",
			template: "invoice_pay_link",
			sentAt: null,
		});
		expect(message?.body).toContain(
			`Example Build Co: you can pay invoice no. ${seen.number} online, $1,000.00 CAD still owed:`,
		);
		expect(message?.body).toContain("https://pay.example.test/c/cs_fake_0001");
		expect(message?.body).toContain("The link works until ");
		expect(message?.body).toContain("Please never send a card number");
		expect((await listWaitingMessages(deps)).map((m) => m.id)).toEqual([
			made.message_id,
		]);
		expect(await payLinkOf(deps, invoice_id)).toMatchObject({
			state: "waiting",
			amount_minor: 100_000,
			currency: "CAD",
		});
		// The owner's yes: approved, and still not sent by anything here.
		await releaseAll(deps);
		expect((await payLinkOf(deps, invoice_id)).state).toBe("approved");
		const actions = (await deps.db.select().from(auditEvents)).map(
			(a) => a.action,
		);
		expect(actions).toContain("pay_link_queued");
	});

	test("the link is for the remaining balance after a part payment", async () => {
		await must(
			recordPayment(deps, {
				invoice_id,
				amount: "250.00",
				method: "cash",
				received_on: "2029-01-01",
			}),
		);
		expect(await ask()).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
		const made = await must(ask({ balance_minor: 75_000 }));
		expect(made.amount_minor).toBe(75_000);
		expect(fake.created.map((c) => c.amount_minor)).toEqual([75_000]);
	});

	test("fails closed: no provider, a provider failure, a stale total, an invoice not owed; the provider is not called and nothing waits", async () => {
		expect(
			await createPayLink(deps, undefined, {
				...seen,
				balance_minor: 100_000,
				channel: "sms",
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		for (const code of [
			"unavailable",
			"not_configured",
			"bad_answer",
		] as const) {
			fake.failNext = [code];
			expect(await ask()).toMatchObject({
				ok: false,
				error: { code: "not_allowed" },
			});
		}
		expect(await ask({ total_minor: 99_999 })).toMatchObject({ ok: false });
		expect(await ask({ number: seen.number + 1 })).toMatchObject({
			ok: false,
		});
		expect(await ask({ invoice_id: "nope" })).toMatchObject({
			ok: false,
			error: { code: "not_found" },
		});
		expect(fake.created).toEqual([]);
		await must(voidInvoice(deps, seen));
		expect(await ask()).toMatchObject({
			ok: false,
			error: { code: "invalid_transition" },
		});
		expect(fake.created).toEqual([]);
		expect(await deps.db.select().from(invoicePayLinks)).toEqual([]);
		expect(await listWaitingMessages(deps)).toEqual([]);
		expect((await payLinkOf(deps, invoice_id)).state).toBe("none");
	});

	test("a contact with no address for the channel: nothing is kept and the page is closed again", async () => {
		const who = await customer(deps, {
			phoneE164: "+14165550199",
			email: null,
		});
		const other = await must(
			draftInvoiceFromLines(
				deps,
				{
					contact_id: who.contact_id,
					job_id: "",
					kind: "other",
					title: "Fence",
					lines: [ownerLine({ quantity: "1", amount: "50" })],
				},
				OWNER_PAGE,
			),
		);
		const s = {
			invoice_id: other.invoice_id,
			number: other.number,
			total_minor: other.total_minor,
		};
		await must(
			issueInvoice(deps, { ...s, due_on: "2030-06-30", channel: "paper" }),
		);
		expect(
			await createPayLink(deps, fake, {
				...s,
				balance_minor: 5_000,
				channel: "email",
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(fake.expired).toEqual(["cs_fake_0001"]);
		expect(await deps.db.select().from(invoicePayLinks)).toEqual([]);
	});

	test("a second link replaces the first: one open link, the old message can no longer be released, the old page is closed", async () => {
		const first = await must(ask());
		const second = await must(ask({ channel: "email" }));
		const links = await deps.db.select().from(invoicePayLinks);
		expect(links.map((l) => [l.id, l.status]).sort()).toEqual(
			[
				[first.link_id, "cancelled"],
				[second.link_id, "open"],
			].sort(),
		);
		expect(fake.expired).toEqual(["cs_fake_0001"]);
		expect((await listWaitingMessages(deps)).map((m) => m.id)).toEqual([
			second.message_id,
		]);
		expect(
			await approveOutboundMessage(deps, {
				message_id: first.message_id,
				by: "owner",
			}),
		).toMatchObject({ ok: false });
	});

	test("a payment recorded by hand, or a void, closes the open link and withdraws its unsent message", async () => {
		const made = await must(ask());
		await must(
			recordPayment(deps, {
				invoice_id,
				amount: "10.00",
				method: "cash",
				received_on: "2029-01-01",
			}),
		);
		const [link] = await deps.db.select().from(invoicePayLinks);
		expect(link?.status).toBe("cancelled");
		expect(await listWaitingMessages(deps)).toEqual([]);
		expect((await payLinkOf(deps, invoice_id)).state).toBe("none");
		expect(made.link_id).toBe(link?.id);
	});
});

// FL-372 / FL-373: the provider's event is written down once, and applied once, by the owner's side.
describe("a provider's event", () => {
	test("paid: recorded on the invoice exactly like a payment entered by hand, and news for the owner", async () => {
		const made = await must(ask());
		await releaseAll(deps);
		expect(await recordPaymentEvent(deps, paid(made))).toBe("recorded");
		// Written down only: the public side touches no invoice.
		expect((await getInvoice(deps, invoice_id))?.paid_minor).toBe(0);
		expect(await settlePaymentEvents(deps)).toEqual({
			applied: 1,
			unapplied: 0,
			lapsed: 0,
			unmatched: 0,
		});
		const invoice = await getInvoice(deps, invoice_id);
		expect(invoice).toMatchObject({
			state: "paid",
			paid_minor: 100_000,
			due_minor: 0,
		});
		expect(invoice?.payments).toMatchObject([
			{
				amount_minor: 100_000,
				currency: "CAD",
				method: "card_online",
				reversed: false,
				reverses_id: null,
			},
		]);
		const [row] = await deps.db.select().from(payments);
		expect(row?.recordedBy).toBe("payment_provider");
		const [closed] = await deps.db
			.select({ closedAt: invoices.closedAt })
			.from(invoices)
			.where(eq(invoices.id, invoice_id));
		expect(closed?.closedAt).not.toBeNull();
		expect(await payLinkOf(deps, invoice_id)).toMatchObject({
			state: "paid_online",
			seen: false,
		});
		expect(await unseenOnlinePayments(deps)).toEqual([
			expect.objectContaining({
				link_id: made.link_id,
				invoice_id,
				applied: true,
			}),
		]);
		const audit = await deps.db.select().from(auditEvents);
		expect(
			audit.filter((a) => a.action === "payment_recorded").at(-1),
		).toMatchObject({
			actorType: "system",
			entityId: invoice_id,
			data: { amount_minor: 100_000, method: "card_online" },
		});
		expect(await markOnlinePaymentsSeen(deps, invoice_id)).toEqual({
			ok: true,
			value: { seen: 1 },
		});
		expect(await unseenOnlinePayments(deps)).toEqual([]);
	});

	test("idempotent by event id: the same event told twice is one payment", async () => {
		const made = await must(ask());
		const event = paid(made);
		expect(await recordPaymentEvent(deps, event)).toBe("recorded");
		expect(await recordPaymentEvent(deps, event)).toBe("duplicate");
		await settlePaymentEvents(deps);
		expect(await recordPaymentEvent(deps, event)).toBe("duplicate");
		expect(await settlePaymentEvents(deps)).toEqual({
			applied: 0,
			unapplied: 0,
			lapsed: 0,
			unmatched: 0,
		});
		expect(await deps.db.select().from(payments)).toHaveLength(1);
		expect(await deps.db.select().from(paymentProviderEvents)).toHaveLength(1);
		// Another event id for the same page (the provider's second kind of "paid"): not paid twice.
		await recordPaymentEvent(deps, paid(made));
		expect((await settlePaymentEvents(deps)).unapplied).toBe(1);
		expect(await deps.db.select().from(payments)).toHaveLength(1);
		expect((await getInvoice(deps, invoice_id))?.paid_minor).toBe(100_000);
		expect((await payLinkOf(deps, invoice_id)).state).toBe("paid_online");
	});

	test("never applied: another amount, another currency, no amount, a link id that is not this link's", async () => {
		const made = await must(ask());
		const cases: [Partial<PaymentEvent>, string, string | null][] = [
			[{ amount_minor: 99_999 }, "unapplied", "amount_differs"],
			[{ currency: "USD" }, "unapplied", "amount_differs"],
			[{ amount_minor: null }, "unapplied", "amount_differs"],
			[{ amount_minor: 2 ** 40 }, "unapplied", "amount_differs"],
			[
				{ reference: "99999999-9999-4999-8999-999999999999" },
				"unmatched",
				null,
			],
			[{ session_id: "cs_fake_9999" }, "unmatched", null],
		];
		for (const [over] of cases)
			await recordPaymentEvent(deps, paid(made, over));
		await settlePaymentEvents(deps);
		const outcomes = await deps.db
			.select({
				outcome: paymentEventOutcomes.outcome,
				reason: paymentEventOutcomes.reason,
			})
			.from(paymentEventOutcomes)
			.innerJoin(
				paymentProviderEvents,
				eq(paymentProviderEvents.id, paymentEventOutcomes.eventId),
			)
			.orderBy(paymentProviderEvents.eventId);
		expect(outcomes.map((o) => [o.outcome, o.reason])).toEqual(
			cases.map(([, outcome, reason]) => [outcome, reason]),
		);
		expect(await deps.db.select().from(payments)).toEqual([]);
		expect(await getInvoice(deps, invoice_id)).toMatchObject({
			state: "issued",
			paid_minor: 0,
		});
		// Money came in that is not on the invoice: the owner is told.
		expect(await payLinkOf(deps, invoice_id)).toMatchObject({
			state: "paid_unapplied",
			seen: false,
		});
		expect(await unseenOnlinePayments(deps)).toEqual([
			expect.objectContaining({
				link_id: made.link_id,
				invoice_id,
				applied: false,
			}),
		]);
	});

	test("an invoice paid by hand meanwhile is not paid twice: the online payment is kept unapplied for the owner", async () => {
		const made = await must(ask());
		await must(
			recordPayment(deps, {
				invoice_id,
				amount: "1000.00",
				method: "cheque",
				received_on: "2029-01-01",
			}),
		);
		await recordPaymentEvent(deps, paid(made));
		expect((await settlePaymentEvents(deps)).unapplied).toBe(1);
		expect(await deps.db.select().from(payments)).toHaveLength(1);
		expect(await getInvoice(deps, invoice_id)).toMatchObject({
			state: "paid",
			paid_minor: 100_000,
		});
		expect((await payLinkOf(deps, invoice_id)).state).toBe("paid_unapplied");
		const [outcome] = await deps.db.select().from(paymentEventOutcomes);
		expect(outcome).toMatchObject({ outcome: "unapplied", reason: "not_owed" });
	});

	test("a lapsed page: the link is expired, the invoice untouched; a late lapse after payment changes nothing", async () => {
		const made = await must(ask());
		await recordPaymentEvent(
			deps,
			paid(made, { kind: "checkout_expired", amount_minor: null }),
		);
		expect((await settlePaymentEvents(deps)).lapsed).toBe(1);
		expect((await payLinkOf(deps, invoice_id)).state).toBe("expired");
		expect((await getInvoice(deps, invoice_id))?.paid_minor).toBe(0);
		// A new link, paid, then told it lapsed: it stays paid.
		const again = await must(ask());
		await recordPaymentEvent(deps, paid(again));
		await recordPaymentEvent(
			deps,
			paid(again, { kind: "checkout_expired", amount_minor: null }),
		);
		await settlePaymentEvents(deps);
		expect((await payLinkOf(deps, invoice_id)).state).toBe("paid_online");
	});

	test("a page past its time shows as expired even before the provider says so", async () => {
		await must(ask());
		deps.clock.advance(24 * 3_600_000);
		expect((await payLinkOf(deps, invoice_id)).state).toBe("expired");
	});
});

// FL-411: a link cancelled where no provider is held still has its page closed, once, later.
describe("closing cancelled pages", () => {
	test("a payment by hand: the page is closed by whoever holds the port, once", async () => {
		await must(ask());
		await must(
			recordPayment(deps, {
				invoice_id,
				amount: "10.00",
				method: "cash",
				received_on: "2029-01-01",
			}),
		);
		expect(fake.expired).toEqual([]);
		expect(await closeCancelledPages(deps, fake)).toEqual({
			closed: 1,
			left: 0,
		});
		expect(fake.expired).toEqual(["cs_fake_0001"]);
		expect(await closeCancelledPages(deps, fake)).toEqual({
			closed: 0,
			left: 0,
		});
		await must(ask({ balance_minor: 99_000 }));
		await must(
			recordPayment(deps, {
				invoice_id,
				amount: "5.00",
				method: "cash",
				received_on: "2029-01-02",
			}),
		);
		await closeCancelledPages(deps, fake);
		expect(fake.expired).toEqual(["cs_fake_0001", "cs_fake_0002"]);
	});

	test("the provider failing leaves it for the next round; no port does nothing", async () => {
		await must(ask());
		await must(voidInvoice(deps, seen));
		expect(await closeCancelledPages(deps, undefined)).toEqual({
			closed: 0,
			left: 0,
		});
		fake.failNext = ["unavailable"];
		expect(await closeCancelledPages(deps, fake)).toEqual({
			closed: 0,
			left: 1,
		});
		expect(await closeCancelledPages(deps, fake)).toEqual({
			closed: 1,
			left: 0,
		});
		expect(fake.expired).toEqual(["cs_fake_0001"]);
	});

	test("a page that has lapsed by itself is not asked about", async () => {
		await must(ask());
		await must(voidInvoice(deps, seen));
		deps.clock.advance(24 * 3_600_000);
		expect(await closeCancelledPages(deps, fake)).toEqual({
			closed: 0,
			left: 0,
		});
	});
});

// FL-412: one event that cannot be settled does not stop the others.
test("an event that throws is logged by id and left for the next round; the next event is settled", async () => {
	const made = await must(ask());
	const first = paid(made, { kind: "checkout_expired", amount_minor: null });
	await recordPaymentEvent(deps, first);
	deps.clock.advance(1_000);
	await recordPaymentEvent(deps, paid(made));
	let calls = 0;
	const clock = {
		...deps.clock,
		now: () => {
			calls++;
			if (calls === 1) throw new Error("boom");
			return deps.clock.now();
		},
	};
	const warned: Record<string, unknown>[] = [];
	const counts = await settlePaymentEvents(
		{ ...deps, clock },
		{ warn: (fields) => warned.push(fields) },
	);
	expect(counts).toEqual({ applied: 1, unapplied: 0, lapsed: 0, unmatched: 0 });
	expect(warned).toHaveLength(1);
	expect(warned[0]).toMatchObject({
		provider_event_id: first.event_id,
		error_class: "Error",
	});
	expect(Object.keys(warned[0] ?? {}).sort()).toEqual([
		"error_class",
		"event_id",
		"provider_event_id",
	]);
	// The one that threw is settled on the next round.
	expect((await settlePaymentEvents(deps)).lapsed).toBe(1);
});

// FL-415: a dispute is decided under the invoice's lock, when the link is made and when it is paid.
describe("a disputed invoice", () => {
	test("disputed while the provider makes the page: nothing is kept and the page is closed", async () => {
		const racing = new (class extends FakePayments {
			override async createCheckout(
				request: Parameters<FakePayments["createCheckout"]>[0],
			) {
				const page = await super.createCheckout(request);
				await must(setInvoiceDisputed(deps, { invoice_id, disputed: true }));
				return page;
			}
		})();
		expect(
			await createPayLink(deps, racing, {
				...seen,
				balance_minor: 100_000,
				channel: "sms",
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(racing.expired).toEqual(["cs_fake_0001"]);
		expect(await deps.db.select().from(invoicePayLinks)).toEqual([]);
		expect(await listWaitingMessages(deps)).toEqual([]);
	});

	test("paid online after it was disputed: kept unapplied with its reason, the invoice untouched", async () => {
		const made = await must(ask());
		await must(setInvoiceDisputed(deps, { invoice_id, disputed: true }));
		await recordPaymentEvent(deps, paid(made));
		expect(await settlePaymentEvents(deps)).toMatchObject({
			applied: 0,
			unapplied: 1,
		});
		expect((await getInvoice(deps, invoice_id))?.paid_minor).toBe(0);
		const [outcome] = await deps.db.select().from(paymentEventOutcomes);
		expect(outcome).toMatchObject({
			outcome: "unapplied",
			reason: "invoice_disputed",
		});
		expect((await payLinkOf(deps, invoice_id)).state).toBe("paid_unapplied");
	});
});
