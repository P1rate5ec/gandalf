import type { Need } from "./schema.js";

/*
 * Fields the automation functions read, checked against src/db/schema.ts and the business
 * configuration by tests/unit/automations/registry.test.ts. "missing" names where the
 * field would live; nothing here creates it.
 */

export function inDb(
	entity: string,
	field: string,
	at: string,
	value?: string,
): Need {
	return value === undefined
		? { entity, field, state: "exists", source: "db", at }
		: { entity, field, state: "exists", source: "db", at, value };
}

export function inConfig(entity: string, field: string, at: string): Need {
	return { entity, field, state: "exists", source: "config", at };
}

export function missing(
	source: "db" | "config" | "event",
	entity: string,
	field: string,
	would_live_in: string,
	extra: { value?: string; note?: string } = {},
): Need {
	return { entity, field, state: "missing", source, would_live_in, ...extra };
}

/** The function's own switch: no `automations` section exists in config/business today. */
export function switchNeed(key: string): Need {
	return missing("config", "owner setting", "this function's switch", key, {
		note: "config/business has no automations section; an unset switch is off",
	});
}

/**
 * The function's own switch as the follow-up engine reads it: one row of follow_up_switches
 * whose switch_key is the registry's switch.key (read in services/follow_ups/context.ts);
 * no row is off.
 */
export function engineSwitch(key: string): Need {
	return inDb(
		"owner setting",
		`this function's switch (${key})`,
		"follow_up_switches.enabled",
	);
}

/** An owner setting the engine reads: one follow_up_settings row (run/settings.ts SETTING_SCHEMAS). */
export function setting(entity: string, field: string, key: string): Need {
	return inDb(entity, field, "follow_up_settings.key", key);
}

/** Every outbound function reads these (engine rules 4, 7, 8 and 11). */
export const OUTBOUND_BASE: readonly Need[] = [
	inDb("contact", "phone number", "contacts.phone_e164"),
	inDb("contact", "erased mark", "contacts.deleted_at"),
	inDb("consent", "text-message consent kind", "consent_records.kind", "sms"),
	inDb("consent", "given or declined", "consent_records.status"),
	inDb(
		"consent",
		"the number or address consented",
		"message_consents.address",
	),
	inDb(
		"opt-out",
		"a number that sent STOP, kept for good",
		"message_opt_outs.address",
	),
	inDb(
		"outbound message",
		"idempotency key",
		"outbound_messages.idempotency_key",
	),
	inDb("outbound message", "status", "outbound_messages.status"),
	inDb(
		"follow-up queue",
		"which function sent it",
		"follow_up_queue.function_number",
	),
	inDb(
		"delivery",
		"provider message id",
		"carrier_deliveries.provider_message_id",
	),
	inDb("delivery", "delivery receipt or bounce", "carrier_deliveries.state"),
	inDb(
		"inbound message",
		"a reply, STOP or HELP and its sender",
		"inbound_messages.from_address",
	),
	inDb(
		"follow-up queue",
		"claim and lease of a scheduled send",
		"follow_up_queue.leased_until",
	),
	inDb(
		"contact",
		"recipient timezone for quiet hours",
		"contact_timezones.timezone",
	),
	inConfig("business", "timezone", "locale.timezone"),
	inConfig("messaging", "sending enabled", "messaging.enabled"),
];

/** The job record (spec section 1; migration 0008). */
export const JOB_RECORD: readonly Need[] = [
	inDb("job", "the job record", "jobs.id"),
	inDb(
		"job",
		"status (scheduled, in_progress, completed, cancelled)",
		"jobs.status",
	),
	inDb("job", "when it was marked complete, and by whom", "jobs.completed_at"),
	inDb("job", "the contact on the job", "jobs.contact_id"),
	inDb("job", "the service performed", "jobs.service_id"),
];

export const COMPLAINT_OPEN: Need = inDb(
	"complaint",
	"an open complaint on the contact or job",
	"complaints.status",
);

export const MARKETING_CONSENT: readonly Need[] = [
	inDb("consent", "marketing consent", "message_consents.purpose"),
	inDb("consent", "where and how consent was given", "message_consents.source"),
	inDb("consent", "when consent was withdrawn", "message_consents.revoked_at"),
];

/**
 * The owner's service list as the follow-up engine reads it (a follow_up_settings row, with
 * each service's warranty, maintenance and season days). config/business still has topics
 * for spoken facts, not a service list.
 */
export const SERVICES_CATALOGUE: Need = setting(
	"service",
	"the list of services offered (Q-02), with warranty and maintenance days",
	"services",
);
