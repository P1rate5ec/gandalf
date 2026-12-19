import { z } from "zod";

/**
 * Online payment by link (D-181): which payment provider makes the hosted checkout pages, and the
 * provider's signing secret for its events. OFF by default; every value here is set by Bobby
 * alone (docs/runbooks/payments.md). Nothing is called and nothing is accepted while it is off.
 */

export const PAYMENTS_SECRETS = [
	"STRIPE_SECRET_KEY",
	"STRIPE_WEBHOOK_SECRET",
] as const;

const httpsAddress = z.string().refine((value) => {
	try {
		const url = new URL(value);
		return (
			url.protocol === "https:" &&
			url.username === "" &&
			url.password === "" &&
			value.length <= 500 &&
			!/\s/.test(value)
		);
	} catch {
		return false;
	}
});

export const PAYMENTS_ENV = {
	/** `off` (the default) or `stripe`. */
	PAYMENTS_PROVIDER: z.enum(["off", "stripe"]).default("off"),
	/** A secret or restricted key of the business's own provider account. */
	STRIPE_SECRET_KEY: z
		.string()
		.regex(/^(sk|rk)_(test|live)_[A-Za-z0-9]{8,}$/)
		.optional(),
	/** The signing secret of the webhook endpoint (`whsec_...`), for `pnpm carrier`. */
	STRIPE_WEBHOOK_SECRET: z.string().startsWith("whsec_").min(16).optional(),
	/** Where the customer lands after paying or leaving the page: the business's own https page. */
	PAYMENTS_RETURN_URL: httpsAddress.optional(),
} as const;

const schema = z.object(PAYMENTS_ENV);
export type PaymentsEnv = z.output<typeof schema>;

export type PaymentsSettings =
	| { readonly provider: "off" }
	| {
			readonly provider: "stripe";
			/** Undefined: no page can be made (the owner is told so); events may still be taken. */
			readonly secret_key: string | undefined;
			readonly webhook_secret: string | undefined;
			readonly return_url: string | undefined;
	  };

/** Why online payment is not usable as configured: names only, never a value. */
export function paymentsProblems(env: PaymentsEnv): string[] {
	if (env.PAYMENTS_PROVIDER === "off") return [];
	return [
		...(env.STRIPE_SECRET_KEY === undefined
			? ["STRIPE_SECRET_KEY is required with PAYMENTS_PROVIDER=stripe"]
			: []),
		...(env.PAYMENTS_RETURN_URL === undefined
			? ["PAYMENTS_RETURN_URL is required with PAYMENTS_PROVIDER=stripe"]
			: []),
	];
}

/**
 * The settings from the environment. A value that is not right is an error naming the variable
 * only (never its value): a half-written key must not quietly turn payments on or off.
 */
export function paymentsSettings(
	source: Readonly<Record<string, string | undefined>>,
): { settings: PaymentsSettings; problems: string[] } {
	const picked: Record<string, string> = {};
	for (const name of Object.keys(PAYMENTS_ENV)) {
		const value = source[name];
		if (value !== undefined && value !== "") picked[name] = value;
	}
	const parsed = schema.safeParse(picked);
	if (!parsed.success)
		return {
			settings: { provider: "off" },
			problems: [
				...new Set(
					parsed.error.issues.map(
						(issue) => `${String(issue.path[0])} is not valid`,
					),
				),
			],
		};
	return {
		settings: paymentsSettingsOf(parsed.data),
		problems: paymentsProblems(parsed.data),
	};
}

/** The settings from an environment already parsed (`loadEnv`). */
export function paymentsSettingsOf(env: PaymentsEnv): PaymentsSettings {
	return env.PAYMENTS_PROVIDER === "off"
		? { provider: "off" }
		: {
				provider: "stripe",
				secret_key: env.STRIPE_SECRET_KEY,
				webhook_secret: env.STRIPE_WEBHOOK_SECRET,
				return_url: env.PAYMENTS_RETURN_URL,
			};
}
