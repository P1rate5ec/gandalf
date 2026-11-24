import { and, desc, eq, gt, gte, inArray, lte, or, sql } from "drizzle-orm";
import {
	appointments,
	followUpQueue,
	jobs,
	leads,
	offerPolicies,
} from "../../db/schema.js";
import { localDayAfter } from "../../domain/automations/run/local_days.js";
import {
	type OfferKind,
	offerKindOf,
} from "../../domain/automations/run/runnable.js";
import {
	checkFollowUpOffer,
	followUpOfferWords,
} from "../../domain/pricing/follow_up_offer.js";
import { dateWords, dayMarks } from "./builders_quotes.js";
import type { FollowUpContext } from "./context.js";
import {
	type Builder,
	DAY_MS,
	type Draft,
	derivedId,
	draft,
	firstReason,
	MAX_SOURCES,
	MINUTE_MS,
	type Recipient,
	recipientsOf,
	staleMs,
} from "./drafts.js";

/*
 * After a job: check-in, warranty, second phase and maintenance (22), the referral request
 * (15) and the repeat-customer offer (23). An amount comes only from the active policy.
 */

type Job = typeof jobs.$inferSelect;
type Where = ReturnType<typeof and>;

export const OPEN_LEADS = ["new", "contacted", "qualified", "quoted"] as const;
const OPEN_JOBS = ["scheduled", "in_progress"];

/** Contacts with an open job, or a visit that is still to come. */
export async function contactsWithOpenWork(
	ctx: FollowUpContext,
	ids: readonly string[],
): Promise<Set<string>> {
	if (ids.length === 0) return new Set();
	const work = await ctx.deps.db
		.select({ id: jobs.contactId })
		.from(jobs)
		.where(
			and(inArray(jobs.contactId, [...ids]), inArray(jobs.status, OPEN_JOBS)),
		);
	const visits = await ctx.deps.db
		.select({ id: appointments.contactId })
		.from(appointments)
		.where(
			and(
				inArray(appointments.contactId, [...ids]),
				eq(appointments.status, "booked"),
				gt(appointments.startsAt, ctx.now),
			),
		);
	return new Set([...work, ...visits].map((row) => row.id));
}

interface Completed {
	readonly job: Job;
	readonly at: number;
	readonly recipient: Recipient;
	readonly open: boolean;
	readonly moved_on: string | null;
}

/** Completed jobs (or the one job), each with its customer. */
async function completedJobs(
	ctx: FollowUpContext,
	source_id: string | undefined,
	where: Where,
): Promise<Completed[]> {
	const rows = await ctx.deps.db
		.select()
		.from(jobs)
		.where(
			source_id === undefined
				? and(eq(jobs.status, "completed"), where)
				: eq(jobs.id, source_id),
		)
		.orderBy(desc(jobs.completedAt))
		.limit(MAX_SOURCES);
	const ids = [...new Set(rows.map((row) => row.contactId))];
	const people = await recipientsOf(ctx, ids);
	const open = await contactsWithOpenWork(ctx, ids);
	return rows.flatMap((job) => {
		const recipient = people.get(job.contactId);
		if (recipient === undefined || job.completedAt === null) return [];
		return [
			{
				job,
				at: job.completedAt.getTime(),
				recipient,
				open: open.has(job.contactId),
				moved_on: job.status === "completed" ? null : "job_not_completed",
			},
		];
	});
}

const serviceOf = (ctx: FollowUpContext, job: Job) =>
	job.serviceId === null ? undefined : ctx.settings.services?.[job.serviceId];

/** Completed about this many days ago; the local-day window decides the day. */
const around = (ctx: FollowUpContext, days: number): Where =>
	and(
		gte(jobs.completedAt, new Date(ctx.now_ms - (days + 2) * DAY_MS)),
		lte(jobs.completedAt, new Date(ctx.now_ms - (days - 2) * DAY_MS)),
	);

export const checkIn: Builder = {
	needs: ["check_in_days"],
	async drafts(ctx, source_id) {
		const days = ctx.settings.check_in_days ?? 0;
		const rows = await completedJobs(ctx, source_id, around(ctx, days));
		return rows.flatMap(({ job, at, recipient, open, moved_on }) =>
			dayMarks(ctx, at, [days]).map((mark) =>
				draft({
					trigger: "check_in_after_completion",
					source_id: job.id,
					entity: "job",
					subject_id: job.id,
					occurrence: "check_in",
					recipient,
					started_at: at,
					due_at: mark.due_at,
					latest_at: mark.latest_at,
					facts: { service_name: serviceOf(ctx, job)?.name },
					excluded: moved_on ?? firstReason([open, "open_job_or_visit"]),
				}),
			),
		);
	},
};

