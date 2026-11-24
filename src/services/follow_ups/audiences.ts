import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
	announcements,
	calls,
	complaints,
	contacts,
	followUpQueue,
	inboundMessages,
	jobs,
	leads,
	messageConsents,
	productRequests,
	quoteSentEvents,
} from "../../db/schema.js";
import {
	addDays,
	dateKey,
	type LocalDate,
	localDate,
} from "../../domain/automations/run/local_days.js";
import type { CampaignTrigger } from "../../domain/automations/run/runnable.js";
import {
	LISTED_DEFAULTS,
	type SettingKey,
} from "../../domain/automations/run/settings.js";
import { contactsWithOpenWork, OPEN_LEADS } from "./builders_jobs.js";
import { markPassed } from "./builders_quotes.js";
import type { FollowUpContext } from "./context.js";
import { DAY_MS, derivedId, MAX_SOURCES } from "./drafts.js";

/*
 * Who a campaign run is for, as of the day it was prepared, from what is recorded now: a
 * person who called, replied or opened work since is no longer in it. The engine still
 * judges every message (opt-out, consent, caps, quiet hours) when it is claimed.
 */

export interface AudienceMember {
	readonly contact_id: string;
	/** The record it is about: a job, a lead, or the contact. */
	readonly source_id: string;
	readonly entity: string;
	readonly subject_id: string;
	readonly occurrence: string;
	readonly facts: Readonly<Record<string, string | undefined>>;
}

export interface AudienceQuery {
	readonly trigger: CampaignTrigger;
	readonly as_of: number;
	readonly announcement_id: string | null;
	/** Only this person (a claim reads one). */
	readonly contact_id?: string;
}

export const CAMPAIGN_NEEDS: Readonly<
	Record<CampaignTrigger, readonly SettingKey[]>
> = {
	announcement_run: [],
	pre_season: ["seasons", "services"],
	past_customer_inactive: [],
	cold_lead_30_60_90: [],
	lapsed_buyer: ["lapsed_buyer_days"],
	job_anniversary: [],
};

type Ids = readonly string[];
type Job = typeof jobs.$inferSelect;

/** Contacts with marketing consent standing now, no open complaint, and not erased. */
async function reachable(
	ctx: FollowUpContext,
	contact_id: string | undefined,
): Promise<string[]> {
	const rows = await ctx.deps.db
		.selectDistinct({ id: contacts.id })
		.from(contacts)
		.innerJoin(messageConsents, eq(messageConsents.contactId, contacts.id))
		.where(
			and(
				isNull(contacts.deletedAt),
				contact_id === undefined ? undefined : eq(contacts.id, contact_id),
				eq(messageConsents.purpose, "marketing"),
				eq(messageConsents.status, "given"),
				isNull(messageConsents.revokedAt),
				or(
					isNull(messageConsents.expiresAt),
					gt(messageConsents.expiresAt, ctx.now),
				),
				sql`not exists (select 1 from ${complaints} where ${complaints.contactId} = ${contacts.id} and ${complaints.status} = 'open')`,
			),
		)
		.limit(MAX_SOURCES + 1);
	return rows.map((row) => row.id);
}

/** Completed jobs, oldest first. */
async function completed(
	ctx: FollowUpContext,
	ids: Ids,
	as_of: number,
): Promise<Job[]> {
	if (ids.length === 0) return [];
	return ctx.deps.db
		.select()
		.from(jobs)
		.where(
			and(
				inArray(jobs.contactId, [...ids]),
				eq(jobs.status, "completed"),
				lte(jobs.completedAt, new Date(as_of)),
			),
		)
		.orderBy(jobs.completedAt);
}

const latestJobs = (rows: readonly Job[]): Map<string, Job> =>
	new Map(rows.map((row) => [row.contactId, row]));

function latestOf(
	rows: readonly { contact: string | null; at: Date }[],
): Map<string, number> {
	const out = new Map<string, number>();
	for (const { contact, at } of rows)
		if (contact !== null)
			out.set(contact, Math.max(out.get(contact) ?? 0, at.getTime()));
	return out;
}

async function fulfilled(
	ctx: FollowUpContext,
	ids: Ids,
): Promise<Map<string, number>> {
	if (ids.length === 0) return new Map();
	const rows = await ctx.deps.db
		.select({
			contact: productRequests.contactId,
			at: productRequests.updatedAt,
		})
		.from(productRequests)
		.where(
			and(
				inArray(productRequests.contactId, [...ids]),
				eq(productRequests.status, "fulfilled"),
			),
		);
	return latestOf(rows);
}

