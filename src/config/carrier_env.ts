import { z } from "zod";

/**
 * The settings of the phone company, of email and of the delivery worker. Everything that
 * answers, sends or rings is off unless its own switch says on, and nobody is on the allow-list
 * until someone is put there.
 */

const onOff = z.enum(["on", "off"]).transform((value) => value === "on");
const e164 = z.string().regex(/^\+[1-9]\d{7,14}$/);
const email = z
	.string()
	.max(254)
	.regex(/^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/);
const whole = (min: number, max: number, fallback: number) =>
	z
		.string()
		.regex(/^\d{1,6}$/)
		.transform(Number)
		.refine((n) => n >= min && n <= max)
		.default(fallback);

/** Who may be sent anything: nobody, these addresses, or everyone the other rules allow. */
export type AllowList =
	| { readonly kind: "nobody" }
	| { readonly kind: "everyone" }
	| { readonly kind: "only"; readonly addresses: readonly string[] };

const allowList = z
	.string()
	.max(20_000)
	.transform((value, ctx): AllowList => {
		const items = value
			.split(",")
			.map((item) => item.trim())
			.filter((item) => item !== "");
		if (items.length === 0) return { kind: "nobody" };
		if (items.length === 1 && items[0] === "everyone")
			return { kind: "everyone" };
		for (const item of items)
			if (!e164.safeParse(item).success && !email.safeParse(item).success) {
				ctx.addIssue({
					code: "custom",
					message:
						"must be a comma-separated list of +E.164 numbers and email addresses, or the one word everyone",
				});
				return z.NEVER;
			}
		return { kind: "only", addresses: items.map((i) => i.toLowerCase()) };
	});

/** A public https origin, with no path, user, port trick or trailing slash. */
const httpsOrigin = z.string().refine((value) => {
	try {
		return new URL(value).origin === value && value.startsWith("https://");
	} catch {
		return false;
	}
});
const httpOrigin = z.string().refine((value) => {
	try {
		return /^https?:/.test(value) && new URL(value).origin === value;
	} catch {
		return false;
	}
});

export const CARRIER_SECRETS = [
	"TWILIO_AUTH_TOKEN",
	"RESEND_API_KEY",
	"RESEND_WEBHOOK_SECRET",
] as const;

export const CARRIER_ENV = {
	TWILIO_ACCOUNT_SID: z
		.string()
		.regex(/^AC[0-9a-fA-F]{32}$/)
		.optional(),
	TWILIO_AUTH_TOKEN: z.string().min(16).optional(),
	/** The business number: calls and texts arrive at it, texts leave from it. */
	TWILIO_PHONE_NUMBER: e164.optional(),
	TWILIO_WHATSAPP_NUMBER: e164.optional(),
	/** The address the phone company reaches this server at; signatures are checked over it. */
	CARRIER_PUBLIC_URL: httpsOrigin.optional(),
	CARRIER_HOST: z.string().min(1).default("127.0.0.1"),
	CARRIER_PORT: z.coerce.number().int().min(1).max(65535).default(4340),
	/** Unset: the brain on this machine, at BRAIN_PORT. */
	CARRIER_BRAIN_URL: httpOrigin.optional(),
	CARRIER_VOICE: onOff.default(false),
	CARRIER_TEXTS: onOff.default(false),
	/** Whether the receptionist's replies to texts are really sent. */
	CARRIER_TEXT_REPLIES: onOff.default(false),
	CARRIER_TEXT_REPLIES_DAILY_CAP: whole(0, 10_000, 200),
	CARRIER_TEXT_REPLIES_DAILY_CAP_PER_RECIPIENT: whole(0, 200, 30),
	CARRIER_TRANSFER_NUMBER: e164.optional(),
	CARRIER_VOICEMAIL: onOff.default(false),
	CARRIER_FALLBACK_MESSAGE: z.string().min(1).max(600).optional(),
	CARRIER_SPOOL_DIR: z.string().min(1).default("var/spool-carrier"),
	CARRIER_LANGUAGE: z
		.string()
		.regex(/^[a-z]{2}-[A-Z]{2}$/)
		.default("en-CA"),
	CARRIER_TTS_PROVIDER: z.string().min(1).max(40).optional(),
	CARRIER_TTS_VOICE: z.string().min(1).max(100).optional(),
	CARRIER_MAX_CALLS: whole(1, 100, 10),
	RESEND_API_KEY: z.string().min(8).optional(),
	RESEND_FROM: z.string().min(3).max(320).optional(),
	RESEND_WEBHOOK_SECRET: z.string().startsWith("whsec_").min(16).optional(),
	DELIVERY_OUTBOUND_MESSAGES: onOff.default(false),
	DELIVERY_FOLLOW_UPS: onOff.default(false),
	DELIVERY_OWNER_ALERTS: onOff.default(false),
	/** A text to OWNER_ALERT_TO after each phone call: its note. */
	DELIVERY_CALL_NOTES: onOff.default(false),
	DELIVERY_ALLOW_LIST: allowList.default({ kind: "nobody" }),
	/** Nothing made before this moment is ever sent. Required before anything is. */
	DELIVERY_SINCE: z.iso
		.datetime({ offset: true })
		.transform((value) => new Date(value))
		.optional(),
	DELIVERY_MAX_AGE_HOURS: whole(1, 168, 24),
	DELIVERY_DAILY_CAP: whole(0, 10_000, 20),
	DELIVERY_DAILY_CAP_PER_RECIPIENT: whole(0, 100, 2),
	OWNER_ALERT_TO: e164.optional(),
	OWNER_ALERT_CHANNEL: z.enum(["sms", "whatsapp"]).default("sms"),
	OWNER_ALERT_SECOND_TO: e164.optional(),
	OWNER_ALERT_CHASE_MINUTES: whole(1, 120, 5),
	/** How many times each person is told, the first time included. */
	OWNER_ALERT_MAX_CHASES: whole(1, 10, 3),
} as const;