export const warrantyCheck: Builder = {
	needs: ["services"],
	async drafts(ctx, source_id) {
		const out: Draft[] = [];
		for (const [key, service] of Object.entries(ctx.settings.services ?? {})) {
			const { warranty_days, warranty_notice_days } = service;
			if (warranty_days === undefined || warranty_notice_days === undefined)
				continue;
			const days = warranty_days - warranty_notice_days;
			if (days < 1) continue;
			const rows = await completedJobs(
				ctx,
				source_id,
				and(eq(jobs.serviceId, key), around(ctx, days)),
			);
			for (const { job, at, recipient, moved_on } of rows) {
				if (job.serviceId !== key) continue;
				const ends = localDayAfter(at, warranty_days, ctx.timezone);
				for (const mark of dayMarks(ctx, at, [days]))
					out.push(
						draft({
							trigger: "warranty_check",
							source_id: job.id,
							entity: "job",
							subject_id: job.id,
							occurrence: "warranty",
							recipient,
							started_at: at,
							due_at: mark.due_at,
							latest_at: mark.latest_at,
							facts: {
								service_name: service.name,
								warranty_ends:
									ends === undefined ? undefined : dateWords(ctx, ends.start),
							},
							excluded: moved_on,
						}),
					);
			}
		}
		return out;
	},
};

export const yearlyMaintenance: Builder = {
	needs: ["services"],
	async drafts(ctx, source_id) {
		const out: Draft[] = [];
		for (const [key, service] of Object.entries(ctx.settings.services ?? {})) {
			const every = service.maintenance_days;
			if (every === undefined) continue;
			const rows = await completedJobs(
				ctx,
				source_id,
				and(eq(jobs.serviceId, key)),
			);
			for (const { job, at, recipient, moved_on } of rows) {
				if (job.serviceId !== key) continue;
				const k = Math.round((ctx.now_ms - at) / (every * DAY_MS));
				/* The interval nearest to now; the day window decides whether it is today. */
				for (const n of [k - 1, k, k + 1].filter((one) => one >= 1))
					for (const mark of dayMarks(ctx, at, [n * every]))
						out.push(
							draft({
								trigger: "yearly_maintenance",
								source_id: job.id,
								entity: "job",
								subject_id: derivedId("maintenance", job.id, String(n)),
								occurrence: `interval-${n}`,
								recipient,
								/* A reply to last year's reminder does not stop this year's. */
								started_at: Math.max(at, mark.due_at - every * DAY_MS),
								due_at: mark.due_at,
								latest_at: mark.latest_at,
								facts: { service_name: service.name },
								excluded: moved_on,
							}),
						);
			}
		}
		return out.filter(
			(d) =>
				source_id !== undefined ||
				(d.due_at <= ctx.now_ms && (d.latest_at ?? 0) >= ctx.now_ms),
		);
	},
};

export const secondPhase: Builder = {
	needs: [],
	async drafts(ctx, source_id) {
		const { db } = ctx.deps;
		const rows = await completedJobs(
			ctx,
			source_id,
			and(
				gte(jobs.nextPhaseFollowUpAt, new Date(ctx.now_ms - 2 * DAY_MS)),
				lte(jobs.nextPhaseFollowUpAt, new Date(ctx.now_ms + DAY_MS)),
			),
		);
		const out: Draft[] = [];
		for (const { job, at, recipient, moved_on } of rows) {
			const date = job.nextPhaseFollowUpAt?.getTime();
			if (date === undefined) continue;
			const day = localDayAfter(date, 0, ctx.timezone);
			if (day === undefined) continue;
			const asked = await db
				.select({ id: leads.id })
				.from(leads)
				.where(
					and(
						eq(leads.contactId, job.contactId),
						inArray(leads.status, [...OPEN_LEADS]),
						gt(leads.createdAt, new Date(at)),
					),
				)
				.limit(1);
			const working = await db
				.select({ id: jobs.id })
				.from(jobs)
				.where(
					and(
						eq(jobs.contactId, job.contactId),
						inArray(jobs.status, OPEN_JOBS),
						gt(jobs.createdAt, new Date(at)),
					),
				)
				.limit(1);
			out.push(
				draft({
					trigger: "second_phase_mentioned",
					source_id: job.id,
					entity: "job",
					subject_id: derivedId("phase", job.id, String(date)),
					occurrence: "second_phase",
					recipient,
					started_at: at,
					due_at: date,
					latest_at: day.end - 1000,
					facts: { service_name: serviceOf(ctx, job)?.name },
					excluded:
						moved_on ??
						firstReason([
							asked.length + working.length > 0,
							"phase_already_open",
						]),
				}),
			);
		}
		return out;
	},
};

interface ActiveOffer {
	readonly kind: OfferKind;
	readonly version_id: string;
	readonly words: string | undefined;
	readonly approved_at: number;
}

