import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import { contacts, outboundMessages } from "./schema.js";

/*
 * What really left, or may have left, this system: one row per message and attempt to reach one
 * address, made before the provider is asked. It holds no words of any message. Exported again
 * from schema.ts.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const DELIVERY_SOURCES = [
	"outbound_message",
	"follow_up",
	"owner_alert",
	"text_reply",
	"call_note",
] as const;
export type DeliverySource = (typeof DELIVERY_SOURCES)[number];

/**
 * sending: handed to the provider under a lease, no answer yet. unknown: the lease ran out or the
 * answer was unclear; it may have been sent and is never sent again. retry: certainly not sent.
 */
export const DELIVERY_STATES = [
	"sending",
	"retry",
	"sent",
	"delivered",
	"undelivered",
	"failed",
	"unknown",
	"blocked",
] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

const oneOf = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

export const carrierDeliveries = pgTable(
	"carrier_deliveries",
	{
		id: uuid("id").primaryKey(),
		source: text("source").$type<DeliverySource>().notNull(),
		/** The source row's id; a reply's is the inbound message's id and the reply's place. */
		sourceId: text("source_id").notNull(),
		idempotencyKey: text("idempotency_key").notNull(),
		recipientKind: text("recipient_kind").notNull(),
		contactId: uuid("contact_id").references(() => contacts.id),
		channel: text("channel").notNull(),
		toAddress: text("to_address").notNull(),
		state: text("state").$type<DeliveryState>().notNull(),
		attempts: integer("attempts").notNull().default(0),
		leaseOwner: text("lease_owner"),
		leasedUntil: ts("leased_until"),
		notBefore: ts("not_before"),
		provider: text("provider"),
		providerMessageId: text("provider_message_id"),
		/** A fixed reason or the provider's short code. */
		errorCode: text("error_code"),
		createdAt: ts("created_at").notNull(),
		updatedAt: ts("updated_at").notNull(),
	},
	(t) => [
		unique("carrier_deliveries_idempotency_key_key").on(t.idempotencyKey),
		unique("carrier_deliveries_provider_key").on(
			t.provider,
			t.providerMessageId,
		),
		check(
			"carrier_deliveries_source_check",
			sql`${t.source} in (${oneOf(DELIVERY_SOURCES)})`,
		),
		check(
			"carrier_deliveries_state_check",
			sql`${t.state} in (${oneOf(DELIVERY_STATES)})`,
		),
		check(
			"carrier_deliveries_channel_check",
			sql`${t.channel} in ('sms', 'whatsapp', 'email')`,
		),
		check(
			"carrier_deliveries_recipient_check",
			sql`${t.recipientKind} in ('customer', 'owner')`,
		),
		// The note of a call (F-01): to the owner and by text message, whoever asks (D-103, Q4).
		check(
			"carrier_deliveries_call_note_check",
			sql`${t.source} <> 'call_note' or (${t.recipientKind} = 'owner' and ${t.channel} = 'sms')`,
		),
		check(
			"carrier_deliveries_lease_check",
			sql`${t.state} <> 'sending' or (${t.leasedUntil} is not null and ${t.leaseOwner} is not null)`,
		),
		check(
			"carrier_deliveries_retry_check",
			sql`(${t.state} = 'retry') = (${t.notBefore} is not null)`,
		),
		check("carrier_deliveries_attempts_check", sql`${t.attempts} >= 0`),
		index("carrier_deliveries_source_idx").on(t.source, t.sourceId),
		index("carrier_deliveries_state_idx").on(t.state),
		index("carrier_deliveries_address_idx").on(t.toAddress, t.createdAt),
		index("carrier_deliveries_created_idx").on(t.createdAt),
		index("carrier_deliveries_contact_idx").on(t.contactId),
	],
);

/** The owner's yes to one queued message, covering exactly the words and address it was for. */
export const outboundApprovals = pgTable("outbound_approvals", {
	messageId: uuid("message_id")
		.primaryKey()
		.references(() => outboundMessages.id),
	approvedBy: text("approved_by").notNull(),
	approvedAt: ts("approved_at").notNull(),
	contentSha256: text("content_sha256").notNull(),
});
