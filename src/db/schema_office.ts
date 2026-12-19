import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	date,
	index,
	integer,
	numeric,
	pgTable,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import {
	CHANGE_ORDER_STATES,
	DELIVERY_STATES,
	ESTIMATE_STATES,
	INVOICE_KINDS,
	INVOICE_STATES,
	PAYMENT_RECORDERS,
	PHOTO_STAGES,
	PRICE_SOURCES,
	PURCHASE_REQUEST_STATES,
	RECORDED_PAYMENT_METHODS,
	SUPPLIER_RECORD_KINDS,
	SUPPLIER_RECORD_STATES,
	TAX_CLASSES,
	TAX_STATUSES,
} from "../domain/office/vocabulary.js";
import {
	contacts,
	leads,
	outboundMessages,
	productRequests,
	tasks,
} from "./schema.js";
import { jobs } from "./schema_jobs.js";

/*
 * The back office (lane `office`, 2026-11-24): price book, estimates, change orders, invoices
 * and the owner's record of payments, the supplier desk and the job photo log. Exported again
 * from schema.ts. Money is integer minor units beside its currency; quantities are exact
 * decimals. No card number, no card payment and no provider credential has a place here.
 */

const id = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();
const isSeeded = () => boolean("is_seeded").notNull().default(false);
const oneOf = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));
const number = (name: string) =>
	integer("number").notNull().generatedAlwaysAsIdentity({ name });

/** What the owner charges. Empty until they import or enter it; nothing is ever invented. */
export const priceBookItems = pgTable(
	"price_book_items",
	{
		id: id(),
		code: text("code").notNull(),
		description: text("description").notNull(),
		unit: text("unit").notNull(),
		/** What it costs the business; null is not known. Never told to a customer. */
		costMinor: integer("cost_minor"),
		priceMinor: integer("price_minor").notNull(),
		currency: text("currency").notNull(),
		taxClass: text("tax_class").notNull(),
		isActive: boolean("is_active").notNull().default(true),
		source: text("source").notNull(),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		unique("price_book_items_code_key").on(t.code),
		check(
			"price_book_items_money_check",
			sql`${t.priceMinor} >= 0 and (${t.costMinor} is null or ${t.costMinor} >= 0) and ${t.currency} ~ '^[A-Z]{3}$'`,
		),
		check(
			"price_book_items_tax_class_check",
			sql`${t.taxClass} in (${oneOf(TAX_CLASSES)})`,
		),
		check(
			"price_book_items_source_check",
			sql`${t.source} in ('csv', 'owner')`,
		),
	],
);

/** Amounts of one document. `total_minor` leaves tax out while `tax_status` is unknown. */
const totals = () => ({
	currency: text("currency").notNull(),
	subtotalMinor: integer("subtotal_minor").notNull(),
	taxStatus: text("tax_status").notNull(),
	taxRateBps: integer("tax_rate_bps"),
	taxMinor: integer("tax_minor"),
	totalMinor: integer("total_minor").notNull(),
});
const totalsCheck = (
	t: Record<
		"currency" | "subtotalMinor" | "taxStatus" | "taxMinor" | "totalMinor",
		AnyPgColumn
	>,
) =>
	sql`${t.currency} ~ '^[A-Z]{3}$' and ${t.subtotalMinor} >= 0 and ${t.totalMinor} >= 0 and ${t.taxStatus} in (${oneOf(TAX_STATUSES)}) and (${t.taxStatus} = 'added') = (${t.taxMinor} is not null)`;

/** The head of an estimate; each version's lines are in office_lines. */
export const estimates = pgTable(
	"estimates",
	{
		id: id(),
		number: number("estimates_number_seq"),
		contactId: uuid("contact_id")
			.notNull()
			.references(() => contacts.id),
		leadId: uuid("lead_id").references(() => leads.id),
		productRequestId: uuid("product_request_id").references(
			() => productRequests.id,
		),
		/** The job an accepted estimate opened. */
		jobId: uuid("job_id").references(() => jobs.id),
		state: text("state").notNull().default("draft"),
		version: integer("version").notNull().default(1),
		title: text("title").notNull(),
		notes: text("notes"),
		/** The terms the customer agrees to (migration 0027, D-166); null for none. */
		terms: text("terms"),
		...totals(),
		/** The outbox row that carries it, when it goes by message. */
		messageId: uuid("message_id").references(() => outboundMessages.id),
		validUntil: ts("valid_until"),
		approvedAt: ts("approved_at"),
		approvedBy: text("approved_by"),
		sentAt: ts("sent_at"),
		closedAt: ts("closed_at"),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		unique("estimates_number_key").on(t.number),
		check(
			"estimates_state_check",
			sql`${t.state} in (${oneOf(ESTIMATE_STATES)})`,
		),
		check("estimates_totals_check", totalsCheck(t)),
		check(
			"estimates_approved_check",
			sql`${t.state} in ('draft', 'expired') or (${t.approvedAt} is not null and ${t.approvedBy} = 'owner')`,
		),
		check(
			"estimates_subject_check",
			sql`${t.leadId} is null or ${t.productRequestId} is null`,
		),
		index("estimates_contact_idx").on(t.contactId),
		index("estimates_state_idx").on(t.state),
	],
);