/** The active policy of a kind; a stored amount the pricing rules refuse is no policy. */
async function activeOffer(
	ctx: FollowUpContext,
	trigger: "referral_after_job" | "repeat_customer_offer",
): Promise<ActiveOffer | undefined> {
	const kind = offerKindOf(trigger);
	if (kind === undefined) return undefined;
	const [row] = await ctx.deps.db
		.select()
		.from(offerPolicies)
		.where(
			and(eq(offerPolicies.kind, kind), eq(offerPolicies.status, "active")),
		);
	if (row === undefined || row.approvedAt === null) return undefined;
	const offer = checkFollowUpOffer({
		kind: row.kind,
		amount_minor: row.amountMinor,
		currency: row.currency,
	});
	if (!offer.ok) return undefined;
	return {
		kind,
		version_id: row.id,
		words: followUpOfferWords(offer.value),
		approved_at: row.approvedAt.getTime(),
	};
}

const offerOf = (offer: ActiveOffer | undefined): Draft["offer"] =>
	offer === undefined
		? null
		: { kind: offer.kind, version_id: offer.version_id };

export const referralAfterJob: Builder = {
	needs: ["referral_wait_minutes"],
	async drafts(ctx, source_id) {
		const wait = (ctx.settings.referral_wait_minutes ?? 0) * MINUTE_MS;
		const stale = staleMs(ctx);
		const rows = await completedJobs(
			ctx,
			source_id,
			and(gte(jobs.completedAt, new Date(ctx.now_ms - wait - stale))),
		);
		if (rows.length === 0) return [];
		const offer = await activeOffer(ctx, "referral_after_job");
		const reviews = await ctx.deps.db
			.select({ ref: followUpQueue.contactRef })
			.from(followUpQueue)
			.where(
				and(
					eq(followUpQueue.triggerId, "review_after_completion"),
					or(
						gt(followUpQueue.sentAt, new Date(ctx.now_ms - DAY_MS)),
						inArray(followUpQueue.state, ["queued", "leased"]),
					),
				),
			);
		const reviewed = new Set(reviews.map((row) => row.ref));
		return rows.map(({ job, at, recipient, moved_on }) =>
			draft({
				trigger: "referral_after_job",
				source_id: job.id,
				entity: "job",
				subject_id: job.id,
				occurrence: "referral",
				recipient,
				started_at: at,
				due_at: at + wait,
				latest_at: at + wait + stale,
				facts: { offer_amount: offer?.words },
				offer: offerOf(offer),
				excluded:
					moved_on ??
					firstReason([
						reviewed.has(recipient.ref),
						"review_request_within_a_day",
					]),
			}),
		);
	},
};

/** One offer per customer per latest job, and none within the owner's window. */
export const repeatCustomerOffer: Builder = {
	needs: ["repeat_customer_min_jobs", "repeat_offer_window_days"],
	async drafts(ctx, source_id) {
		const { db } = ctx.deps;
		const least = ctx.settings.repeat_customer_min_jobs ?? 2;
		const window = (ctx.settings.repeat_offer_window_days ?? 1) * DAY_MS;
		const regulars = await db
			.select({
				contact: jobs.contactId,
				last: sql<string>`max(${jobs.completedAt})`,
			})
			.from(jobs)
			.where(
				and(
					eq(jobs.status, "completed"),
					source_id === undefined ? undefined : eq(jobs.contactId, source_id),
				),
			)
			.groupBy(jobs.contactId)
			.having(sql`count(*) >= ${least}`)
			.limit(MAX_SOURCES);
		if (regulars.length === 0) return [];
		const offer = await activeOffer(ctx, "repeat_customer_offer");
		const people = await recipientsOf(
			ctx,
			regulars.map((row) => row.contact),
		);
		const earlier = await db
			.select({
				ref: followUpQueue.contactRef,
				subject: followUpQueue.subjectId,
			})
			.from(followUpQueue)
			.where(
				and(
					eq(followUpQueue.triggerId, "repeat_customer_offer"),
					inArray(followUpQueue.state, [
						"queued",
						"leased",
						"pending_approval",
						"sent",
					]),
					gt(followUpQueue.createdAt, new Date(ctx.now_ms - window)),
				),
			);
		return regulars.flatMap((row) => {
			const recipient = people.get(row.contact);
			if (recipient === undefined) return [];
			const last = new Date(row.last).getTime();
			const subject_id = derivedId("repeat", row.contact, String(last));
			const start = Math.max(last, offer?.approved_at ?? last);
			return [
				draft({
					trigger: "repeat_customer_offer",
					source_id: row.contact,
					entity: "contact",
					subject_id,
					occurrence: "repeat_offer",
					recipient,
					/* What they said before this offer existed was not an answer to it. */
					started_at: start,
					due_at: start,
					facts: { offer_amount: offer?.words },
					offer: offerOf(offer),
					excluded: firstReason([
						earlier.some(
							(e) => e.ref === recipient.ref && e.subject !== subject_id,
						),
						"offered_within_window",
					]),
				}),
			];
		});
	},
};
