import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import {
	appointments,
	calls,
	contacts,
	outboundMessages,
	productRequests,
	products,
	tasks,
} from "./schema.js";

/*
 * The resale desk (lane resale, 2026-11-24). Owner-side records beside the catalogue the
 * receptionist reads: what was paid, where a thing is and every movement of it are here and
 * never in `products`. Re-exported by schema.ts.
 */

const id = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

/**
 * One thing (or a number of the same thing) the business owns or is about to. Until the owner
 * confirms it (`confirmed_at`) it is a proposal: no product row, not in any catalogue.
 */
export const stockItems = pgTable(
	"stock_items",
	{
		id: id(),
		productId: uuid("product_id").references(() => products.id),
		state: text("state").notNull().default("proposed"),
		title: text("title"),
		category: text("category"),
		condition: text("condition"),
		measurements: text("measurements"),
		location: text("location"),
		/** The owner's own words at intake. */
		ownerWords: text("owner_words"),
		/** What the describer proposed: untrusted, never a fact (shape: describe proposal). */
		proposal: jsonb("proposal"),
		proposalBy: text("proposal_by"),
		quantityOnHand: integer("quantity_on_hand").notNull().default(0),
		quantityHeld: integer("quantity_held").notNull().default(0),
		/** Came back and is not for sale until the owner puts it back. */
		quantityReturned: integer("quantity_returned").notNull().default(0),
		quantitySold: integer("quantity_sold").notNull().default(0),
		unitCostMinor: integer("unit_cost_minor"),
		currency: text("currency"),
		provenance: text("provenance"),
		isSeeded: boolean("is_seeded").notNull().default(false),
		confirmedAt: ts("confirmed_at"),
		/** When it last became saleable (aged stock counts from here). */
		availableSince: ts("available_since"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		unique("stock_items_product_key").on(t.productId),
		check(
			"stock_items_state_check",
			sql`${t.state} in ('proposed', 'available', 'held', 'sold', 'returned', 'written_off')`,
		),
		check(
			"stock_items_quantity_check",
			sql`${t.quantityOnHand} >= 0 and ${t.quantityHeld} >= 0 and ${t.quantityHeld} <= ${t.quantityOnHand} and ${t.quantityReturned} >= 0 and ${t.quantitySold} >= 0`,
		),
		check(
			"stock_items_cost_check",
			sql`${t.unitCostMinor} is null or (${t.unitCostMinor} >= 0 and ${t.currency} is not null)`,
		),
		check(
			"stock_items_confirmed_check",
			sql`(${t.state} = 'proposed') = (${t.confirmedAt} is null and ${t.productId} is null) or ${t.state} = 'written_off'`,
		),
		index("stock_items_state_idx").on(t.state),
	],
);

/** A photo's bytes are a file with a random name under var; this row is what is known of it. */
export const stockPhotos = pgTable(
	"stock_photos",
	{
		id: id(),
		itemId: uuid("item_id")
			.notNull()
			.references(() => stockItems.id),
		storedName: text("stored_name").notNull(),
		mediaType: text("media_type").notNull(),
		byteLength: integer("byte_length").notNull(),
		sha256: text("sha256").notNull(),
		addedAt: ts("added_at").notNull(),
		/** Its file is gone (a discarded proposal). Rows are never deleted. */
		removedAt: ts("removed_at"),
	},
	(t) => [
		unique("stock_photos_stored_name_key").on(t.storedName),
		unique("stock_photos_item_sha_key").on(t.itemId, t.sha256),
		check(
			"stock_photos_media_type_check",
			sql`${t.mediaType} in ('image/jpeg', 'image/png', 'image/webp')`,
		),
		check("stock_photos_byte_length_check", sql`${t.byteLength} > 0`),
	],
);

/** Append-only (trigger). Codes, ids and counts only: no free text. */
export const stockMovements = pgTable(
	"stock_movements",
	{
		id: id(),
		itemId: uuid("item_id")
			.notNull()
			.references(() => stockItems.id),
		kind: text("kind").notNull(),
		onHandDelta: integer("on_hand_delta").notNull().default(0),
		heldDelta: integer("held_delta").notNull().default(0),
		returnedDelta: integer("returned_delta").notNull().default(0),
		soldDelta: integer("sold_delta").notNull().default(0),
		/** The sale, request, purchase or return behind it; no FK so history never blocks. */
		sourceId: uuid("source_id"),
		recordedBy: text("recorded_by").notNull(),
		at: ts("at").notNull(),
	},
	(t) => [
		check(
			"stock_movements_kind_check",
			sql`${t.kind} in ('opening', 'purchase', 'hold', 'release', 'hold_lapsed', 'sale', 'return', 'restock', 'write_off', 'count_correction')`,
		),
		check(
			"stock_movements_recorded_by_check",
			sql`${t.recordedBy} in ('owner', 'system')`,
		),
		index("stock_movements_item_idx").on(t.itemId, t.at),
	],
);

export const listingDrafts = pgTable(
	"listing_drafts",
	{
		id: id(),
		itemId: uuid("item_id")
			.notNull()
			.references(() => stockItems.id),
		channel: text("channel").notNull(),
		title: text("title").notNull(),
		body: text("body").notNull(),
		status: text("status").notNull().default("draft"),
		/** sha256 of the record's facts the text was checked against. */
		factsSha256: text("facts_sha256").notNull(),
		approvedAt: ts("approved_at"),
		/** What the owner said he did. Nothing in this system posts. */
		publishedAt: ts("published_at"),
		withdrawnAt: ts("withdrawn_at"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		check(
			"listing_drafts_status_check",
			sql`${t.status} in ('draft', 'approved', 'published', 'withdrawn')`,
		),
		index("listing_drafts_item_idx").on(t.itemId),
	],
);

/** A buyer writing about one product, in whatever way the owner forwarded or typed in. */
export const resaleConversations = pgTable(
	"resale_conversations",
	{
		id: id(),
		productId: uuid("product_id")
			.notNull()
			.references(() => products.id),
		contactId: uuid("contact_id").references(() => contacts.id),
		channel: text("channel").notNull(),
		/** Normalised (E.164 or lower-case email); null when the owner gave none. */
		address: text("address"),
		status: text("status").notNull().default("open"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		check(
			"resale_conversations_channel_check",
			sql`${t.channel} in ('sms', 'email', 'pasted')`,
		),
		check(
			"resale_conversations_status_check",
			sql`${t.status} in ('open', 'closed')`,
		),
		index("resale_conversations_product_idx").on(t.productId),
		index("resale_conversations_contact_idx").on(t.contactId),
		index("resale_conversations_address_idx").on(t.address),
	],
);

export const resaleMessages = pgTable(
	"resale_messages",
	{
		id: id(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => resaleConversations.id),
		direction: text("direction").notNull(),
		body: text("body").notNull(),
		/** The outbox draft of a reply, when there was an address for one. */
		outboundMessageId: uuid("outbound_message_id").references(
			() => outboundMessages.id,
		),
		at: ts("at").notNull(),
	},
	(t) => [
		check(
			"resale_messages_direction_check",
			sql`${t.direction} in ('inbound', 'reply_draft')`,
		),
		index("resale_messages_conversation_idx").on(t.conversationId, t.at),
	],
);

/** Append-only (trigger). Ids, amounts and codes only, as negotiation_events. */
export const resaleOfferEvents = pgTable(
	"resale_offer_events",
	{
		id: id(),
		conversationId: uuid("conversation_id").notNull(),
		productId: uuid("product_id")
			.notNull()
			.references(() => products.id),
		policyVersion: integer("policy_version"),
		quantity: integer("quantity").notNull(),
		offeredUnitMinor: integer("offered_unit_minor").notNull(),
		currency: text("currency"),
		decision: text("decision").notNull(),
		result: jsonb("result").notNull(),
		at: ts("at").notNull(),
	},
	(t) => [
		index("resale_offer_events_conversation_idx").on(t.conversationId),
		index("resale_offer_events_product_idx").on(t.productId, t.at),
	],
);

/** Goods somebody offered the business. A caller's words stay in the task it came from. */
export const buyLeads = pgTable(
	"buy_leads",
	{
		id: id(),
		source: text("source").notNull(),
		contactId: uuid("contact_id").references(() => contacts.id),
		callId: uuid("call_id").references(() => calls.id),
		taskId: uuid("task_id").references(() => tasks.id),
		description: text("description"),
		category: text("category"),
		quantity: integer("quantity"),
		askingUnitMinor: integer("asking_unit_minor"),
		currency: text("currency"),
		status: text("status").notNull().default("open"),
		/** The drafted counter, for the owner; nothing is sent. */
		counterDraft: text("counter_draft"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		check("buy_leads_source_check", sql`${t.source} in ('call', 'owner')`),
		check(
			"buy_leads_status_check",
			sql`${t.status} in ('open', 'bought', 'declined')`,
		),
		check(
			"buy_leads_asking_check",
			sql`${t.askingUnitMinor} is null or (${t.askingUnitMinor} >= 0 and ${t.currency} is not null)`,
		),
		uniqueIndex("buy_leads_task_idx").on(t.taskId),
		index("buy_leads_status_idx").on(t.status),
		index("buy_leads_contact_idx").on(t.contactId),
	],
);

/** The owner's buying limits, as negotiation_policies: one active version, or none at all. */
export const buyingLimits = pgTable(
	"buying_limits",
	{
		id: id(),
		version: integer("version").notNull(),
		status: text("status").notNull().default("draft"),
		rules: jsonb("rules").notNull(),
		approvedBy: text("approved_by"),
		approvedAt: ts("approved_at"),
		createdAt: createdAt(),
	},
	(t) => [
		unique("buying_limits_version_key").on(t.version),
		check(
			"buying_limits_status_check",
			sql`${t.status} in ('draft', 'active', 'retired')`,
		),
		check(
			"buying_limits_approved_check",
			sql`${t.status} <> 'active' or (${t.approvedBy} is not null and ${t.approvedAt} is not null)`,
		),
		uniqueIndex("buying_limits_one_active_idx")
			.on(t.status)
			.where(sql`${t.status} = 'active'`),
	],
);

/** Append-only (trigger). */
export const buyJudgements = pgTable(
	"buy_judgements",
	{
		id: id(),
		buyLeadId: uuid("buy_lead_id")
			.notNull()
			.references(() => buyLeads.id),
		limitsVersion: integer("limits_version"),
		decision: text("decision").notNull(),
		reason: text("reason").notNull(),
		askingUnitMinor: integer("asking_unit_minor"),
		counterUnitMinor: integer("counter_unit_minor"),
		quantity: integer("quantity"),
		currency: text("currency"),
		at: ts("at").notNull(),
	},
	(t) => [index("buy_judgements_lead_idx").on(t.buyLeadId)],
);

/** Append-only (trigger). What the owner says he bought; only he records one. */
export const stockPurchases = pgTable(
	"stock_purchases",
	{
		id: id(),
		buyLeadId: uuid("buy_lead_id").references(() => buyLeads.id),
		itemId: uuid("item_id")
			.notNull()
			.references(() => stockItems.id),
		quantity: integer("quantity").notNull(),
		unitCostMinor: integer("unit_cost_minor").notNull(),
		currency: text("currency").notNull(),
		limitsVersion: integer("limits_version"),
		overLimit: boolean("over_limit"),
		recordedBy: text("recorded_by").notNull(),
		at: ts("at").notNull(),
	},
	(t) => [
		check("stock_purchases_recorded_by_check", sql`${t.recordedBy} = 'owner'`),
		check(
			"stock_purchases_amount_check",
			sql`${t.quantity} > 0 and ${t.unitCostMinor} >= 0`,
		),
	],
);

/** Append-only (trigger). A sale the owner recorded; no card detail has a place in it. */
export const stockSales = pgTable(
	"stock_sales",
	{
		id: id(),
		itemId: uuid("item_id")
			.notNull()
			.references(() => stockItems.id),
		productRequestId: uuid("product_request_id").references(
			() => productRequests.id,
		),
		contactId: uuid("contact_id").references(() => contacts.id),
		quantity: integer("quantity").notNull(),
		unitPriceMinor: integer("unit_price_minor").notNull(),
		subtotalMinor: integer("subtotal_minor").notNull(),
		taxMode: text("tax_mode").notNull(),
		taxRateBps: integer("tax_rate_bps"),
		taxMinor: integer("tax_minor"),
		totalMinor: integer("total_minor"),
		/** Without tax; null when the tax inside the price is not known. */
		netMinor: integer("net_minor"),
		currency: text("currency").notNull(),
		paymentMethod: text("payment_method").notNull(),
		/** The cost of the units sold at that moment; null when it was not on record. */
		costMinor: integer("cost_minor"),
		recordedBy: text("recorded_by").notNull(),
		soldAt: ts("sold_at").notNull(),
		recordedAt: ts("recorded_at").notNull(),
	},
	(t) => [
		check(
			"stock_sales_payment_method_check",
			sql`${t.paymentMethod} in ('cash', 'e_transfer', 'card_terminal', 'cheque', 'bank_transfer', 'not_paid_yet', 'other')`,
		),
		check(
			"stock_sales_tax_mode_check",
			sql`${t.taxMode} in ('unknown', 'included', 'added')`,
		),
		check(
			"stock_sales_amount_check",
			sql`${t.quantity} > 0 and ${t.unitPriceMinor} >= 0 and ${t.subtotalMinor} >= 0`,
		),
		check("stock_sales_recorded_by_check", sql`${t.recordedBy} = 'owner'`),
		index("stock_sales_item_idx").on(t.itemId),
		index("stock_sales_contact_idx").on(t.contactId),
		index("stock_sales_sold_idx").on(t.soldAt),
	],
);

/** Append-only (trigger). */
export const stockReturns = pgTable(
	"stock_returns",
	{
		id: id(),
		saleId: uuid("sale_id")
			.notNull()
			.references(() => stockSales.id),
		quantity: integer("quantity").notNull(),
		/** What the owner gave back, as he said it. */
		refundMinor: integer("refund_minor").notNull(),
		currency: text("currency").notNull(),
		reason: text("reason").notNull(),
		recordedBy: text("recorded_by").notNull(),
		at: ts("at").notNull(),
	},
	(t) => [
		check(
			"stock_returns_reason_check",
			sql`${t.reason} in ('faulty', 'not_as_described', 'changed_mind', 'wrong_item', 'other')`,
		),
		check(
			"stock_returns_amount_check",
			sql`${t.quantity} > 0 and ${t.refundMinor} >= 0`,
		),
		check("stock_returns_recorded_by_check", sql`${t.recordedBy} = 'owner'`),
		index("stock_returns_sale_idx").on(t.saleId),
	],
);

/** The visit booked to hand a thing over, beside the appointment it is. */
export const resaleHandovers = pgTable(
	"resale_handovers",
	{
		appointmentId: uuid("appointment_id")
			.primaryKey()
			.references(() => appointments.id),
		productRequestId: uuid("product_request_id")
			.notNull()
			.references(() => productRequests.id),
		kind: text("kind").notNull(),
		recordedAt: ts("recorded_at").notNull(),
	},
	(t) => [
		check(
			"resale_handovers_kind_check",
			sql`${t.kind} in ('pickup', 'delivery')`,
		),
		index("resale_handovers_request_idx").on(t.productRequestId),
	],
);