/** What each version said, kept when a newer one replaces it. */
export const estimateVersions = pgTable(
	"estimate_versions",
	{
		id: id(),
		estimateId: uuid("estimate_id")
			.notNull()
			.references(() => estimates.id),
		version: integer("version").notNull(),
		title: text("title").notNull(),
		notes: text("notes"),
		terms: text("terms"),
		...totals(),
		createdAt: createdAt(),
	},
	(t) => [
		unique("estimate_versions_key").on(t.estimateId, t.version),
		check("estimate_versions_totals_check", totalsCheck(t)),
	],
);

export const changeOrders = pgTable(
	"change_orders",
	{
		id: id(),
		number: number("change_orders_number_seq"),
		jobId: uuid("job_id")
			.notNull()
			.references(() => jobs.id),
		state: text("state").notNull().default("draft"),
		title: text("title").notNull(),
		...totals(),
		/** The outbox row that carries it, when it goes by message. */
		messageId: uuid("message_id").references(() => outboundMessages.id),
		approvedAt: ts("approved_at"),
		sentAt: ts("sent_at"),
		acceptedAt: ts("accepted_at"),
		acceptedBy: text("accepted_by"),
		closedAt: ts("closed_at"),
		/** The invoice it was billed on; null is not billed yet. */
		invoiceId: uuid("invoice_id").references(() => invoices.id),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		unique("change_orders_number_key").on(t.number),
		check(
			"change_orders_state_check",
			sql`${t.state} in (${oneOf(CHANGE_ORDER_STATES)})`,
		),
		check("change_orders_totals_check", totalsCheck(t)),
		check(
			"change_orders_accepted_check",
			sql`(${t.state} = 'accepted') = (${t.acceptedAt} is not null and ${t.acceptedBy} is not distinct from 'owner')`,
		),
		check(
			"change_orders_billed_check",
			sql`${t.invoiceId} is null or ${t.state} = 'accepted'`,
		),
		index("change_orders_job_idx").on(t.jobId),
	],
);

/** Records of what is owed. `paid_minor` is the sum of its payments, kept by the service. */
export const invoices = pgTable(
	"invoices",
	{
		id: id(),
		number: number("invoices_number_seq"),
		contactId: uuid("contact_id")
			.notNull()
			.references(() => contacts.id),
		jobId: uuid("job_id").references(() => jobs.id),
		estimateId: uuid("estimate_id").references(() => estimates.id),
		kind: text("kind").notNull(),
		state: text("state").notNull().default("draft"),
		title: text("title").notNull(),
		...totals(),
		/** Deposits already invoiced on the same estimate, taken off this total. */
		creditedMinor: integer("credited_minor").notNull().default(0),
		paidMinor: integer("paid_minor").notNull().default(0),
		/** The outbox row that carries it, when it goes by message. */
		messageId: uuid("message_id").references(() => outboundMessages.id),
		/** A day in the business's own calendar. */
		dueOn: date("due_on", { mode: "string" }),
		/** The instant that day ends there; set with due_on. */
		dueAt: ts("due_at"),
		issuedAt: ts("issued_at"),
		disputedAt: ts("disputed_at"),
		closedAt: ts("closed_at"),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		unique("invoices_number_key").on(t.number),
		check("invoices_kind_check", sql`${t.kind} in (${oneOf(INVOICE_KINDS)})`),
		check(
			"invoices_state_check",
			sql`${t.state} in (${oneOf(INVOICE_STATES)})`,
		),
		check("invoices_totals_check", totalsCheck(t)),
		check(
			"invoices_paid_check",
			sql`${t.creditedMinor} >= 0 and ${t.paidMinor} >= 0 and ${t.paidMinor} <= ${t.totalMinor} and (${t.state} <> 'paid' or ${t.paidMinor} = ${t.totalMinor}) and (${t.state} <> 'issued' or ${t.paidMinor} = 0) and (${t.state} not in ('draft', 'awaiting_release', 'void') or ${t.paidMinor} = 0)`,
		),
		check(
			"invoices_issued_check",
			sql`${t.state} in ('draft', 'void') or (${t.dueAt} is not null and ${t.dueOn} is not null and (${t.state} = 'awaiting_release') = (${t.issuedAt} is null))`,
		),
		index("invoices_contact_idx").on(t.contactId),
		index("invoices_job_idx").on(t.jobId),
		index("invoices_state_due_idx").on(t.state, t.dueAt),
	],
);

