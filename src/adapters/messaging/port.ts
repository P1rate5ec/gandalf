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
