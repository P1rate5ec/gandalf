import { and, eq, inArray } from "drizzle-orm";
import { announcements, leads } from "../../db/schema.js";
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
import {
	completed,
	followedUpElsewhere,
	fulfilled,
	type Ids,
	lastHeard,
	latestJobs,
	reachable,
} from "./audience_facts.js";
import { contactsWithOpenWork, OPEN_LEADS } from "./builders_jobs.js";
import type { FollowUpContext } from "./context.js";
import { DAY_MS, derivedId } from "./drafts.js";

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