type CarrierEnvSchema = z.ZodObject<typeof CARRIER_ENV>;
export type CarrierEnv = z.output<CarrierEnvSchema>;

const missing = (
	env: CarrierEnv,
	why: string,
	names: readonly (keyof CarrierEnv)[],
): string[] =>
	names
		.filter((name) => env[name] === undefined)
		.map((name) => `${name} is required ${why}`);

const different = (
	a: string | undefined,
	b: string | undefined,
	names: string,
): string[] =>
	a !== undefined && a === b ? [`${names} must not be the same number`] : [];

/** Why `pnpm carrier` cannot start: names only. Empty when it can. */
export function carrierServerProblems(env: CarrierEnv): string[] {
	return [
		...(env.CARRIER_VOICE || env.CARRIER_TEXTS
			? []
			: ["CARRIER_VOICE and CARRIER_TEXTS are both off: nothing to answer"]),
		...missing(env, "for pnpm carrier", [
			"TWILIO_ACCOUNT_SID",
			"TWILIO_AUTH_TOKEN",
			"TWILIO_PHONE_NUMBER",
			"CARRIER_PUBLIC_URL",
		]),
		...different(
			env.CARRIER_TRANSFER_NUMBER,
			env.TWILIO_PHONE_NUMBER,
			"CARRIER_TRANSFER_NUMBER and TWILIO_PHONE_NUMBER",
		),
		...(env.CARRIER_TEXT_REPLIES ? sinceProblem(env) : []),
	];
}

const sinceProblem = (env: CarrierEnv): string[] =>
	missing(env, "before anything is sent", ["DELIVERY_SINCE"]);

/** Why the delivery worker cannot send: names only. Empty when it can (or has nothing on). */
export function deliveryProblems(env: CarrierEnv): string[] {
	const customers = env.DELIVERY_OUTBOUND_MESSAGES || env.DELIVERY_FOLLOW_UPS;
	const owner = env.DELIVERY_OWNER_ALERTS || env.DELIVERY_CALL_NOTES;
	if (!customers && !owner) return [];
	return [
		...sinceProblem(env),
		...missing(env, "before anything is sent", [
			"TWILIO_ACCOUNT_SID",
			"TWILIO_AUTH_TOKEN",
			"TWILIO_PHONE_NUMBER",
		]),
		...(env.RESEND_API_KEY === undefined
			? []
			: missing(env, "with RESEND_API_KEY", ["RESEND_FROM"])),
		...(owner
			? [
					...missing(
						env,
						env.DELIVERY_OWNER_ALERTS
							? "with DELIVERY_OWNER_ALERTS on"
							: "with DELIVERY_CALL_NOTES on",
						["OWNER_ALERT_TO"],
					),
					...different(
						env.OWNER_ALERT_TO,
						env.TWILIO_PHONE_NUMBER,
						"OWNER_ALERT_TO and TWILIO_PHONE_NUMBER",
					),
				]
			: []),
		...(env.DELIVERY_OWNER_ALERTS
			? [
					...(env.OWNER_ALERT_CHANNEL === "whatsapp"
						? missing(env, "for owner alerts by WhatsApp", [
								"TWILIO_WHATSAPP_NUMBER",
							])
						: []),
					...different(
						env.OWNER_ALERT_TO,
						env.OWNER_ALERT_SECOND_TO,
						"OWNER_ALERT_TO and OWNER_ALERT_SECOND_TO",
					),
				]
			: []),
	];
}
