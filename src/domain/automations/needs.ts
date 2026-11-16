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

/** Every outbound function reads these (engine rules 4, 7, 8 and 11). */
export const OUTBOUND_BASE: readonly Need[] = [
	inDb("contact", "phone number", "contacts.phone_e164"),
	inDb("contact", "erased mark", "contacts.deleted_at"),
	inDb("consent", "text-message consent kind", "consent_records.kind", "sms"),
	inDb("consent", "given or declined", "consent_records.status"),
	missing(
		"db",
		"consent",
		"the number or address consented",
		"consent_records.address",
		{
			note: "consent_records holds call_id, contact_id, kind, status, wording_version and created_at only",
		},
	),
	missing(
		"db",
		"opt-out",
		"a number that sent STOP, kept for good",
		"message_opt_outs.address",
		{
			note: "consent_records.status allows only given, declined and disclosed; there is no revocation",
		},
	),
	inDb(
		"outbound message",
		"idempotency key",
		"outbound_messages.idempotency_key",
	),
	inDb("outbound message", "status", "outbound_messages.status"),
	missing(
		"db",
		"outbound message",
		"which function sent it",
		"outbound_messages.automation_build",
	),
	missing(
		"db",
		"outbound message",
		"provider message id",
		"outbound_messages.provider_message_id",
	),
	missing(
		"db",
		"outbound message",
		"delivery receipt or bounce",
		"outbound_messages.delivered_at",
	),
	missing(
		"db",
		"inbound message",
		"a reply, STOP or HELP and its sender",
		"inbound_messages.from_address",
		{
			note: "no inbound text is stored anywhere today",
		},
	),
	missing(
		"db",
		"follow-up queue",
		"claim and lease of a scheduled send",
		"follow_up_queue.leased_until",
	),
	missing(
		"db",
		"contact",
		"recipient timezone for quiet hours",
		"contacts.timezone",
	),
	inConfig("business", "timezone", "locale.timezone"),
	inConfig("messaging", "sending enabled", "messaging.enabled"),
];

/** The job record (spec section 1): no table exists. */
export const JOB_RECORD: readonly Need[] = [
	missing("db", "job", "the job record", "jobs.id", {
		note: "no jobs table; a lead's 'won' status is the nearest existing fact",
	}),
	missing(
		"db",
		"job",
		"status (scheduled, in_progress, completed, cancelled)",
		"jobs.status",
	),
	missing(
		"db",
		"job",
		"when it was marked complete, and by whom",
		"jobs.completed_at",
	),
	missing("db", "job", "the contact on the job", "jobs.contact_id"),
	missing("db", "job", "the service performed", "jobs.service_id"),
];

export const COMPLAINT_OPEN: Need = missing(
	"db",
	"complaint",
	"an open complaint on the contact or job",
	"tasks.kind",
	{
		value: "complaint",
		note: "task_kind has no complaint label; nothing records a complaint",
	},
);

export const MARKETING_CONSENT: readonly Need[] = [
	missing("db", "consent", "marketing consent", "consent_records.kind", {
		value: "marketing",
		note: "consent_kind is ai_disclosure, recording, sms, email",
	}),
	missing(
		"db",
		"consent",
		"where and how consent was given",
		"consent_records.source",
	),
	missing(
		"db",
		"consent",
		"when consent was withdrawn",
		"consent_records.revoked_at",
	),
];

export const SERVICES_CATALOGUE: Need = missing(
	"config",
	"service",
	"the list of services offered (Q-02)",
	"services",
	{ note: "config/business has topics for spoken facts, not a service list" },
);
