import type { Result } from "../../domain/shared/result.js";

export interface OutboundMessage {
	channel: "sms" | "email";
	to: string;
	body: string;
	/** Same key, same message: a provider must not send it twice. */
	idempotency_key: string;
}

export interface MessageSendError {
	code: "not_configured" | "rejected" | "unavailable";
	message: string;
}

export interface MessageSender {
	send(
		message: OutboundMessage,
	): Promise<Result<{ provider_message_id: string }, MessageSendError>>;
}

/*
 * The port the real senders and the delivery worker speak: the one above, wider. The follow-up
 * engine's claim vocabulary is pinned to the one above in both directions (claim_run.test.ts), so
 * the channel and the outcome the engine does not have are added here and not there. Every
 * DeliverySender takes every OutboundMessage.
 */

export type MessageChannel = "sms" | "whatsapp" | "email";

export interface DeliveryMessage extends Omit<OutboundMessage, "channel"> {
	channel: MessageChannel;
	/** Email only. */
	subject?: string;
}

/**
 * - `not_configured`: nothing can be sent on this channel; nothing was.
 * - `rejected`: the provider refused it; it was not sent and never will be as it stands.
 * - `unavailable`: it certainly was not sent; it may be tried again later.
 * - `unknown`: it was handed over and no clear answer came. It may have been sent: it must not
 *   be sent again unless someone finds out.
 */
export interface DeliverySendError {
	code: MessageSendError["code"] | "unknown";
	/** Fixed words and the provider's short code; never an address or a word of the message. */
	message: string;
}

export interface DeliverySender {
	send(
		message: DeliveryMessage,
	): Promise<Result<{ provider_message_id: string }, DeliverySendError>>;
}
