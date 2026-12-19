import type {
	PaymentPort,
	PaymentWebhookPort,
} from "../adapters/payments/port.js";
import { StripeCheckout } from "../adapters/payments/stripe_checkout.js";
import { stripeWebhook } from "../adapters/payments/stripe_webhook.js";
import type { PaymentsSettings } from "../config/payments_env.js";

/*
 * Online payment by link (D-181): the provider as the settings say, built here so nothing else
 * names a vendor. Off (the default), or a setting missing, is undefined: no page is made and no
 * event is taken. Building the port calls nothing; only the owner's "Send pay link" does.
 */

/** What makes the pages (`pnpm phone:api`, the owner's tools). */
export function paymentPortOf(
	settings: PaymentsSettings,
	/** Tests only: a local stand-in for the provider. */
	local: {
		readonly base_url?: string;
		readonly fetch_impl?: typeof fetch;
	} = {},
): PaymentPort | undefined {
	if (
		settings.provider !== "stripe" ||
		settings.secret_key === undefined ||
		settings.return_url === undefined
	)
		return undefined;
	return new StripeCheckout({
		api_key: settings.secret_key,
		return_url: settings.return_url,
		...local,
	});
}

/** What reads the provider's signed events (`pnpm carrier`). */
export function paymentWebhookOf(
	settings: PaymentsSettings,
	now: () => Date,
): PaymentWebhookPort | undefined {
	if (settings.provider !== "stripe" || settings.webhook_secret === undefined)
		return undefined;
	return stripeWebhook(settings.webhook_secret, now);
}
