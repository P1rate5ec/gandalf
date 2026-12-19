/*
 * Online payment by link (D-181). What Gandalf may ask of a payment provider, and what it takes
 * from one: a hosted checkout page for one exact amount, and the provider's signed word that it
 * was paid or lapsed. The customer types the card on the provider's page; no card number, expiry
 * or security code ever reaches this code, a prompt, a log or a transcript (invariant 6), and
 * nothing here can take, move or refund money by itself.
 *
 * The amount is decided in src/domain/pricing (invariant 4) and only carried here.
 */

export interface CheckoutRequest {
	/** The pay link's own id (a uuid): the provider hands it back with every event. */
	readonly reference: string;
	readonly amount_minor: number;
	/** ISO 4217, upper case. */
	readonly currency: string;
	/** One line the customer sees on the page, written by code ("Invoice 12, Example Build Co"). */
	readonly description: string;
	/** After this moment the page no longer takes a payment. */
	readonly expires_at: Date;
}

export interface CheckoutSession {
	readonly session_id: string;
	/** The hosted page: an https address at the provider. */
	readonly url: string;
	readonly expires_at: Date;
}

export type PaymentFailure =
	/** No provider is switched on, or its key is refused. */
	| "not_configured"
	/** The provider refused the request as written. */
	| "rejected"
	/** It could not be reached, or did not answer in time. */
	| "unavailable"
	/** It answered something this code does not trust. */
	| "bad_answer";

export type PaymentResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly code: PaymentFailure };

export interface PaymentPort {
	/** A short lower-case name kept with every link and event: "stripe", "fake". */
	readonly provider: string;
	/** The hosts its checkout pages live on (PAY_LINK_HOSTS); a page elsewhere is not used. */
	readonly link_hosts: readonly string[];
	createCheckout(
		request: CheckoutRequest,
	): Promise<PaymentResult<CheckoutSession>>;
	/** Closes a page nobody should pay on any more. Best effort; a lapse does the same later. */
	expireCheckout(session_id: string): Promise<PaymentResult<null>>;
}

/** A provider's signed word about one checkout page. Holds no card data and no customer words. */
export interface PaymentEvent {
	readonly provider: string;
	/** The provider's own id of the event: the same event is taken once. */
	readonly event_id: string;
	readonly kind: "checkout_paid" | "checkout_expired";
	readonly session_id: string;
	/** The reference given at createCheckout, when the provider handed it back. */
	readonly reference: string | null;
	/** What it says was paid, as it says it; checked against the link before anything is recorded. */
	readonly amount_minor: number | null;
	readonly currency: string | null;
}

export interface PaymentWebhookPort {
	readonly provider: string;
	/**
	 * A verified event, "ignored" for a verified one that says nothing of a checkout page, undefined
	 * when the signature, the age or the shape is not right (the caller answers 403, no words).
	 */
	read(input: {
		readonly raw: string;
		readonly headers: Readonly<Record<string, string | undefined>>;
	}): PaymentEvent | "ignored" | undefined;
}

/** A checkout page lives at most this long (the provider's own limit for a hosted session). */
export const CHECKOUT_MAX_MS = 24 * 3_600_000;
export const SESSION_ID = /^[A-Za-z0-9_]{4,200}$/;
export const EVENT_ID = /^[A-Za-z0-9_]{4,200}$/;

/*
 * The hosts each payment provider's hosted checkout pages live on (FL-410). The written-draft
 * check (D-179) lets such an address through only on a message that carries an invoice's pay link
 * and only where it is exactly the address stored for that link; any other link is still flagged.
 * A provider not named here has no allowed host: its links are flagged (fail closed).
 */
export const PAY_LINK_HOSTS: Readonly<Record<string, readonly string[]>> = {
	stripe: ["checkout.stripe.com"],
	fake: ["pay.example.test"],
};

/** The checkout hosts of one provider; none for a provider not known here. */
export const payLinkHostsOf = (provider: string): readonly string[] =>
	Object.hasOwn(PAY_LINK_HOSTS, provider)
		? (PAY_LINK_HOSTS[provider] ?? [])
		: [];
