import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { outboundMessages } from "./schema.js";
import { invoices, payments } from "./schema_office.js";

/*
 * Lane payments (migration 0031, D-181, D-182). Online payment of an invoice by link. Exported
 * again from schema.ts.
 *
 * - invoice_pay_links: one hosted checkout page the owner asked for, for the invoice's remaining
 *   balance as pricing decided it. At most one is `open` per invoice. Owner only.
 * - payment_provider_events: the provider's signed word that a page was paid or lapsed, as the
 *   public line (`pnpm carrier`) received it. The public role inserts only; an event is kept once
 *   (provider, event id). Nothing of the event's body but these columns is kept: no card data, no
 *   name, no address.
 * - payment_event_outcomes: what the owner's side made of an event: applied to the invoice as a
 *   payment, kept unapplied for the owner (the reason says why), lapsed, or matching no link.
 *   Owner only. One per event, so an event is applied once whoever settles it.
 *
 * No card number, expiry or security code has a column here or anywhere (invariant 6).
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

export const PAY_LINK_STATUSES = [
	/** The page takes a payment (until it lapses). */
	"open",
	/** Paid on the page, and the payment is on the invoice. */
	"paid",
	/** Paid on the page, and NOT put on the invoice: the owner decides (a refund is his, at the provider). */
	"unapplied",
	/** Replaced by a newer link, or the invoice was void or paid another way. */
	"cancelled",
	/** The provider said the page lapsed. */
	"expired",
] as const;
export type PayLinkStatus = (typeof PAY_LINK_STATUSES)[number];

export const PAYMENT_EVENT_KINDS = [
	"checkout_paid",
	"checkout_expired",
] as const;
export type PaymentEventKind = (typeof PAYMENT_EVENT_KINDS)[number];

export const PAYMENT_EVENT_OUTCOMES = [
	"applied",
	"unapplied",
	"lapsed",
	"unmatched",
] as const;
export type PaymentEventOutcome = (typeof PAYMENT_EVENT_OUTCOMES)[number];

export const invoicePayLinks = pgTable(
	"invoice_pay_links",
	{
		id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
		invoiceId: uuid("invoice_id")
			.notNull()
			.references(() => invoices.id),
		provider: text("provider").notNull(),
		sessionId: text("session_id").notNull(),
		url: text("url").notNull(),
		amountMinor: integer("amount_minor").notNull(),
		currency: text("currency").notNull(),
		status: text("status").$type<PayLinkStatus>().notNull().default("open"),
		/** The message that carries the link, waiting for the owner's yes or gone. */
		messageId: uuid("message_id").references(() => outboundMessages.id),
		expiresAt: ts("expires_at").notNull(),
		createdAt: ts("created_at").notNull().defaultNow(),
		/** When it stopped being open. */
		settledAt: ts("settled_at"),
		paymentId: uuid("payment_id").references(() => payments.id),
		/** When the owner looked at a payment that came in on it. */
		seenAt: ts("seen_at"),
	},
	(t) => [
		unique("invoice_pay_links_session_key").on(t.provider, t.sessionId),
		uniqueIndex("invoice_pay_links_open_key")
			.on(t.invoiceId)
			.where(sql`${t.status} = 'open'`),
		index("invoice_pay_links_invoice_idx").on(t.invoiceId, t.createdAt),
		check("invoice_pay_links_amount_check", sql`${t.amountMinor} > 0`),
		check(
			"invoice_pay_links_currency_check",
			sql`${t.currency} ~ '^[A-Z]{3}$'`,
		),
		check(
			"invoice_pay_links_status_check",
			sql`${t.status} in (${oneOf(PAY_LINK_STATUSES)})`,
		),
		check("invoice_pay_links_url_check", sql`${t.url} like 'https://%'`),
		check(
			"invoice_pay_links_payment_check",
			sql`(${t.paymentId} is not null) = (${t.status} = 'paid')`,
		),
	],
);

export const paymentProviderEvents = pgTable(
	"payment_provider_events",
	{
		id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
		provider: text("provider").notNull(),
		eventId: text("event_id").notNull(),
		kind: text("kind").$type<PaymentEventKind>().notNull(),
		sessionId: text("session_id").notNull(),
		/** The pay link's id as the provider handed it back; no FK: the public role only records. */
		reference: uuid("reference"),
		amountMinor: integer("amount_minor"),
		currency: text("currency"),
		receivedAt: ts("received_at").notNull(),
	},
	(t) => [
		unique("payment_provider_events_event_key").on(t.provider, t.eventId),
		index("payment_provider_events_received_idx").on(t.receivedAt),
		check(
			"payment_provider_events_kind_check",
			sql`${t.kind} in (${oneOf(PAYMENT_EVENT_KINDS)})`,
		),
		check(
			"payment_provider_events_ids_check",
			sql`${t.provider} ~ '^[a-z]{2,20}$' and ${t.eventId} ~ '^[A-Za-z0-9_]{4,200}$' and ${t.sessionId} ~ '^[A-Za-z0-9_]{4,200}$'`,
		),
		check(
			"payment_provider_events_amount_check",
			sql`${t.amountMinor} is null or ${t.amountMinor} >= 0`,
		),
		check(
			"payment_provider_events_currency_check",
			sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`,
		),
	],
);

export const paymentEventOutcomes = pgTable(
	"payment_event_outcomes",
	{
		eventId: uuid("event_id")
			.primaryKey()
			.references(() => paymentProviderEvents.id),
		outcome: text("outcome").$type<PaymentEventOutcome>().notNull(),
		/** A code written by this code, never the provider's words. */
		reason: text("reason"),
		linkId: uuid("link_id").references(() => invoicePayLinks.id),
		settledAt: ts("settled_at").notNull(),
	},
	(t) => [
		check(
			"payment_event_outcomes_outcome_check",
			sql`${t.outcome} in (${oneOf(PAYMENT_EVENT_OUTCOMES)})`,
		),
	],
);
