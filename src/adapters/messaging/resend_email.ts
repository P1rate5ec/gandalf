import { ok } from "../../domain/shared/result.js";
import {
	failed,
	field,
	refusedStatus,
	type SendResult,
	SentKeys,
	sendOnce,
	shortCode,
} from "./http_outcome.js";
import type { DeliveryMessage, DeliverySender } from "./port.js";

/**
 * Email over a plain HTTPS API (https://resend.com/docs/api-reference/emails/send-email, read
 * 2026-11-24): one JSON POST, a bearer key, the answer is `{ id }`. An `Idempotency-Key` header of
 * at most 256 characters is kept for 24 hours
 * (https://resend.com/docs/dashboard/emails/idempotency-keys, read 2026-11-24): the same key with
 * the same message answers the first send's id. Plain text only: no HTML is ever built from a
 * message.
 */

const API = "https://api.resend.com";
const MAX_BODY = 50_000;
const MAX_KEY = 256;
const ADDRESS = /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/;

export interface ResendEmailOptions {
	readonly api_key: string;
	readonly from: string;
	readonly base_url?: string;
	readonly fetch_impl?: typeof fetch;
	readonly timeout_ms?: number;
}

/** One line, so that no text can add a header anywhere downstream. */
const oneLine = (text: string): string =>
	text
		.replace(/\p{Cc}+/gu, " ")
		.trim()
		.slice(0, 200);

export class ResendEmailSender implements DeliverySender {
	private readonly sent = new SentKeys();

	constructor(private readonly options: ResendEmailOptions) {}

	async send(message: DeliveryMessage): Promise<SendResult> {
		if (message.channel !== "email")
			return failed("not_configured", "this sender sends only email");
		const subject = oneLine(message.subject ?? "");
		if (!ADDRESS.test(message.to) || message.to.length > 254)
			return failed("rejected", "the address is not an email address");
		if (
			subject === "" ||
			message.body.trim() === "" ||
			message.body.length > MAX_BODY
		)
			return failed("rejected", "the subject or text is empty or too long");
		if (message.idempotency_key.length > MAX_KEY)
			return failed("rejected", "the key is too long");
		return this.sent.once(message, () => this.post(message, subject));
	}

	private async post(
		message: DeliveryMessage,
		subject: string,
	): Promise<SendResult> {
		const answer = await sendOnce(
			this.options.fetch_impl ?? fetch,
			`${this.options.base_url ?? API}/emails`,
			{
				headers: {
					authorization: `Bearer ${this.options.api_key}`,
					"content-type": "application/json",
					"idempotency-key": message.idempotency_key,
				},
				body: JSON.stringify({
					from: this.options.from,
					to: [message.to],
					subject,
					text: message.body,
				}),
			},
			this.options.timeout_ms ?? 15_000,
		);
		if ("code" in answer) return { ok: false, error: answer };
		const { status, body } = answer;
		const name = shortCode(field(body, "name"));
		// The first request with this key has not finished: its outcome is not known here.
		if (status === 409 && name === "concurrent_idempotent_requests")
			return failed("unknown", "the same message is being sent");
		if (status < 200 || status > 299) return refusedStatus(status, name);
		const id = field(body, "id");
		return typeof id === "string" && /^[A-Za-z0-9-]{2,64}$/.test(id)
			? ok({ provider_message_id: id })
			: failed("unknown", "the provider's answer named no message");
	}
}