/**
 * Append-only (trigger). Entered by the owner, or (D-181) written from a payment provider's signed
 * event for a hosted checkout page; a mistake is undone by a reversal row. No card detail, ever.
 */
export const payments = pgTable(
	"payments",
	{
		id: id(),
		invoiceId: uuid("invoice_id")
			.notNull()
			.references(() => invoices.id),
		amountMinor: integer("amount_minor").notNull(),
		currency: text("currency").notNull(),
		method: text("method").notNull(),
		receivedAt: ts("received_at").notNull(),
		/** The payment this row takes back, whole. */
		reversesId: uuid("reverses_id"),
		recordedBy: text("recorded_by").notNull(),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
	},
	(t) => [
		unique("payments_reverses_key").on(t.reversesId),
		check("payments_amount_check", sql`${t.amountMinor} > 0`),
		check(
			"payments_method_check",
			sql`${t.method} in (${oneOf(RECORDED_PAYMENT_METHODS)})`,
		),
		// 'payment_provider' (D-181) only beside the method it alone writes, and the other way round.
		check(
			"payments_recorded_by_check",
			sql`${t.recordedBy} in (${oneOf(PAYMENT_RECORDERS)}) and (${t.recordedBy} = 'payment_provider') = (${t.method} = 'card_online')`,
		),
		index("payments_invoice_idx").on(t.invoiceId),
		index("payments_received_idx").on(t.receivedAt),
	],
);

/** One priced line of an estimate version, a change order or an invoice. */
export const officeLines = pgTable(
	"office_lines",
	{
		id: id(),
		estimateId: uuid("estimate_id").references(() => estimates.id),
		version: integer("version"),
		changeOrderId: uuid("change_order_id").references(() => changeOrders.id),
		invoiceId: uuid("invoice_id").references(() => invoices.id),
		seq: integer("seq").notNull(),
		description: text("description").notNull(),
		unit: text("unit").notNull(),
		quantity: numeric("quantity", { precision: 12, scale: 4 }).notNull(),
		/** What the price book or the owner said one costs, before the markup. */
		unitMinor: integer("unit_minor").notNull(),
		markupBps: integer("markup_bps").notNull().default(0),
		amountMinor: integer("amount_minor").notNull(),
		taxClass: text("tax_class").notNull(),
		priceSource: text("price_source").notNull(),
		priceBookItemId: uuid("price_book_item_id").references(
			() => priceBookItems.id,
		),
		/** The owner's words that hold the amount, when the price came from them. */
		ownerWords: text("owner_words"),
	},
	(t) => [
		check(
			"office_lines_document_check",
			sql`num_nonnulls(${t.estimateId}, ${t.changeOrderId}, ${t.invoiceId}) = 1 and (${t.estimateId} is null) = (${t.version} is null)`,
		),
		check(
			"office_lines_money_check",
			sql`${t.quantity} > 0 and ${t.unitMinor} >= 0 and ${t.amountMinor} >= 0 and ${t.markupBps} between 0 and 100000`,
		),
		check(
			"office_lines_tax_class_check",
			sql`${t.taxClass} in (${oneOf(TAX_CLASSES)})`,
		),
		/* The database's own half of "the model never sets a price". */
		check(
			"office_lines_price_source_check",
			sql`${t.priceSource} in (${oneOf(PRICE_SOURCES)}) and (${t.priceSource} <> 'price_book' or ${t.priceBookItemId} is not null) and (${t.priceSource} <> 'owner' or ${t.ownerWords} is not null)`,
		),
		index("office_lines_estimate_idx").on(t.estimateId, t.version),
		index("office_lines_change_order_idx").on(t.changeOrderId),
		index("office_lines_invoice_idx").on(t.invoiceId),
	],
);

