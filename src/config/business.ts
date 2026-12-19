import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { LEAD_EMAIL_SOURCES } from "../domain/lead_email/index.js";
import { MAX_AMOUNT_MINOR_UNITS } from "../domain/pricing/index.js";
import {
	APPOINTMENT_MODES,
	APPOINTMENT_TYPES,
} from "../domain/scheduling/index.js";

/**
 * What the receptionist may say about the business (Layer 3).
 * Every business fact is optional and absent by default; an absent fact is
 * "unknown" and the receptionist says someone will follow up (invariant 2).
 */

export class ConfigError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "ConfigError";
	}
}

const timeOfDay = z
	.string()
	.regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be a 24-hour time written HH:MM");
const isoDate = z.iso.date();
const nonEmpty = z.string().trim().min(1, "must not be empty");
const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().nonnegative();

const timeWindow = z
	.strictObject({
		day: z.number().int().min(0).max(6),
		open: timeOfDay,
		close: timeOfDay,
	})
	.superRefine((window, ctx) => {
		if (window.close <= window.open) {
			ctx.addIssue({
				code: "custom",
				path: ["close"],
				message: "must be later than open",
			});
		}
	});

const currencyCode = z
	.string()
	.regex(/^[A-Z]{3}$/, "must be an ISO 4217 code such as CAD");

/**
 * D-026: a fee carries its own currency and an amount within the money limit, and
 * applies to the whole order or to each unit; anything else could only misprice.
 */
const fee = z.strictObject({
	id: nonEmpty,
	label: nonEmpty,
	amount_cents: nonNegativeInt.max(
		MAX_AMOUNT_MINOR_UNITS,
		`must be at most ${MAX_AMOUNT_MINOR_UNITS} (the money limit)`,
	),
	applies_to: z.enum(["order", "unit"]),
	currency: currencyCode,
});

/** D-026: an added tax needs its rate; without one every quote would be refused. */
const tax = z
	.strictObject({
		mode: z.enum(["unknown", "included", "added"]).default("unknown"),
		rate_bps: z.number().int().min(0).max(10_000).optional(),
	})
	.superRefine((value, ctx) => {
		if (value.mode === "added" && value.rate_bps === undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["rate_bps"],
				message:
					"is required when mode is added: a whole number of basis points from 0 to 10000",
			});
		}
	});

const ianaTimezone = z.string().refine((value) => {
	try {
		new Intl.DateTimeFormat("en", { timeZone: value });
		return true;
	} catch {
		return false;
	}
}, "must be an IANA timezone such as America/Toronto");

const topic = z.strictObject({
	answer: nonEmpty,
	approved_by: nonEmpty.optional(),
	approved_on: isoDate.optional(),
});

const e164 = z
	.string()
	.regex(/^\+[1-9]\d{6,14}$/, "must be an E.164 number such as +15555550123");

/** An origin and nothing more: https, or plain http on this machine only. */
const siteAddress = z
	.string()
	.regex(
		/^(?:https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?|http:\/\/127\.0\.0\.1:\d{1,5})$/,
		"must be an https address with no path, such as https://www.example.com",
	);

const DEFAULT_EMERGENCY_SCRIPT =
	"If anyone is in danger, or there is a risk of fire, gas, collapse or injury, " +
	"please hang up and call your local emergency number right now. " +
	"I cannot assess safety over the phone. " +
	"I am flagging this call as urgent for the team.";

