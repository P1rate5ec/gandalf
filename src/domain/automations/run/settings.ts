import { z } from "zod";
import { zoneFormat } from "../engine/quiet_hours.js";

/*
 * The owner settings the follow-up triggers read (table follow_up_settings: one row per
 * key). Every setting is optional. A row that is absent or does not parse is "not set":
 * the trigger that needs it sends nothing and names it (missing_fact, setting.<key>).
 * Only the owner's own list supplies defaults: days 2, 5 and 10 (8, 27), 30, 60 and 90
 * days (11) and six months (5), as docs/superpowers/plans/2026-11-14 lists them.
 */

const positive = z.int().positive().max(1_000_000);
const days = z.int().positive().max(3650);
const minutes = z.int().positive().max(525_600);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const httpsUrl = z
	.string()
	.max(200)
	.regex(/^https:\/\/[^\s"'<>]+$/, "must be an https address");
const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/);
const key = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/);
const dayList = z.array(days).min(1).max(5);

export const APPOINTMENT_TYPES = [
	"estimate_visit",
	"pickup",
	"delivery",
	"owner_call",
] as const;
export type AppointmentType = (typeof APPOINTMENT_TYPES)[number];
/** The one type that is a site visit (2); the others belong to 13. */
export const SITE_VISIT: AppointmentType = "estimate_visit";
export const JOB_EVENT_KINDS = [
	"arrival",
	"milestone",
	"delay",
	"note",
] as const;
export type JobEventKind = (typeof JOB_EVENT_KINDS)[number];

export const SETTING_SCHEMAS = {
	quiet_hours: z.strictObject({ start: clock, end: clock }),
	per_trigger_per_day: positive,
	caps: z.record(
		z.string(),
		z.strictObject({
			per_contact_per_day: positive.optional(),
			max_sends_per_trigger: positive.optional(),
			per_trigger_per_day: positive.optional(),
		}),
	),
	cross_function_per_contact_per_day: positive,
	owner_alert_addresses: z.array(e164).min(1).max(3),
	owner_alert_interval_minutes: minutes,
	missed_call_wait_minutes: minutes,
	/**
	 * D-165: whether a missed-call text-back waits for the owner's yes to each one (the default,
	 * also when unset or unreadable) or goes by itself within the switch, quiet hours and STOP.
	 */
	missed_call_text_back_sending: z.enum(["owner_approves_each", "automatic"]),
	booking_link: httpsUrl,
	reminder_offsets_minutes: z.partialRecord(
		z.enum(APPOINTMENT_TYPES),
		z.array(minutes).min(1).max(4),
	),
	no_show_wait_minutes: minutes,
	lead_wait_minutes: minutes,
	lead_second_wait_minutes: minutes,
	lead_follow_up_max_sends: z.int().positive().max(3),
	estimate_days: dayList,
	product_quote_days: dayList,
	hold_wait_minutes: minutes,
	hold_notice_minutes: minutes,
	review_wait_minutes: minutes,
	review_link: httpsUrl,
	referral_wait_minutes: minutes,
	check_in_days: days,
	services: z.record(
		key,
		z.strictObject({
			name: z.string().trim().min(1).max(80),
			warranty_days: days.optional(),
			warranty_notice_days: days.optional(),
			maintenance_days: days.optional(),
			seasons: z.array(key).max(6).optional(),
		}),
	),
	seasons: z.record(
		key,
		z.strictObject({
			name: z.string().trim().min(1).max(40),
			/** The local date each year on which the pre-season audience is due. */
			send_month: z.int().min(1).max(12),
			send_day: z.int().min(1).max(28),
		}),
	),
	reactivation_days: days,
	cold_lead_days: dayList,
	lapsed_buyer_days: days,
	repeat_customer_min_jobs: z.int().min(2).max(50),
	repeat_offer_window_days: days,
	sendable_job_events: z
		.array(z.enum(["arrival", "milestone", "delay"]))
		.min(1),
	/** Days from the due day: -3 is three days before, 0 the day itself, 7 a week after. */
	invoice_reminder_days: z.array(z.int().min(-60).max(365)).min(1).max(5),
	first_reply_window_minutes: minutes,
	cancellation_task_wait_minutes: minutes,
	/** Open-ended triggers (reviews, holds, new leads) are not sent later than this. */
	stale_after_days: days,
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type Settings = {
	readonly [K in SettingKey]?: z.infer<(typeof SETTING_SCHEMAS)[K]>;
};

export const SETTING_KEYS = Object.freeze(
	Object.keys(SETTING_SCHEMAS) as SettingKey[],
);

/** The owner's own listed cadences, used when he has set nothing else. */
export const LISTED_DEFAULTS = Object.freeze({
	estimate_days: Object.freeze([2, 5, 10]),
	product_quote_days: Object.freeze([2, 5, 10]),
	cold_lead_days: Object.freeze([30, 60, 90]),
	reactivation_days: 183,
	stale_after_days: 14,
});

export function isSettingKey(value: unknown): value is SettingKey {
	return typeof value === "string" && Object.hasOwn(SETTING_SCHEMAS, value);
}

/** The value when it is valid for the key (a services or seasons record included), else undefined. */
export function parseSetting(name: SettingKey, value: unknown): unknown {
	const parsed = SETTING_SCHEMAS[name].safeParse(value);
	return parsed.success ? parsed.data : undefined;
}

/** Every row that parses; a row that does not is left out (not set, never a guess). */
export function settingsFromRows(
	rows: readonly { key: string; value: unknown }[],
): Settings {
	const out: Record<string, unknown> = {};
	for (const row of rows) {
		if (!isSettingKey(row.key)) continue;
		const value = parseSetting(row.key, row.value);
		if (value !== undefined) out[row.key] = value;
	}
	return out as Settings;
}

export function isTimeZone(value: unknown): value is string {
	return zoneFormat(value) !== undefined;
}
