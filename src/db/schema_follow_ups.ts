import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { contacts } from "./schema.js";
import { announcements } from "./schema_jobs.js";

/*
 * The follow-up engine's own records (spec 2026-11-15, section 3; migration 0008):
 * switches, settings, the queue, consent and opt-out, templates, campaign runs, approvals
 * and the local outbox. Re-exported by schema.ts. No provider credential is stored here and
 * nothing here is a real delivery: follow_up_outbox rows are simulated, and a check says so.
 */

const id = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

/** One owner switch per function. No row, or an unreadable table, is off. */
export const followUpSwitches = pgTable(
	"follow_up_switches",
	{
		switchKey: text("switch_key").primaryKey(),
		enabled: boolean("enabled").notNull().default(false),
		changedBy: text("changed_by").notNull(),
		changedAt: ts("changed_at").notNull(),
	},
	(t) => [
		check(
			"follow_up_switches_key_check",
			sql`${t.switchKey} ~ '^automations[.][a-z0-9_]+[.]enabled$'`,
		),
	],
);

/** Owner settings the triggers read (waits, offsets, links, caps). No row is "not set". */
export const followUpSettings = pgTable("follow_up_settings", {
	key: text("key").primaryKey(),
	value: jsonb("value").notNull(),
	changedBy: text("changed_by").notNull(),
	changedAt: ts("changed_at").notNull(),
});

