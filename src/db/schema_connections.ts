import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	date,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";

/*
 * The owner's connections (migration 0023, D-157): Gmail, Google Calendar and QuickBooks Online. No
 * token is ever kept here: grants live encrypted in var/connections (src/adapters/oauth/vault_file.ts),
 * readable by owner processes only. A connection starts off; `switched_on` can be true only while
 * it is connected. What was read (busy times, open invoices) and what waits for the owner's yes
 * (drafts) are kept here, and deleted when the connection is disconnected. Not written by the
 * public processes (src/db/runtime_role.ts); booking reads connection_busy. Re-exported by schema.ts.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const literals = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

export const CONNECTION_NAMES = [
	"gmail",
	"calendar",
	"quickbooks",
	"google_business",
] as const;
export const CONNECTION_STATES = [
	"connected",
	"needs_reconnect",
	"disconnected",
] as const;
export const CONNECTION_DRAFT_KINDS = [
	"gmail_reply",
	"invoice_reminder",
	"calendar_visit",
] as const;
export const CONNECTION_DRAFT_STATES = [
	"waiting",
	"done",
	"declined",
	"failed",
	"withdrawn",
] as const;

export const connections = pgTable(
	"connections",
	{
		name: text("name").primaryKey(),
		state: text("state").notNull(),
		switchedOn: boolean("switched_on").notNull().default(false),
		/** The owner's own account: his mail address or his company's name, never a customer's. */
		account: text("account"),
		grantedScopes: jsonb("granted_scopes")
			.$type<string[]>()
			.notNull()
			.default([]),
		uses: jsonb("uses").$type<string[]>().notNull().default([]),
		/** Per connection: the Gmail label, the calendars picked, the QuickBooks company. Never a secret. */
		settings: jsonb("settings")
			.$type<Record<string, unknown>>()
			.notNull()
			.default({}),
		connectedAt: ts("connected_at").notNull(),
		disconnectedAt: ts("disconnected_at"),
		lastSyncAt: ts("last_sync_at"),
		lastSyncOutcome: text("last_sync_outcome"),
		/** Fixed words made by code, never a provider's message. */
		lastSyncNote: text("last_sync_note"),
		updatedAt: ts("updated_at").notNull(),
	},
	(t) => [
		check(
			"connections_name_check",
			sql`${t.name} in (${literals(CONNECTION_NAMES)})`,
		),
		check(
			"connections_state_check",
			sql`${t.state} in (${literals(CONNECTION_STATES)})`,
		),
		check(
			"connections_on_check",
			sql`not ${t.switchedOn} or ${t.state} = 'connected'`,
		),
		check(
			"connections_outcome_check",
			sql`${t.lastSyncOutcome} is null or ${t.lastSyncOutcome} in ('ok', 'failed')`,
		),
	],
);

/** Busy times read from the calendars the owner picked: times only, no names. */
export const connectionBusy = pgTable(
	"connection_busy",
	{
		id: uuid("id").primaryKey(),
		startsAt: ts("starts_at").notNull(),
		endsAt: ts("ends_at").notNull(),
		syncedAt: ts("synced_at").notNull(),
	},
	(t) => [
		check("connection_busy_order_check", sql`${t.endsAt} > ${t.startsAt}`),
		index("connection_busy_range_idx").on(t.startsAt, t.endsAt),
	],
);

/** Open invoices read from QuickBooks: shown next to Money, never added to the office's ledger. */
export const connectionInvoices = pgTable(
	"connection_invoices",
	{
		id: uuid("id").primaryKey(),
		externalId: text("external_id").notNull(),
		number: text("number"),
		customerName: text("customer_name"),
		customerEmail: text("customer_email"),
		totalMinor: bigint("total_minor", { mode: "number" }).notNull(),
		balanceMinor: bigint("balance_minor", { mode: "number" }).notNull(),
		currency: text("currency").notNull(),
		dueOn: date("due_on", { mode: "string" }),
		seenAt: ts("seen_at").notNull(),
	},
	(t) => [
		unique("connection_invoices_external_key").on(t.externalId),
		check(
			"connection_invoices_currency_check",
			sql`${t.currency} ~ '^[A-Z]{3}$'`,
		),
		check(
			"connection_invoices_amounts_check",
			sql`${t.balanceMinor} > 0 and ${t.totalMinor} >= 0`,
		),
	],
);

/** What was already read from a connection (Gmail message ids), so each is imported once. */
export const connectionSeen = pgTable(
	"connection_seen",
	{
		id: uuid("id").primaryKey(),
		connection: text("connection").notNull(),
		externalId: text("external_id").notNull(),
		seenAt: ts("seen_at").notNull(),
	},
	(t) => [
		unique("connection_seen_key").on(t.connection, t.externalId),
		check(
			"connection_seen_connection_check",
			sql`${t.connection} in (${literals(CONNECTION_NAMES)})`,
		),
	],
);

/**
 * What waits for the owner's yes: a reply or reminder for his Gmail drafts, a visit for his
 * calendar. A yes is decided by the SHA-256 of `payload`, the exact words shown.
 */
export const connectionDrafts = pgTable(
	"connection_drafts",
	{
		id: uuid("id").primaryKey(),
		connection: text("connection").notNull(),
		kind: text("kind").notNull(),
		state: text("state").notNull().default("waiting"),
		/** Ids only (`reply:<gmail id>`, `visit:<appointment id>:<start>`), so each is drafted once. */
		sourceKey: text("source_key").notNull(),
		title: text("title").notNull(),
		payload: text("payload").notNull(),
		payloadSha256: text("payload_sha256").notNull(),
		target: jsonb("target").$type<Record<string, unknown>>().notNull(),
		/** Whole minor units, when the draft is about money (a reminder). */
		amountMinor: bigint("amount_minor", { mode: "number" }),
		currency: text("currency"),
		createdAt: ts("created_at").notNull(),
		expiresAt: ts("expires_at").notNull(),
		decidedAt: ts("decided_at"),
		/** The provider's id of what was made (a Gmail draft, a calendar event). */
		resultRef: text("result_ref"),
		/** Fixed words made by code. */
		resultNote: text("result_note"),
	},
	(t) => [
		unique("connection_drafts_source_key").on(t.sourceKey),
		check(
			"connection_drafts_connection_check",
			sql`${t.connection} in (${literals(CONNECTION_NAMES)})`,
		),
		check(
			"connection_drafts_kind_check",
			sql`${t.kind} in (${literals(CONNECTION_DRAFT_KINDS)})`,
		),
		check(
			"connection_drafts_state_check",
			sql`${t.state} in (${literals(CONNECTION_DRAFT_STATES)})`,
		),
		check(
			"connection_drafts_sha_check",
			sql`${t.payloadSha256} ~ '^[0-9a-f]{64}$'`,
		),
		check(
			"connection_drafts_money_check",
			sql`(${t.amountMinor} is null) = (${t.currency} is null)`,
		),
		index("connection_drafts_state_idx").on(t.state, t.createdAt),
	],
);
