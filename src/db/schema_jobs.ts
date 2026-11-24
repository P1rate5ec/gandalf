import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import {
	appointments,
	contacts,
	jobSites,
	leads,
	productRequests,
} from "./schema.js";

/*
 * The facts the follow-up engine reads that only the owner records (spec 2026-11-15,
 * sections 1 and 2; migration 0008): jobs and their events, quotes sent, complaints, offers,
 * and what he says about a visit, a hold or a contact's time zone. Re-exported by schema.ts.
 */

const id = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

export const jobs = pgTable(
	"jobs",
	{
		id: id(),
		contactId: uuid("contact_id")
			.notNull()
			.references(() => contacts.id),
		leadId: uuid("lead_id").references(() => leads.id),
		jobSiteId: uuid("job_site_id").references(() => jobSites.id),
		/** A key of the owner's service list (setting `services`); null until it exists. */
		serviceId: text("service_id"),
		status: text("status").notNull().default("scheduled"),
		startedAt: ts("started_at"),
		completedAt: ts("completed_at"),
		cancelledAt: ts("cancelled_at"),
		completedBy: text("completed_by"),
		/** The date the owner recorded for a further phase the customer mentioned. */
		nextPhaseFollowUpAt: ts("next_phase_follow_up_at"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		check(
			"jobs_status_check",
			sql`${t.status} in ('scheduled', 'in_progress', 'completed', 'cancelled')`,
		),
		check(
			"jobs_completed_check",
			sql`(${t.status} = 'completed') = (${t.completedAt} is not null and ${t.completedBy} is not null)`,
		),
		check(
			"jobs_completed_by_check",
			sql`${t.completedBy} is null or ${t.completedBy} = 'owner'`,
		),
		index("jobs_contact_idx").on(t.contactId),
		index("jobs_status_completed_idx").on(t.status, t.completedAt),
	],
);

/** Append-only (trigger). No free text: a customer is told the kind and nothing else. */
export const jobEvents = pgTable(
	"job_events",
	{
		id: id(),
		jobId: uuid("job_id")
			.notNull()
			.references(() => jobs.id),
		kind: text("kind").notNull(),
		at: ts("at").notNull(),
		recordedBy: text("recorded_by").notNull(),
	},
	(t) => [
		check(
			"job_events_kind_check",
			sql`${t.kind} in ('arrival', 'milestone', 'delay', 'note')`,
		),
		index("job_events_job_idx").on(t.jobId),
		index("job_events_at_idx").on(t.at),
	],
);

/** Append-only (trigger). When an estimate or a product quote left, as the owner recorded it. */
export const quoteSentEvents = pgTable(
	"quote_sent_events",
	{
		id: id(),
		leadId: uuid("lead_id").references(() => leads.id),
		productRequestId: uuid("product_request_id").references(
			() => productRequests.id,
		),
		sentAt: ts("sent_at").notNull(),
		channel: text("channel").notNull(),
		amountMinor: integer("amount_minor"),
		currency: text("currency"),
		recordedBy: text("recorded_by").notNull(),
		createdAt: createdAt(),
	},
	(t) => [
		check(
			"quote_sent_events_subject_check",
			sql`(${t.leadId} is null) <> (${t.productRequestId} is null)`,
		),
		check(
			"quote_sent_events_channel_check",
			sql`${t.channel} in ('sms', 'email', 'paper', 'in_person')`,
		),
		check(
			"quote_sent_events_amount_check",
			sql`(${t.amountMinor} is null and ${t.currency} is null) or (${t.amountMinor} >= 0 and ${t.currency} is not null)`,
		),
		index("quote_sent_events_lead_idx").on(t.leadId),
		index("quote_sent_events_request_idx").on(t.productRequestId),
	],
);

/** A complaint the owner has open on a contact: it stops every message about their work. */
export const complaints = pgTable(
	"complaints",
	{
		id: id(),
		contactId: uuid("contact_id")
			.notNull()
			.references(() => contacts.id),
		jobId: uuid("job_id").references(() => jobs.id),
		status: text("status").notNull().default("open"),
		openedAt: ts("opened_at").notNull(),
		closedAt: ts("closed_at"),
	},
	(t) => [
		check("complaints_status_check", sql`${t.status} in ('open', 'closed')`),
		check(
			"complaints_closed_check",
			sql`(${t.status} = 'closed') = (${t.closedAt} is not null)`,
		),
		index("complaints_contact_idx").on(t.contactId),
	],
);

/** An announcement the owner wrote: the fact a campaign run of function 25 states. */
export const announcements = pgTable("announcements", {
	id: id(),
	subject: text("subject").notNull(),
	createdBy: text("created_by").notNull(),
	createdAt: createdAt(),
});

/** Owner-approved offers (E-06): the only place a reward or a discount may come from. */
export const offerPolicies = pgTable(
	"offer_policies",
	{
		id: id(),
		kind: text("kind").notNull(),
		version: integer("version").notNull(),
		status: text("status").notNull().default("draft"),
		amountMinor: integer("amount_minor"),
		currency: text("currency"),
		approvedBy: text("approved_by"),
		approvedAt: ts("approved_at"),
		createdAt: createdAt(),
	},
	(t) => [
		unique("offer_policies_version_key").on(t.kind, t.version),
		uniqueIndex("offer_policies_one_active_idx")
			.on(t.kind)
			.where(sql`${t.status} = 'active'`),
		check(
			"offer_policies_kind_check",
			sql`${t.kind} in ('referral_reward', 'repeat_customer')`,
		),
		check(
			"offer_policies_status_check",
			sql`${t.status} in ('draft', 'active', 'retired')`,
		),
		check(
			"offer_policies_amount_check",
			sql`(${t.amountMinor} is null and ${t.currency} is null and ${t.kind} = 'referral_reward') or (${t.amountMinor} is not null and ${t.amountMinor} > 0 and ${t.currency} is not null)`,
		),
		check(
			"offer_policies_active_check",
			sql`${t.status} <> 'active' or (${t.approvedBy} is not null and ${t.approvedAt} is not null)`,
		),
	],
);

/** How a visit is classed for reminders; no row is an estimate visit (all the kernel books). */
export const appointmentTypes = pgTable(
	"appointment_types",
	{
		appointmentId: uuid("appointment_id")
			.primaryKey()
			.references(() => appointments.id),
		type: text("type").notNull(),
		recordedBy: text("recorded_by").notNull(),
		recordedAt: ts("recorded_at").notNull(),
	},
	(t) => [
		check(
			"appointment_types_type_check",
			sql`${t.type} in ('estimate_visit', 'pickup', 'delivery', 'owner_call')`,
		),
	],
);

/** The end of a hold, as the owner set it when approving it; no row is no end date. */
export const productHolds = pgTable("product_holds", {
	productRequestId: uuid("product_request_id")
		.primaryKey()
		.references(() => productRequests.id),
	expiresAt: ts("expires_at").notNull(),
	recordedBy: text("recorded_by").notNull(),
	recordedAt: ts("recorded_at").notNull(),
});

/** The recipient's own time zone for quiet hours (E-19); no row is unknown. */
export const contactTimezones = pgTable("contact_timezones", {
	contactId: uuid("contact_id")
		.primaryKey()
		.references(() => contacts.id),
	timezone: text("timezone").notNull(),
	recordedBy: text("recorded_by").notNull(),
	recordedAt: ts("recorded_at").notNull(),
});
