/** The stored words of the back office; the database checks are built from them. */

export const TAX_CLASSES = Object.freeze(["standard", "exempt"] as const);
export type TaxClass = (typeof TAX_CLASSES)[number];

/** unknown: no tax is configured, so a document says tax is not included. */
export const TAX_STATUSES = Object.freeze([
	"unknown",
	"included",
	"added",
] as const);
export type TaxStatus = (typeof TAX_STATUSES)[number];

/** Where a line's price came from. `document`: copied from an accepted estimate or change order. */
export const PRICE_SOURCES = Object.freeze([
	"price_book",
	"owner",
	"document",
] as const);
export type PriceSource = (typeof PRICE_SOURCES)[number];

/*
 * awaiting_release: the message is in the outbox and waits for the owner's yes to its exact
 * words and address. The document is sent, or issued, only when that yes is given.
 */

export const ESTIMATE_STATES = Object.freeze([
	"draft",
	"approved",
	"awaiting_release",
	"sent",
	"accepted",
	"declined",
	"expired",
] as const);
export type EstimateState = (typeof ESTIMATE_STATES)[number];

export const CHANGE_ORDER_STATES = Object.freeze([
	"draft",
	"approved",
	"awaiting_release",
	"sent",
	"accepted",
	"declined",
	"cancelled",
] as const);
export type ChangeOrderState = (typeof CHANGE_ORDER_STATES)[number];

export const INVOICE_KINDS = Object.freeze([
	"deposit",
	"progress",
	"final",
	"other",
] as const);
export type InvoiceKind = (typeof INVOICE_KINDS)[number];

/** Overdue is not stored: it is an open invoice whose due day has passed. */
export const INVOICE_STATES = Object.freeze([
	"draft",
	"awaiting_release",
	"issued",
	"part_paid",
	"paid",
	"void",
] as const);
export type InvoiceState = (typeof INVOICE_STATES)[number];

/** No card: a card is never taken, written down or recorded here (invariant 6). */
export const PAYMENT_METHODS = Object.freeze([
	"cash",
	"cheque",
	"e_transfer",
	"bank_transfer",
	"other",
] as const);
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * How a payment made on a provider's hosted page is recorded (D-181). Never entered by hand: only
 * the provider's signed event writes it, and it says only that a card was used THERE; no card
 * detail comes with it.
 */
export const ONLINE_PAYMENT_METHOD = "card_online";
/** Every method a payment row may hold: the owner's own, and the provider's. */
export const RECORDED_PAYMENT_METHODS = Object.freeze([
	...PAYMENT_METHODS,
	ONLINE_PAYMENT_METHOD,
] as const);
/** Who a payment row was recorded by: the owner, or the provider's signed event. */
export const PAYMENT_RECORDERS = Object.freeze([
	"owner",
	"payment_provider",
] as const);

export const PURCHASE_REQUEST_STATES = Object.freeze([
	"draft",
	"awaiting_release",
	"sent",
	"answered",
	"closed",
	"cancelled",
] as const);
export type PurchaseRequestState = (typeof PURCHASE_REQUEST_STATES)[number];

export const SUPPLIER_RECORD_KINDS = Object.freeze([
	"quote",
	"backorder",
	"substitution",
	"price_change",
	"note",
] as const);
export type SupplierRecordKind = (typeof SUPPLIER_RECORD_KINDS)[number];

/** Kinds the owner has to look at: each raises a task. */
export const FLAGGED_SUPPLIER_KINDS: readonly SupplierRecordKind[] =
	Object.freeze(["backorder", "substitution", "price_change"] as const);

export const SUPPLIER_RECORD_STATES = Object.freeze([
	"recorded",
	"agreed",
	"refused",
] as const);
export type SupplierRecordState = (typeof SUPPLIER_RECORD_STATES)[number];

export const DELIVERY_STATES = Object.freeze([
	"expected",
	"arrived",
	"cancelled",
] as const);
export type DeliveryState = (typeof DELIVERY_STATES)[number];

export const PHOTO_STAGES = Object.freeze([
	"before",
	"during",
	"after",
	"issue",
	"delivery",
] as const);
export type PhotoStage = (typeof PHOTO_STAGES)[number];
