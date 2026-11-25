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
 * SMS and WhatsApp over the carrier's Messages resource, by fetch
 * (https://www.twilio.com/docs/messaging/api/message-resource, read 2026-11-24): one form POST
 * with To, From, Body (at most 1600 characters) and StatusCallback, basic authentication; the
 * answer names the message's `sid`. WhatsApp addresses are the number behind `whatsapp:`
 * (https://www.twilio.com/docs/whatsapp/api, read 2026-11-24); outside the 24 hours after the
 * person's last message only approved templates are accepted there, and this sender sends none,
 * so such a message comes back refused.
 *
 * The resource documents no idempotency key. The key is honoured here by remembering it in this
 * process; across processes the delivery row does it (one row, one key, never sent twice).
 */

const API = "https://api.twilio.com";
const MAX_BODY = 1600;
const E164 = /^\+[1-9]\d{7,14}$/;

export interface TwilioMessagesOptions {
	readonly account_sid: string;
	readonly auth_token: string;
	/** The number texts leave from. */
	readonly sms_from?: string | undefined;
	readonly whatsapp_from?: string | undefined;
	/** Where the provider reports what became of the message with this key. */
	readonly status_callback?: (idempotency_key: string) => string;
	/** Tests only: a local stand-in for the provider. */
	readonly base_url?: string;
	readonly fetch_impl?: typeof fetch;
	readonly timeout_ms?: number;
}

export class TwilioMessageSender implements DeliverySender {
	private readonly sent = new SentKeys();

	constructor(private readonly options: TwilioMessagesOptions) {}

	async send(message: DeliveryMessage): Promise<SendResult> {
		const { channel } = message;
		if (channel === "email")
			return failed("not_configured", "this sender sends no email");
		const from =
			channel === "sms" ? this.options.sms_from : this.options.whatsapp_from;
		if (from === undefined)
			return failed("not_configured", `no ${channel} number is configured`);
		if (!E164.test(message.to))
			return failed("rejected", "the number is not E.164");
		if (message.body.trim() === "" || message.body.length > MAX_BODY)
			return failed("rejected", "the text is empty or too long");
		return this.sent.once(message, () => this.post(message, from));
	}

	private async post(
		message: DeliveryMessage,
		from: string,
	): Promise<SendResult> {
		const { account_sid, auth_token, status_callback } = this.options;
		const prefix = message.channel === "whatsapp" ? "whatsapp:" : "";
		const form = new URLSearchParams({
			To: `${prefix}${message.to}`,
			From: `${prefix}${from}`,
			Body: message.body,
		});
		if (status_callback !== undefined)
			form.set("StatusCallback", status_callback(message.idempotency_key));
		const answer = await sendOnce(
			this.options.fetch_impl ?? fetch,
			`${this.options.base_url ?? API}/2010-04-01/Accounts/${account_sid}/Messages.json`,
			{
				headers: {
					authorization: `Basic ${Buffer.from(`${account_sid}:${auth_token}`).toString("base64")}`,
					"content-type": "application/x-www-form-urlencoded",
				},
				body: form.toString(),
			},
			this.options.timeout_ms ?? 15_000,
		);
		if ("code" in answer) return { ok: false, error: answer };
		const { status, body } = answer;
		if (status < 200 || status > 299)
			return refusedStatus(status, shortCode(field(body, "code")));
		const sid = field(body, "sid");
		return typeof sid === "string" && /^[A-Za-z0-9]{2,64}$/.test(sid)
			? ok({ provider_message_id: sid })
			: failed("unknown", "the provider's answer named no message");
	}
}
