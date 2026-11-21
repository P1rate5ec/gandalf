import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseDocument as parseYamlDocument } from "yaml";
import { z } from "zod";
import { MAX_AMOUNT_MINOR_UNITS } from "../domain/pricing/index.js";
import { ConfigError, schemaPath, unknownKey } from "./config_error.js";

export { ConfigError };

/**
 * What the receptionist may say about the business (Layer 3).
 * Every business fact is optional and absent by default; an absent fact is
 * "unknown" and the receptionist says someone will follow up (invariant 2).
 */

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
				/**
				 * K-01 (wave 3): tier 3 is an owner task only. The old value is still readable in a
				 * file and is replaced by the stricter one with a note (see loadedConfigSchema).
				 */
				self_service_changes: z
					.enum(["caller_id_match", "owner_task_only"])
					.default("owner_task_only"),
			})
			.prefault({}),
		handoff: z
			.strictObject({
				transfer_target_e164: z
					.string()
					.regex(
						/^\+[1-9]\d{6,14}$/,
						"must be an E.164 number such as +15555550123",
					)
					.optional(),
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
				/** K-04: unclear replies to one read-back before the keypad is asked for. */
				unclear_replies_before_keypad: positiveInt.default(2),
				/** Task 13 (R2-W2-C1): code prompts not reported heard before the action is closed. */
				unheard_prompts_before_close: positiveInt.default(2),
			})
			.prefault({}),
		retention: z
			.strictObject({
				transcript_days: positiveInt.default(90),
				audio_days: positiveInt.default(30),
				/** O-6: business records expire this long after their own last change. */
				// Placeholder until Q-19 is answered.
				record_days: positiveInt.default(730),
			})
			.prefault({}),
		messaging: z
			.strictObject({ enabled: z.boolean().default(false) })
			.prefault({}),
	})
	.superRefine((config, ctx) => {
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

/**
 * One value the loader replaced by a stricter one (design 5.2: an unset or unreadable setting
 * behaves as the stricter option). `path` is the setting's dotted path; `from` and `to` are the
 * setting's own keywords (an enum member, "true", "false"), never free text and never a business
 * fact: a note is written to the audit trail as it is.
 */
export interface CoercionNote {
	readonly path: string;
	readonly from: string;
	readonly to: string;
}

/** The only value a loaded configuration holds for `scheduling.self_service_changes` (K-01). */
const SELF_SERVICE_STRICT = "owner_task_only";

/**
 * What a loaded configuration is: the document's values, then `coerced`, the list of what the
 * loader replaced. The list is the loader's alone: `coerced` is not a key of the document
 * schema, so a file that writes it is refused as an unknown key, and so is a configuration that
 * was already parsed.
 *
 * Coerced (K-01, wave 3 task 3a): `scheduling.self_service_changes` is always `owner_task_only`
 * once loaded; any other member of its enum is replaced and noted with that member as `from`.
 */
const loadedConfigSchema = businessConfigSchema.transform((config) => {
	const notes: CoercionNote[] = [];
	const { self_service_changes, ...scheduling } = config.scheduling;
	if (self_service_changes !== SELF_SERVICE_STRICT)
		notes.push(
			Object.freeze({
				path: "scheduling.self_service_changes",
				from: self_service_changes,
				to: SELF_SERVICE_STRICT,
			}),
		);
	// Frozen, and a list of its own for every load: no caller can add a note to it.
	const coerced: readonly CoercionNote[] = Object.freeze(notes);
	return {
		...config,
		scheduling: { ...scheduling, self_service_changes: SELF_SERVICE_STRICT },
		coerced,
	};
});

export type BusinessConfig = z.output<typeof loadedConfigSchema>;

export const DEFAULT_BUSINESS_CONFIG_PATH = fileURLToPath(
	new URL("../../config/business/business.yaml", import.meta.url),
);

function describePath(path: ReadonlyArray<PropertyKey>): string {
	return path.length === 0 ? "(root)" : path.map(String).join(".");
}

/** Validate a YAML document already read into an object. Throws ConfigError naming each failing path. */
export function parseBusinessConfig(raw: unknown): BusinessConfig {
	return parseDocument(raw, undefined);
}

function parseDocument(raw: unknown, file: string | undefined): BusinessConfig {
	const result = loadedConfigSchema.safeParse(raw);
	if (result.success) return result.data;
	const paths: PropertyKey[][] = [];
	const lines = result.error.issues.map((issue) => {
		// Unrecognized keys are reported at the parent; name the keys themselves.
		// A path names only keys the schema has; an unknown key only when it is a plain word (T2A-11).
		const known = schemaPath(businessConfigSchema, issue.path);
		if (issue.code === "unrecognized_keys") {
			for (const key of issue.keys) paths.push([...known, unknownKey(key)]);
			const parent = describePath(issue.path);
			return `${parent}: unknown key(s) ${issue.keys.join(", ")}`;
		}
		paths.push(known);
		return `${describePath(issue.path)}: ${issue.message}`;
	});
	throw new ConfigError(`Invalid business config:\n- ${lines.join("\n- ")}`, {
		code: "invalid",
		paths,
		...(file === undefined ? {} : { file }),
	});
}

/**
 * The YAML text as a plain value, or a throw of the parser's first error or warning (whose
 * `linePos` gives the line). Review T3-8: a warning is a refusal, never a guessed value. An
 * unresolved `!tag` (its word would be dropped), an unknown `%` directive, and (with
 * `stringKeys`, whose non-string keys are errors) a collection used as a key (it would be
 * stringified) each stop the load. `logLevel: "error"` keeps the library's own warning output
 * off stderr (T2A-16): Node would print it with the file's text.
 */
function readYaml(text: string): unknown {
	const document = parseYamlDocument(text, {
		logLevel: "error",
		stringKeys: true,
	});
	const [problem] = [...document.errors, ...document.warnings];
	if (problem !== undefined) throw problem;
	return document.toJS();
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
			code: "unreadable",
			file: path,
			cause,
		});
	}
	let document: unknown;
	try {
		document = readYaml(text);
	} catch (cause) {
		// The parser's message can quote file content; keep it as the cause only.
		const at = cause as { linePos?: { line?: unknown }[] } | undefined;
		const line = at?.linePos?.[0]?.line;
		throw new ConfigError(`Business config file ${path} is not valid YAML`, {
			code: "not_yaml",
			file: path,
			...(typeof line === "number" ? { line } : {}),
			cause,
		});
	}
	return parseDocument(document ?? {}, path);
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
