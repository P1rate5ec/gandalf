import { ChannelSenders } from "../adapters/messaging/channels.js";
import type {
	DeliverySender,
	MessageChannel,
} from "../adapters/messaging/port.js";
import { ResendEmailSender } from "../adapters/messaging/resend_email.js";
import { TwilioMessageSender } from "../adapters/messaging/twilio_messages.js";
import type { CarrierEnv } from "../config/carrier_env.js";
import type { DeliverySettings } from "../services/delivery/settings.js";

/** What `pnpm carrier` and `pnpm deliver` build from the same settings. */

export function channelsOf(env: CarrierEnv): ReadonlySet<MessageChannel> {
	const account =
		env.TWILIO_ACCOUNT_SID !== undefined && env.TWILIO_AUTH_TOKEN !== undefined;
	const channels = new Set<MessageChannel>();
	if (account && env.TWILIO_PHONE_NUMBER !== undefined) channels.add("sms");
	if (account && env.TWILIO_WHATSAPP_NUMBER !== undefined)
		channels.add("whatsapp");
	if (env.RESEND_API_KEY !== undefined && env.RESEND_FROM !== undefined)
		channels.add("email");
	return channels;
}

export function deliverySettings(env: CarrierEnv): DeliverySettings {
	return {
		outbound_messages: env.DELIVERY_OUTBOUND_MESSAGES,
		follow_ups: env.DELIVERY_FOLLOW_UPS,
		owner_alerts: env.DELIVERY_OWNER_ALERTS,
		text_replies: env.CARRIER_TEXT_REPLIES,
		call_notes: env.DELIVERY_CALL_NOTES,
		allow_list: env.DELIVERY_ALLOW_LIST,
		since: env.DELIVERY_SINCE,
		max_age_ms: env.DELIVERY_MAX_AGE_HOURS * 3_600_000,
		daily_cap: env.DELIVERY_DAILY_CAP,
		daily_cap_per_recipient: env.DELIVERY_DAILY_CAP_PER_RECIPIENT,
		reply_daily_cap: env.CARRIER_TEXT_REPLIES_DAILY_CAP,
		reply_daily_cap_per_recipient:
			env.CARRIER_TEXT_REPLIES_DAILY_CAP_PER_RECIPIENT,
		channels: channelsOf(env),
		alert: {
			channel: env.OWNER_ALERT_CHANNEL,
			first: env.OWNER_ALERT_TO,
			second: env.OWNER_ALERT_SECOND_TO,
			chase_ms: env.OWNER_ALERT_CHASE_MINUTES * 60_000,
			max_per_person: env.OWNER_ALERT_MAX_CHASES,
		},
	};
}

/** The real senders of the channels that are configured; nothing is sent by building them. */
export function deliverySender(
	env: CarrierEnv,
	/** Tests only: local stand-ins for the providers. */
	local: { readonly twilio?: string; readonly resend?: string } = {},
): DeliverySender {
	const channels = channelsOf(env);
	const {
		TWILIO_ACCOUNT_SID: account_sid,
		TWILIO_AUTH_TOKEN: auth_token,
		CARRIER_PUBLIC_URL: origin,
	} = env;
	const twilio =
		account_sid === undefined || auth_token === undefined
			? undefined
			: new TwilioMessageSender({
					account_sid,
					auth_token,
					sms_from: env.TWILIO_PHONE_NUMBER,
					whatsapp_from: env.TWILIO_WHATSAPP_NUMBER,
					...(origin === undefined
						? {}
						: {
								status_callback: (key) =>
									`${origin}/twilio/message-status?d=${key}`,
							}),
					...(local.twilio === undefined ? {} : { base_url: local.twilio }),
				});
	return new ChannelSenders({
		...(twilio !== undefined && channels.has("sms") ? { sms: twilio } : {}),
		...(twilio !== undefined && channels.has("whatsapp")
			? { whatsapp: twilio }
			: {}),
		...(env.RESEND_API_KEY !== undefined && env.RESEND_FROM !== undefined
			? {
					email: new ResendEmailSender({
						api_key: env.RESEND_API_KEY,
						from: env.RESEND_FROM,
						...(local.resend === undefined ? {} : { base_url: local.resend }),
					}),
				}
			: {}),
	});
}