export const suppliers = pgTable(
	"suppliers",
	{
		id: id(),
		name: text("name").notNull(),
		/** The person who answers for them, when they are on the contact list. */
		contactId: uuid("contact_id").references(() => contacts.id),
		phoneE164: text("phone_e164"),
		email: text("email"),
		notes: text("notes"),
		isActive: boolean("is_active").notNull().default(true),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [unique("suppliers_name_key").on(t.name)],
);

/** What the owner asks a supplier for. No price of ours is on it. */
export const purchaseRequests = pgTable(
	"purchase_requests",
	{
		id: id(),
		number: number("purchase_requests_number_seq"),
		supplierId: uuid("supplier_id")
			.notNull()
			.references(() => suppliers.id),
		jobId: uuid("job_id").references(() => jobs.id),
		state: text("state").notNull().default("draft"),
		/** One item a line, as the owner asked. */
		items: text("items").notNull(),
		neededBy: date("needed_by", { mode: "string" }),
		messageId: uuid("message_id").references(() => outboundMessages.id),
		sentAt: ts("sent_at"),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		unique("purchase_requests_number_key").on(t.number),
		check(
			"purchase_requests_state_check",
			sql`${t.state} in (${oneOf(PURCHASE_REQUEST_STATES)})`,
		),
		index("purchase_requests_supplier_idx").on(t.supplierId),
		index("purchase_requests_job_idx").on(t.jobId),
	],
);

/** What a supplier said: recorded as their words, agreed or refused by the owner only. */
export const supplierRecords = pgTable(
	"supplier_records",
	{
		id: id(),
		supplierId: uuid("supplier_id")
			.notNull()
			.references(() => suppliers.id),
		jobId: uuid("job_id").references(() => jobs.id),
		purchaseRequestId: uuid("purchase_request_id").references(
			() => purchaseRequests.id,
		),
		/** The call that record_request captured. */
		callTaskId: uuid("call_task_id").references(() => tasks.id),
		/** The task that flags it to the owner. */
		flagTaskId: uuid("flag_task_id").references(() => tasks.id),
		kind: text("kind").notNull(),
		state: text("state").notNull().default("recorded"),
		said: text("said").notNull(),
		/** As they stated it; it changes no price of ours. */
		amountMinor: integer("amount_minor"),
		currency: text("currency"),
		decidedAt: ts("decided_at"),
		decidedBy: text("decided_by"),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
	},
	(t) => [
		check(
			"supplier_records_kind_check",
			sql`${t.kind} in (${oneOf(SUPPLIER_RECORD_KINDS)})`,
		),
		check(
			"supplier_records_state_check",
			sql`${t.state} in (${oneOf(SUPPLIER_RECORD_STATES)}) and (${t.state} = 'recorded') = (${t.decidedAt} is null) and (${t.decidedBy} is null or ${t.decidedBy} = 'owner') and (${t.decidedAt} is null) = (${t.decidedBy} is null)`,
		),
		check(
			"supplier_records_amount_check",
			sql`(${t.amountMinor} is null) = (${t.currency} is null) and (${t.amountMinor} is null or ${t.amountMinor} >= 0)`,
		),
		index("supplier_records_supplier_idx").on(t.supplierId),
		index("supplier_records_job_idx").on(t.jobId),
	],
);

export const deliveries = pgTable(
	"deliveries",
	{
		id: id(),
		supplierId: uuid("supplier_id")
			.notNull()
			.references(() => suppliers.id),
		jobId: uuid("job_id").references(() => jobs.id),
		purchaseRequestId: uuid("purchase_request_id").references(
			() => purchaseRequests.id,
		),
		items: text("items").notNull(),
		expectedFrom: ts("expected_from").notNull(),
		expectedTo: ts("expected_to").notNull(),
		state: text("state").notNull().default("expected"),
		closedAt: ts("closed_at"),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		check(
			"deliveries_state_check",
			sql`${t.state} in (${oneOf(DELIVERY_STATES)})`,
		),
		check("deliveries_window_check", sql`${t.expectedTo} > ${t.expectedFrom}`),
		index("deliveries_job_idx").on(t.jobId),
		index("deliveries_expected_idx").on(t.state, t.expectedFrom),
	],
);

/** The file is in the photo folder under a random name; a removed one is served no more. */
export const jobPhotos = pgTable(
	"job_photos",
	{
		id: id(),
		jobId: uuid("job_id")
			.notNull()
			.references(() => jobs.id),
		fileName: text("file_name").notNull(),
		mediaType: text("media_type").notNull(),
		bytes: integer("bytes").notNull(),
		contentSha256: text("content_sha256").notNull(),
		caption: text("caption"),
		stage: text("stage").notNull(),
		removedAt: ts("removed_at"),
		/** Set once the file itself is gone from the folder. */
		fileDeletedAt: ts("file_deleted_at"),
		isSeeded: isSeeded(),
		createdAt: createdAt(),
	},
	(t) => [
		unique("job_photos_file_name_key").on(t.fileName),
		check(
			"job_photos_stage_check",
			sql`${t.stage} in (${oneOf(PHOTO_STAGES)})`,
		),
		check(
			"job_photos_media_type_check",
			sql`${t.mediaType} in ('image/jpeg', 'image/png', 'image/webp')`,
		),
		check(
			"job_photos_file_name_check",
			sql`${t.fileName} ~ '^[0-9a-f]{32}[.](jpg|png|webp)$'`,
		),
		check(
			"job_photos_deleted_check",
			sql`${t.fileDeletedAt} is null or ${t.removedAt} is not null`,
		),
		index("job_photos_job_idx").on(t.jobId),
	],
);
