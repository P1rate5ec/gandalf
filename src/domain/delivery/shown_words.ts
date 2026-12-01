/*
 * What a page says of one message, from that message's own delivery record (FL-119). No word here
 * says that a message did not go out: with no record it is prepared, and no more is known.
 */

/** The states of a delivery record (src/db/schema_carrier.ts). */
export type ShownDeliveryState =
	| "sending"
	| "retry"
	| "sent"
	| "delivered"
	| "undelivered"
	| "failed"
	| "unknown"
	| "blocked";

const WORDS: Readonly<Record<ShownDeliveryState, string>> = {
	sending: "Being sent",
	retry: "Waiting to be tried again",
	sent: "Sent",
	delivered: "Delivered",
	undelivered: "Not delivered",
	failed: "Could not be sent",
	unknown: "Not known whether it went out",
	blocked: "Held back",
};

/** undefined: the message has no record. */
export function shownDeliveryWords(
	state: ShownDeliveryState | undefined,
): string {
	return state === undefined ? "Prepared" : WORDS[state];
}