export const businessConfigSchema = z
	.strictObject({
		business: z
			.strictObject({
				name: nonEmpty.optional(),
				spoken_name: nonEmpty.optional(),
			})
			.prefault({}),
		locale: z
			.strictObject({
				default_country: z
					.string()
					.regex(/^[A-Z]{2}$/, "must be an ISO 3166-1 alpha-2 code such as CA")
					.optional(),
				timezone: ianaTimezone.optional(),
				currency: currencyCode.optional(),
				languages: z.array(nonEmpty).min(1).default(["en"]),
			})
			.prefault({}),
		disclosure: z
			.strictObject({
				ai_disclosure_text: nonEmpty.default(
					"You're speaking with an automated AI assistant.",
				),
				wording_version: nonEmpty.default("v1"),
				recording_enabled: z.boolean().default(false),
				recording_notice_text: nonEmpty.optional(),
			})
			.prefault({}),
		topics: z
			.record(
				z.string().regex(/^[a-z][a-z0-9_]*$/, "topic ids are lower_snake_case"),
				topic,
			)
			.prefault({}),
		hours: z
			.strictObject({
				weekly: z.array(timeWindow).default([]),
				closed_dates: z.array(isoDate).default([]),
			})
			.optional(),
		scheduling: z
			.strictObject({
				enabled: z.boolean().default(false),
				resource_id: nonEmpty.default("primary"),
				weekly: z.array(timeWindow).default([]),
				slot_minutes: positiveInt.optional(),
				buffer_minutes: nonNegativeInt.default(0),
				min_lead_minutes: nonNegativeInt.default(0),
				max_days_ahead: positiveInt.optional(),
				closed_dates: z.array(isoDate).default([]),
				self_service_changes: z
					.enum(["visit_number", "owner_task_only"])
					.default("visit_number"),
				/** Appointment types; none means one plain appointment of slot_minutes, booked. */
				types: z
					.partialRecord(
						z.enum(APPOINTMENT_TYPES),
						z.strictObject({
							minutes: positiveInt.max(1440),
							mode: z.enum(APPOINTMENT_MODES),
						}),
					)
					.default({}),
			})
			.prefault({}),
		handoff: z
			.strictObject({
				transfer_target_e164: e164.optional(),
				voicemail_enabled: z.boolean().default(false),
			})
			.prefault({}),
		emergency: z
			.strictObject({
				script_text: nonEmpty.default(DEFAULT_EMERGENCY_SCRIPT),
				notify_task: z.boolean().default(true),
			})
			.prefault({}),
		pricing: z
			.strictObject({
				tax: tax.prefault({}),
				fees: z.array(fee).default([]),
				/** K-02: spoken by code after every quote; spoken prices are not offers. */
				quote_confirmation_line: z
					.string()
					.min(1)
					.max(200)
					.default("Prices are confirmed in writing."),
				/**
				 * Lane quotes (D-166): the highest markup a line of an estimate may carry, in whole
				 * percent. Unset: the pricing domain's own ceiling (1000 percent).
				 */
				max_markup_percent: z.number().int().min(0).max(1000).optional(),
			})
			.prefault({}),
		limits: z
			.strictObject({
				max_call_minutes: positiveInt.default(15),
				max_turns: positiveInt.default(80),
				silence_reprompts: nonNegativeInt.default(2),
				low_confidence_threshold: z.number().min(0).max(1).default(0.6),
				pending_action_ttl_seconds: positiveInt.default(180),
				/** R-17 extended (T-10): model requests per call (retries included). */
				max_model_calls_per_call: positiveInt.default(120),
				/** R-17 extended (T-10): tool executions per call. */
				max_tool_calls_per_call: positiveInt.default(200),
				/** O-6 (T-10): calls from one stored caller ID in the 24 hours before a call. */
				max_calls_per_number_per_day: positiveInt.default(20),
				/** O-6 (T-10), D-030: calls with a caller ID in the 24 hours before a call (the shared cap). */
				max_calls_per_day: positiveInt.default(500),
				/**
				 * D-030 (SEC-2): calls with a withheld, missing or unparseable caller ID in the 24 hours
				 * before a call, a bucket of their own that never uses up the shared cap. Placeholder.
				 */
				max_withheld_calls_per_day: positiveInt.default(50),
				/**
				 * Chats on the website in the 24 hours before one, a bucket of their own: however many
				 * there are, a caller with a withheld number is still answered. Placeholder.
				 */
				max_web_chats_per_day: positiveInt.default(50),
				/** K-04: unclear replies to one read-back before the keypad is asked for. */
				unclear_replies_before_keypad: positiveInt.default(2),
				/** Task 13 (R2-W2-C1): code prompts not reported heard before the action is closed. */
				unheard_prompts_before_close: positiveInt.default(2),
			})
			.prefault({}),
		voice: z
			.strictObject({
				/**
				 * Approved lines said by code while a tool's answer is being prepared; none (the
				 * default) means none is said. Words only: no figure, no promise.
				 */
				acknowledgements: z
					.array(
						z
							.string()
							.max(60)
							.regex(
								/^[A-Za-z][A-Za-z' ,]*[.!]$/,
								"must be one short sentence of plain words ending in a period",
							),
					)
					.max(8)
					.default([]),
				/** Silence after the tools before one is said; 0 says it at once. */
				acknowledgement_delay_ms: nonNegativeInt.max(5000).default(0),
			})
			.prefault({}),
		retention: z
			.strictObject({
				transcript_days: positiveInt.default(90),
				audio_days: positiveInt.default(30),
				/** O-6: business records expire this long after their own last change. */
				// Placeholder until Q-19 is answered.
				record_days: positiveInt.default(730),
				/**
				 * FL-310 (D-184): a Google review kept here is deleted this long after its last change
				 * on Google (the review's or its reply's). Placeholder until Q-19 is answered.
				 */
				review_days: positiveInt.default(730),
			})
			.prefault({}),
		messaging: z
			.strictObject({
				enabled: z.boolean().default(false),
				/**
				 * The written-draft check (D-179). The business's own numbers, beside the website's and
				 * the hand-off's: a message may name these and the person's own, and no other.
				 */
				business_numbers_e164: z.array(e164).max(20).default([]),
				/** Host names a message may link to, beside the website's own (for example a review page's). */
				allowed_link_domains: z
					.array(
						z
							.string()
							.regex(
								/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/,
								"a host name such as reviews.example.com, with no https:// and no path",
							),
					)
					.max(40)
					.default([]),
				/** How long an approved message may sit unsent before the owner's Today says so. */
				stalled_after_minutes: positiveInt.max(1440).default(30),
			})
			.prefault({}),
		/** The resale desk (owner side). No channel, and no threshold, unless configured. */
		resale: z
			.strictObject({
				/** Where listings are written for, with that channel's own length rules. */
				listing_channels: z
					.record(
						z
							.string()
							.regex(
								/^[a-z][a-z0-9_]{0,39}$/,
								"channel ids are lower_snake_case",
							),
						z.strictObject({
							label: nonEmpty,
							title_max: positiveInt.min(10).max(500),
							body_max: positiveInt.min(40).max(20_000),
						}),
					)
					.default({}),
				/** Days on the shelf after which the desk calls stock aged; unset calls none aged. */
				aged_days: positiveInt.optional(),
				/** Offers judged per product, all buyers together, in the window; then the owner's. */
				offer_cap_per_product: positiveInt.default(12),
				offer_cap_days: positiveInt.default(7),
			})
			.prefault({}),
		/** The public website (src/http/site). A fact left out is not shown. */
		website: z
			.strictObject({
				address: siteAddress.optional(),
				tagline: nonEmpty.max(160).optional(),
				services: z
					.array(
						z.strictObject({
							name: nonEmpty.max(80),
							summary: nonEmpty.max(400).optional(),
						}),
					)
					.max(24)
					.default([]),
				/** Town or neighbourhood names; also the only areas the calendar feed may name. */
				areas: z.array(nonEmpty.max(60)).max(60).default([]),
				contact: z
					.strictObject({
						phone_e164: e164.optional(),
						email: z.email().optional(),
						address: nonEmpty.max(200).optional(),
					})
					.prefault({}),
				booking_link_days: positiveInt.max(60).default(7),
				/** Lane quotes (D-166): how long an estimate's link works after its version was made. */
				estimate_link_days: positiveInt.max(90).default(30),
				/**
				 * Spam limits: how often one visitor's address, and everybody together, may do a thing
				 * before the site says to wait. A wrong visit number is limited again by its service.
				 */
				limits: z
					.strictObject({
						forms_per_hour: positiveInt.max(1000).default(6),
						forms_per_hour_everybody: positiveInt.max(10_000).default(120),
						form_pages_per_hour: positiveInt.max(5000).default(40),
						form_pages_per_hour_everybody: positiveInt
							.max(50_000)
							.default(2000),
						visit_lookups_per_day: positiveInt.max(1000).default(6),
						visit_lookups_per_day_everybody: positiveInt
							.max(10_000)
							.default(60),
					})
					.prefault({}),
				calendar_details: z
					.enum(["first_name_and_area", "full"])
					.default("first_name_and_area"),
			})
			.prefault({}),
		/**
		 * Lane leadintake (D-187): where the business works, as postal-code prefixes and town names
		 * in zones. Absent (the default) means the area is unknown and the receptionist says someone
		 * will follow up. No value here is a default: every one is the owner's.
		 */
		service_area: z
			.strictObject({
				zones: z
					.array(
						z.strictObject({
							id: z
								.string()
								.regex(
									/^[a-z][a-z0-9_]{0,39}$/,
									"zone ids are lower_snake_case",
								),
							label: nonEmpty.max(60).optional(),
							/** The first letters and digits of a postal code or ZIP ("L4N", "L9", "627"). */
							postal_prefixes: z
								.array(
									z
										.string()
										.regex(
											/^[A-Za-z0-9][A-Za-z0-9 -]{0,9}$/,
											"must be the start of a postal code, such as L4N",
										),
								)
								.max(200)
								.default([]),
							towns: z.array(nonEmpty.max(60)).max(200).default([]),
							/** Stated to a caller only through src/domain/pricing (tripFeeFor). */
							trip_fee: z
								.strictObject({
									amount_cents: nonNegativeInt.max(
										MAX_AMOUNT_MINOR_UNITS,
										`must be at most ${MAX_AMOUNT_MINOR_UNITS} (the money limit)`,
									),
									currency: currencyCode,
								})
								.optional(),
						}),
					)
					.max(50)
					.default([]),
				/**
				 * True only when the owner says the zones are the whole area: then a postal code or
				 * town that matches none is outside. False: such a place is unknown.
				 */
				outside_when_unlisted: z.boolean().default(false),
				/** Kept for later: nothing measures a distance yet, so it decides nothing. */
				radius: z
					.strictObject({ km: positiveInt.max(1000), from: nonEmpty.max(200) })
					.optional(),
			})
			.prefault({}),
		/**
		 * Lane leadintake (D-187): senders of lead-notification emails besides each marketplace's
		 * own domains: a domain or one whole address. A website form has no sender unless named here.
		 */
		lead_intake: z
			.strictObject({
				senders: z
					.partialRecord(
						z.enum(LEAD_EMAIL_SOURCES as [string, ...string[]]),
						z
							.array(
								z
									.string()
									.trim()
									.toLowerCase()
									.regex(
										/^(?:[^@\s]+@)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+$/,
										"must be a domain such as example.com or one address",
									),
							)
							.max(20),
					)
					.default({}),
			})
			.prefault({}),
		/**
		 * Lane leadintake (D-188): screening calls as spam when they end. An emergency is never
		 * spam. The two figures are placeholders until real calls show what fits.
		 */
		spam: z
			.strictObject({
				screening: z.boolean().default(true),
				/** Phrases besides the built-in ones (src/domain/spam/phrases.ts). */
				phrases: z.array(nonEmpty.max(80)).max(100).default([]),
				/** Earlier calls from the same number that left nothing, before one more is spam. */
				repeat_calls: positiveInt.max(1000).default(3),
				repeat_window_hours: positiveInt.max(168).default(24),
			})
			.prefault({}),
	})
	.superRefine((config, ctx) => {
		config.service_area.zones.forEach((zone, index) => {
			const currency = config.locale.currency;
			if (
				zone.trip_fee !== undefined &&
				currency !== undefined &&
				zone.trip_fee.currency !== currency
			)
				ctx.addIssue({
					code: "custom",
					path: ["service_area", "zones", index, "trip_fee", "currency"],
					message: `is ${zone.trip_fee.currency}, but locale.currency is ${currency}; a fee is never mixed with another currency`,
				});
			if (
				config.service_area.zones.findIndex((z) => z.id === zone.id) !== index
			)
				ctx.addIssue({
					code: "custom",
					path: ["service_area", "zones", index, "id"],
					message: "is used by an earlier zone",
				});
		});
		// D-026: every fee is in one currency: locale.currency when it is set, otherwise the
		// first fee's. Each fee that differs is refused at its own path, naming both codes.
		const businessCurrency = config.locale.currency;
		const reference = businessCurrency ?? config.pricing.fees[0]?.currency;
		const referenceName =
			businessCurrency !== undefined
				? "locale.currency"
				: "pricing.fees.0.currency";
		config.pricing.fees.forEach((item, index) => {
			if (reference !== undefined && item.currency !== reference) {
				ctx.addIssue({
					code: "custom",
					path: ["pricing", "fees", index, "currency"],
					message: `is ${item.currency}, but ${referenceName} is ${reference}; a fee is never mixed with another currency`,
				});
			}
		});
		if (!config.scheduling.enabled) return;
		if (config.locale.timezone === undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["locale", "timezone"],
				message: "is required when scheduling.enabled is true",
			});
		}
		if (config.scheduling.weekly.length === 0) {
			ctx.addIssue({
				code: "custom",
				path: ["scheduling", "weekly"],
				message:
					"needs at least one weekly window when scheduling.enabled is true",
			});
		}
	});

