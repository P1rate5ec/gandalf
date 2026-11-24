import { MAX_AMOUNT_MINOR_UNITS } from "./money_math.js";

/*
 * Offers a follow-up may state (invariant 4, spec E-06): decided here, in integer minor
 * units with a currency, from an owner-approved policy version. A model never supplies an
 * amount; a message states one only through the words this file gives.
 */

export const FOLLOW_UP_OFFER_KINDS = Object.freeze([
	"referral_reward",
	"repeat_customer",
] as const);
export type FollowUpOfferKind = (typeof FOLLOW_UP_OFFER_KINDS)[number];

export interface FollowUpOffer {
	readonly kind: FollowUpOfferKind;
	/** null: a referral request that names no reward. A repeat-customer offer needs one. */
	readonly amount_minor: number | null;
	readonly currency: string | null;
}

export type OfferProblem =
	| "unknown_kind"
	| "amount_invalid"
	| "currency_invalid"
	| "amount_required";

const CURRENCY = /^[A-Z]{3}$/;

export function checkFollowUpOffer(offer: {
	readonly kind: unknown;
	readonly amount_minor: unknown;
	readonly currency: unknown;
}): { ok: true; value: FollowUpOffer } | { ok: false; problem: OfferProblem } {
	const kind = FOLLOW_UP_OFFER_KINDS.find((k) => k === offer.kind);
	if (kind === undefined) return { ok: false, problem: "unknown_kind" };
	if (offer.amount_minor === null && offer.currency === null)
		return kind === "referral_reward"
			? { ok: true, value: { kind, amount_minor: null, currency: null } }
			: { ok: false, problem: "amount_required" };
	const amount = offer.amount_minor;
	if (
		typeof amount !== "number" ||
		!Number.isSafeInteger(amount) ||
		amount <= 0 ||
		amount > MAX_AMOUNT_MINOR_UNITS
	)
		return { ok: false, problem: "amount_invalid" };
	if (typeof offer.currency !== "string" || !CURRENCY.test(offer.currency))
		return { ok: false, problem: "currency_invalid" };
	return {
		ok: true,
		value: { kind, amount_minor: amount, currency: offer.currency },
	};
}

/** The only words for an offer's amount: "25.00 CAD". Undefined when it names none. */
export function followUpOfferWords(offer: FollowUpOffer): string | undefined {
	if (offer.amount_minor === null || offer.currency === null) return undefined;
	const whole = Math.trunc(offer.amount_minor / 100);
	const cents = String(offer.amount_minor % 100).padStart(2, "0");
	return `${whole}.${cents} ${offer.currency}`;
}