/** Spec E-20: claim, lease, attempts, dead letter. One row per idempotency key. */
export const followUpQueue = pgTable(
	"follow_up_queue",
	{
		id: id(),
		triggerId: text("trigger_id").notNull(),
		functionNumber: integer("function_number"),
		/** The switch that allowed the row; null only for the STOP confirmation. */
		switchKey: text("switch_key"),
		idempotencyKey: text("idempotency_key").notNull(),
		/** The contact id, `owner`, or a reference to a record that names no contact. */
		contactRef: text("contact_ref").notNull(),
		contactId: uuid("contact_id").references(() => contacts.id),
		/** The record the candidate is rebuilt from at claim time. */
		sourceId: text("source_id").notNull(),
		/** The engine's subject id (one trigger instance) and occurrence. */
		subjectId: text("subject_id").notNull(),
		occurrence: text("occurrence").notNull(),
		runId: uuid("run_id").references(() => campaignRuns.id),
		channel: text("channel").notNull(),
		address: text("address").notNull(),
		dueAt: ts("due_at").notNull(),
		state: text("state").notNull().default("queued"),
		leasedUntil: ts("leased_until"),
		leaseOwner: text("lease_owner"),
		attempts: integer("attempts").notNull().default(0),
		claims: integer("claims").notNull().default(0),
		closedReason: text("closed_reason"),
		lastErrorCode: text("last_error_code"),
		/** What a per-send approval must cover (awaiting approval), or what was delivered. */
		payloadHash: text("payload_hash"),
		payloadSha256: text("payload_sha256"),
		sentAt: ts("sent_at"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		unique("follow_up_queue_idempotency_key_key").on(t.idempotencyKey),
		check(
			"follow_up_queue_state_check",
			sql`${t.state} in ('queued', 'leased', 'pending_approval', 'sent', 'skipped', 'dead')`,
		),
		check(
			"follow_up_queue_channel_check",
			sql`${t.channel} in ('sms', 'email')`,
		),
		check(
			"follow_up_queue_lease_check",
			sql`(${t.state} = 'leased') = (${t.leasedUntil} is not null)`,
		),
		check(
			"follow_up_queue_counts_check",
			sql`${t.attempts} >= 0 and ${t.claims} >= 0`,
		),
		index("follow_up_queue_due_idx").on(t.state, t.dueAt),
		index("follow_up_queue_contact_idx").on(t.contactRef),
		index("follow_up_queue_trigger_idx").on(t.triggerId, t.subjectId),
	],
);

/** The local outbox: SIMULATED deliveries only (the check). Nothing here left the machine. */
export const followUpOutbox = pgTable(
	"follow_up_outbox",
	{
		id: id(),
		queueId: uuid("queue_id")
			.notNull()
			.references(() => followUpQueue.id),
		triggerId: text("trigger_id").notNull(),
		contactId: uuid("contact_id").references(() => contacts.id),
		channel: text("channel").notNull(),
		toAddress: text("to_address").notNull(),
		body: text("body").notNull(),
		payloadHash: text("payload_hash").notNull(),
		idempotencyKey: text("idempotency_key").notNull(),
		simulated: boolean("simulated").notNull().default(true),
		deliveredAt: ts("delivered_at").notNull(),
	},
	(t) => [
		unique("follow_up_outbox_idempotency_key_key").on(t.idempotencyKey),
		check("follow_up_outbox_simulated_check", sql`${t.simulated}`),
		check(
			"follow_up_outbox_channel_check",
			sql`${t.channel} in ('sms', 'email')`,
		),
	],
);

/** E-18: what a person agreed to receive, at one address, for one purpose. Owner console only. */
export const messageConsents = pgTable(
	"message_consents",
	{
		id: id(),
		contactId: uuid("contact_id")
			.notNull()
			.references(() => contacts.id),
		address: text("address").notNull(),
		channel: text("channel").notNull(),
		purpose: text("purpose").notNull(),
		status: text("status").notNull(),
		source: text("source").notNull(),
		wordingVersion: text("wording_version").notNull(),
		recordedBy: text("recorded_by").notNull(),
		recordedAt: ts("recorded_at").notNull(),
		expiresAt: ts("expires_at"),
		revokedAt: ts("revoked_at"),
	},
	(t) => [
		check(
			"message_consents_channel_check",
			sql`${t.channel} in ('sms', 'email')`,
		),
		check(
			"message_consents_purpose_check",
			sql`${t.purpose} in ('transactional', 'service', 'marketing')`,
		),
		check(
			"message_consents_status_check",
			sql`${t.status} in ('given', 'declined')`,
		),
		check(
			"message_consents_source_check",
			sql`${t.source} in ('call', 'web_form', 'paper', 'in_person', 'message')`,
		),
		index("message_consents_contact_idx").on(t.contactId),
	],
);

/**
 * Append-only (trigger). Opt-outs and what lifts them, by address; they outlive the contact
 * (E-04, E-18), so contact_id has no FK. E-23: an inbound path writes only stop_keyword.
 */
export const messageOptOuts = pgTable(
	"message_opt_outs",
	{
		id: id(),
		address: text("address").notNull(),
		contactId: uuid("contact_id"),
		kind: text("kind").notNull(),
		source: text("source").notNull(),
		clearsEventId: uuid("clears_event_id"),
		at: ts("at").notNull(),
	},
	(t) => [
		check(
			"message_opt_outs_kind_check",
			sql`${t.kind} in ('stop_keyword', 'owner_console_opt_out', 'opt_in', 'owner_cleared_opt_out')`,
		),
		check(
			"message_opt_outs_source_check",
			sql`(${t.kind} = 'stop_keyword' and ${t.source} = 'inbound') or (${t.kind} <> 'stop_keyword' and ${t.source} = 'owner_console')`,
		),
		check(
			"message_opt_outs_clears_check",
			sql`(${t.kind} = 'owner_cleared_opt_out') = (${t.clearsEventId} is not null)`,
		),
		index("message_opt_outs_address_idx").on(t.address),
	],
);

export const inboundMessages = pgTable(
	"inbound_messages",
	{
		id: id(),
		channel: text("channel").notNull(),
		provider: text("provider").notNull(),
		providerMessageId: text("provider_message_id").notNull(),
		fromAddress: text("from_address").notNull(),
		/** The normal form; null when the address has none (E-25). */
		fromNormal: text("from_normal"),
		contactId: uuid("contact_id").references(() => contacts.id),
		body: text("body").notNull(),
		classification: text("classification").notNull(),
		receivedAt: ts("received_at").notNull(),
		createdAt: createdAt(),
	},
	(t) => [
		unique("inbound_messages_provider_key").on(t.provider, t.providerMessageId),
		check(
			"inbound_messages_channel_check",
			sql`${t.channel} in ('sms', 'email')`,
		),
		check(
			"inbound_messages_classification_check",
			sql`${t.classification} in ('stop', 'stop_uncertain', 'help', 'other')`,
		),
		index("inbound_messages_from_idx").on(t.fromNormal),
		index("inbound_messages_contact_idx").on(t.contactId),
		index("inbound_messages_received_idx").on(t.receivedAt),
	],
);

/** Append-only (trigger). What the owner recorded about a follow-up; ids and kinds only. */
export const followUpOwnerEvents = pgTable(
	"follow_up_owner_events",
	{
		id: id(),
		kind: text("kind").notNull(),
		contactId: uuid("contact_id").references(() => contacts.id),
		sourceId: text("source_id"),
		at: ts("at").notNull(),
		recordedBy: text("recorded_by").notNull(),
	},
	(t) => [
		check(
			"follow_up_owner_events_kind_check",
			sql`${t.kind} in ('declined', 'owner_acknowledged', 'invalid_number_or_bounce')`,
		),
		index("follow_up_owner_events_contact_idx").on(t.contactId),
		index("follow_up_owner_events_source_idx").on(t.sourceId),
	],
);

export const messageTemplates = pgTable(
	"message_templates",
	{
		id: id(),
		triggerId: text("trigger_id").notNull(),
		channel: text("channel").notNull(),
		version: integer("version").notNull(),
		body: text("body").notNull(),
		status: text("status").notNull().default("draft"),
		approvedBy: text("approved_by"),
		approvedAt: ts("approved_at"),
		createdAt: createdAt(),
	},
	(t) => [
		unique("message_templates_version_key").on(
			t.triggerId,
			t.channel,
			t.version,
		),
		uniqueIndex("message_templates_one_approved_idx")
			.on(t.triggerId, t.channel)
			.where(sql`${t.status} = 'approved'`),
		check(
			"message_templates_channel_check",
			sql`${t.channel} in ('sms', 'email')`,
		),
		check(
			"message_templates_status_check",
			sql`${t.status} in ('draft', 'approved', 'retired')`,
		),
		check(
			"message_templates_approved_check",
			sql`${t.status} <> 'approved' or (${t.approvedBy} is not null and ${t.approvedAt} is not null)`,
		),
	],
);

/** One campaign run: its audience is fixed when prepared, and it runs only if approved (E-05). */
export const campaignRuns = pgTable(
	"campaign_runs",
	{
		id: id(),
		triggerId: text("trigger_id").notNull(),
		announcementId: uuid("announcement_id").references(() => announcements.id),
		status: text("status").notNull().default("prepared"),
		audienceCount: integer("audience_count").notNull(),
		/** The approved template id the preview showed, per channel. */
		templates: jsonb("templates").notNull(),
		approvedBy: text("approved_by"),
		approvedAt: ts("approved_at"),
		expiresAt: ts("expires_at"),
		createdAt: createdAt(),
	},
	(t) => [
		check(
			"campaign_runs_status_check",
			sql`${t.status} in ('prepared', 'approved', 'cancelled')`,
		),
		check(
			"campaign_runs_approved_check",
			sql`${t.status} <> 'approved' or (${t.approvedBy} is not null and ${t.approvedAt} is not null and ${t.expiresAt} is not null)`,
		),
	],
);

export const campaignRunMembers = pgTable(
	"campaign_run_members",
	{
		id: id(),
		runId: uuid("run_id")
			.notNull()
			.references(() => campaignRuns.id),
		contactId: uuid("contact_id")
			.notNull()
			.references(() => contacts.id),
		sourceId: text("source_id").notNull(),
		subjectId: text("subject_id").notNull(),
		occurrence: text("occurrence").notNull(),
	},
	(t) => [
		unique("campaign_run_members_key").on(t.runId, t.subjectId, t.occurrence),
	],
);

/** The owner's approval of one tier-4 send: exactly one payload, for 24 hours (E-06, E-27). */
export const sendApprovals = pgTable(
	"send_approvals",
	{
		id: id(),
		queueId: uuid("queue_id")
			.notNull()
			.references(() => followUpQueue.id),
		kind: text("kind").notNull().default("tier4_send"),
		state: text("state").notNull(),
		idempotencyKey: text("idempotency_key").notNull(),
		payloadHash: text("payload_hash").notNull(),
		payloadSha256: text("payload_sha256").notNull(),
		policyVersionId: text("policy_version_id").notNull(),
		approvedBy: text("approved_by").notNull(),
		createdAt: ts("created_at").notNull(),
		expiresAt: ts("expires_at").notNull(),
	},
	(t) => [
		check("send_approvals_kind_check", sql`${t.kind} = 'tier4_send'`),
		check(
			"send_approvals_state_check",
			sql`${t.state} in ('approved', 'declined')`,
		),
		index("send_approvals_queue_idx").on(t.queueId),
	],
);

/** Which task answers a dedupe key: one OPEN task stands per key (contract C8). */
export const followUpTaskKeys = pgTable("follow_up_task_keys", {
	dedupeKey: text("dedupe_key").primaryKey(),
	taskId: uuid("task_id").notNull(),
	reason: text("reason").notNull(),
	detail: text("detail"),
	updatedAt: updatedAt(),
});