export type BusinessConfig = z.output<typeof businessConfigSchema>;

export const DEFAULT_BUSINESS_CONFIG_PATH = fileURLToPath(
	new URL("../../config/business/business.yaml", import.meta.url),
);

function describePath(path: ReadonlyArray<PropertyKey>): string {
	return path.length === 0 ? "(root)" : path.map(String).join(".");
}

/** Validate an already-parsed document. Throws ConfigError naming each failing path. */
export function parseBusinessConfig(raw: unknown): BusinessConfig {
	const result = businessConfigSchema.safeParse(raw);
	if (result.success) return result.data;
	const lines = result.error.issues.map((issue) => {
		// Unrecognized keys are reported at the parent; name the keys themselves.
		if (issue.code === "unrecognized_keys") {
			const parent = describePath(issue.path);
			return `${parent}: unknown key(s) ${issue.keys.join(", ")}`;
		}
		return `${describePath(issue.path)}: ${issue.message}`;
	});
	throw new ConfigError(`Invalid business config:\n- ${lines.join("\n- ")}`);
}

/** Read and validate a business YAML file. An empty document means "nothing configured". */
export function loadBusinessConfig(
	path: string = DEFAULT_BUSINESS_CONFIG_PATH,
): BusinessConfig {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (cause) {
		throw new ConfigError(`Cannot read business config file ${path}`, {
			cause,
		});
	}
	let document: unknown;
	try {
		document = parseYaml(text);
	} catch (cause) {
		// The parser's message can quote file content; keep it as the cause only.
		throw new ConfigError(`Business config file ${path} is not valid YAML`, {
			cause,
		});
	}
	return parseBusinessConfig(document ?? {});
}

export type BusinessInfo =
	| { readonly status: "known"; readonly answer: string }
	| { readonly status: "unknown" };

/** The only way the receptionist learns a business fact. Absent means unknown. */
export function getBusinessInfo(
	config: BusinessConfig,
	topicId: string,
): BusinessInfo {
	if (!Object.hasOwn(config.topics, topicId)) return { status: "unknown" };
	const entry = config.topics[topicId];
	return entry === undefined
		? { status: "unknown" }
		: { status: "known", answer: entry.answer };
}