/** The latest call or reply of each contact. */
async function lastHeard(
	ctx: FollowUpContext,
	ids: Ids,
): Promise<Map<string, number>> {
	if (ids.length === 0) return new Map();
	const called = await ctx.deps.db
		.select({ contact: calls.contactId, at: calls.startedAt })
		.from(calls)
		.where(
			and(inArray(calls.contactId, [...ids]), eq(calls.direction, "inbound")),
		);
	const wrote = await ctx.deps.db
		.select({
			contact: inboundMessages.contactId,
			at: inboundMessages.receivedAt,
		})
		.from(inboundMessages)
		.where(inArray(inboundMessages.contactId, [...ids]));
	return latestOf([...called, ...wrote]);
}

/** 5 and 11 stand aside while 4, 8, 12, 24 or 27 is at work on the same person. */
async function followedUpElsewhere(
	ctx: FollowUpContext,
	ids: Ids,
): Promise<Set<string>> {
	if (ids.length === 0) return new Set();
	const { db } = ctx.deps;
	const queued = await db
		.select({ ref: followUpQueue.contactRef })
		.from(followUpQueue)
		.where(
			and(
				inArray(followUpQueue.contactRef, [...ids]),
				inArray(followUpQueue.state, ["queued", "leased", "pending_approval"]),
				inArray(followUpQueue.triggerId, [
					"new_lead_not_reached",
					"estimate_day_2_5_10",
					"product_quote_day_2_5_10",
					"hold_about_to_lapse",
					"hold_not_gone_ahead",
					"no_show_rebook",
				]),
			),
		);
	const out = new Set(queued.map((row) => row.ref));
	const quotes = await db
		.select({
			sent: quoteSentEvents.sentAt,
			lead: quoteSentEvents.leadId,
			of: leads.contactId,
			by: productRequests.contactId,
		})
		.from(quoteSentEvents)
		.leftJoin(leads, eq(leads.id, quoteSentEvents.leadId))
		.leftJoin(
			productRequests,
			eq(productRequests.id, quoteSentEvents.productRequestId),
		)
		.where(
			or(
				inArray(leads.contactId, [...ids]),
				inArray(productRequests.contactId, [...ids]),
			),
		);
	for (const row of quotes) {
		const days =
			row.lead === null
				? (ctx.settings.product_quote_days ??
					LISTED_DEFAULTS.product_quote_days)
				: (ctx.settings.estimate_days ?? LISTED_DEFAULTS.estimate_days);
		const contact = row.of ?? row.by;
		if (contact !== null && !markPassed(ctx, row.sent.getTime(), days))
			out.add(contact);
	}
	return out;
}

async function announcementAudience(
	ctx: FollowUpContext,
	q: AudienceQuery,
	ids: Ids,
): Promise<AudienceMember[]> {
	const { announcement_id } = q;
	if (announcement_id === null) return [];
	const [announcement] = await ctx.deps.db
		.select()
		.from(announcements)
		.where(eq(announcements.id, announcement_id));
	if (announcement === undefined) return [];
	const customers = new Set([
		...latestJobs(await completed(ctx, ids, q.as_of)).keys(),
		...(await fulfilled(ctx, ids)).keys(),
	]);
	return [...customers].map((contact_id) => ({
		contact_id,
		source_id: contact_id,
		entity: "campaign run",
		subject_id: derivedId("announcement", announcement_id, contact_id),
		occurrence: "announcement",
		facts: { announcement: announcement.subject },
	}));
}

async function seasonAudience(
	ctx: FollowUpContext,
	q: AudienceQuery,
	ids: Ids,
	today: LocalDate,
): Promise<AudienceMember[]> {
	const done = await completed(ctx, ids, q.as_of);
	const open = await contactsWithOpenWork(ctx, ids);
	const { seasons = {}, services = {} } = ctx.settings;
	const out: AudienceMember[] = [];
	for (const [key, season] of Object.entries(seasons)) {
		if (season.send_month !== today.m || season.send_day !== today.d) continue;
		const theirs = done.filter(
			(job) =>
				job.serviceId !== null &&
				(services[job.serviceId]?.seasons ?? []).includes(key),
		);
		for (const [contact_id, job] of latestJobs(theirs)) {
			if (open.has(contact_id)) continue;
			out.push({
				contact_id,
				source_id: contact_id,
				entity: "contact",
				subject_id: derivedId("season", contact_id, key, String(today.y)),
				occurrence: "season",
				facts: {
					season_name: season.name,
					service_name: services[job.serviceId ?? ""]?.name,
				},
			});
		}
	}
	return out;
}

