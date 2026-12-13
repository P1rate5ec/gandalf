/**
 * Push notifications to the owner's own phones (D-158). The owner world hands over a message that
 * is already in plain, safe words (no customer data, no money: src/owner/push/words.ts); an adapter
 * only carries it. No vendor SDK.
 */

/** Where a tap on the notification opens, in the phone contract's link shape. */
export interface PushLink {
	readonly tab: string;
	readonly id?: string;
}

export interface PushMessage {
	/** The phone's push token (an Expo push token). */
	readonly to: string;
	readonly title: string;
	readonly body: string;
	/** Opens the right screen on a tap; absent: Today. */
	readonly link?: PushLink;
	/**
	 * An emergency: iOS interruption level `time-sensitive`, high priority, the `urgent` Android
	 * channel. Otherwise `active`, default priority, the `default` channel.
	 */
	readonly urgent: boolean;
	/** The app icon's badge (iOS): how many things are open. */
	readonly badge?: number;
	/** Seconds the push service keeps trying a phone that is off. */
	readonly ttl_seconds: number;
	/** A newer notification with the same id replaces the older one on the phone. */
	readonly collapse_id?: string;
}

/**
 * The push service's answer to one message, in the order sent.
 * - `ok`: the service took it; `id` is the receipt to read later. Not proof of delivery.
 * - `error`: it was refused. `dead`: the token is no longer registered: stop sending to it.
 */
export type PushTicket =
	| { readonly ok: true; readonly id: string }
	| { readonly ok: false; readonly dead: boolean; readonly error: string };

/** What a receipt says; ids without a receipt yet are left out of the answer. */
export type PushReceipt =
	| { readonly ok: true }
	| { readonly ok: false; readonly dead: boolean; readonly error: string };

export interface PushSender {
	/** Up to MAX_PUSH_BATCH messages; one ticket per message, in order. */
	send(messages: readonly PushMessage[]): Promise<PushTicket[]>;
	/** Up to MAX_RECEIPT_IDS ids. */
	receipts(ids: readonly string[]): Promise<ReadonlyMap<string, PushReceipt>>;
}

/** The Expo push service takes at most 100 messages per request. */
export const MAX_PUSH_BATCH = 100;
/** And at most 1000 receipt ids per request. */
export const MAX_RECEIPT_IDS = 1000;

/**
 * The whole request failed (network, 429, 5xx, a refused access token): nothing was taken, so the
 * caller may try again later. `retry` is false when trying again cannot help (a 400, 401 or 403).
 */
export class PushUnavailable extends Error {
	constructor(
		readonly code: string,
		readonly retry: boolean,
	) {
		super("push service unavailable");
		this.name = "PushUnavailable";
	}
}

/** An error code as it may be kept or logged: letters and underscores only. */
export function pushErrorCode(value: unknown): string {
	return typeof value === "string" && /^[A-Za-z_]{1,64}$/.test(value)
		? value
		: "unknown";
}