async function inactiveAudience(
	ctx: FollowUpContext,
	q: AudienceQuery,
	ids: Ids,
): Promise<AudienceMember[]> {
	const days =
		ctx.settings.reactivation_days ?? LISTED_DEFAULTS.reactivation_days;
	const done = latestJobs(await completed(ctx, ids, ctx.now_ms));
	const customers = [...done.keys()];
	if (customers.length === 0) return [];
	const heard = await lastHeard(ctx, customers);
	const open = await contactsWithOpenWork(ctx, customers);
	const elsewhere = await followedUpElsewhere(ctx, customers);
	const leadRows = await ctx.deps.db
		.select({ id: leads.contactId })
		.from(leads)
		.where(
			and(
				inArray(leads.contactId, customers),
				inArray(leads.status, [...OPEN_LEADS]),
			),
		);
	const leadOpen = new Set(leadRows.map((row) => row.id));
	return customers.flatMap((contact_id) => {
		const last = Math.max(
			done.get(contact_id)?.completedAt?.getTime() ?? 0,
			heard.get(contact_id) ?? 0,
		);
		if (last > q.as_of - days * DAY_MS) return [];
		if (open.has(contact_id) || leadOpen.has(contact_id)) return [];
		if (elsewhere.has(contact_id)) return [];
		return [
			{
				contact_id,
				source_id: contact_id,
				entity: "contact",
				/* Once per quiet spell: the same last activity is written to once only. */
				subject_id: derivedId("inactive", contact_id, String(last)),
				occurrence: "reactivation",
				facts: {},
			},
		];
	});
}

async function coldLeadAudience(
	ctx: FollowUpContext,
	ids: Ids,
	today: LocalDate,
): Promise<AudienceMember[]> {
	if (ids.length === 0) return [];
	const marks = ctx.settings.cold_lead_days ?? LISTED_DEFAULTS.cold_lead_days;
	const rows = await ctx.deps.db
		.select()
		.from(leads)
		.where(
			and(
				inArray(leads.contactId, [...ids]),
				inArray(leads.status, [...OPEN_LEADS]),
			),
		);
	const heard = await lastHeard(ctx, ids);
	const elsewhere = await followedUpElsewhere(ctx, ids);
	return rows.flatMap((lead) => {
		const contact_id = lead.contactId;
		if (contact_id === null || elsewhere.has(contact_id)) return [];
		const last = Math.max(lead.updatedAt.getTime(), heard.get(contact_id) ?? 0);
		const from = localDate(last, ctx.timezone);
		const mark = marks.find(
			(days) =>
				from !== undefined && dateKey(addDays(from, days)) === dateKey(today),
		);
		if (mark === undefined) return [];
		return [
			{
				contact_id,
				source_id: lead.id,
				entity: "lead",
				subject_id: lead.id,
				occurrence: `quiet-${mark}`,
				facts: {},
			},
		];
	});
}

async function lapsedAudience(
	ctx: FollowUpContext,
	q: AudienceQuery,
	ids: Ids,
): Promise<AudienceMember[]> {
	const days = ctx.settings.lapsed_buyer_days;
	if (days === undefined) return [];
	const bought = await fulfilled(ctx, ids);
	const elsewhere = await followedUpElsewhere(ctx, [...bought.keys()]);
	return [...bought].flatMap(([contact_id, last]) =>
		last > q.as_of - days * DAY_MS || elsewhere.has(contact_id)
			? []
			: [
					{
						contact_id,
						source_id: contact_id,
						entity: "contact",
						subject_id: derivedId("lapsed", contact_id, String(last)),
						occurrence: "lapsed",
						facts: {},
					},
				],
	);
}

async function anniversaryAudience(
	ctx: FollowUpContext,
	q: AudienceQuery,
	ids: Ids,
	today: LocalDate,
): Promise<AudienceMember[]> {
	const done = await completed(ctx, ids, q.as_of);
	const open = await contactsWithOpenWork(ctx, ids);
	return done.flatMap((job) => {
		const on = localDate(job.completedAt?.getTime() ?? 0, ctx.timezone);
		if (on === undefined || on.m !== today.m || on.d !== today.d) return [];
		if (today.y <= on.y || open.has(job.contactId)) return [];
		return [
			{
				contact_id: job.contactId,
				source_id: job.id,
				entity: "job",
				subject_id: derivedId("anniversary", job.id, String(today.y)),
				occurrence: "anniversary",
				facts: {
					service_name:
						job.serviceId === null
							? undefined
							: ctx.settings.services?.[job.serviceId]?.name,
				},
			},
		];
	});
}

/** [] when the business time zone is not known: no day can be told from another. */
export async function audienceOf(
	ctx: FollowUpContext,
	q: AudienceQuery,
): Promise<AudienceMember[]> {
	const today = localDate(q.as_of, ctx.timezone);
	if (today === undefined) return [];
	const ids = await reachable(ctx, q.contact_id);
	switch (q.trigger) {
		case "announcement_run":
			return announcementAudience(ctx, q, ids);
		case "pre_season":
			return seasonAudience(ctx, q, ids, today);
		case "past_customer_inactive":
			return inactiveAudience(ctx, q, ids);
		case "cold_lead_30_60_90":
			return coldLeadAudience(ctx, ids, today);
		case "lapsed_buyer":
			return lapsedAudience(ctx, q, ids);
		case "job_anniversary":
			return anniversaryAudience(ctx, q, ids, today);
	}
}
