import { and, desc, eq, gt, gte, inArray, lte } from "drizzle-orm";
import { appointments, jobs, leads } from "../../db/schema.js";
import { localDayAfter } from "../../domain/automations/run/local_days.js";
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
	type Recipient,
	recipientsOf,
} from "./drafts.js";

/*
 * After a job: check-in, warranty, second phase and maintenance (22).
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

export interface Completed {
	readonly job: Job;
	readonly at: number;
	readonly recipient: Recipient;
	readonly open: boolean;
	readonly moved_on: string | null;
}

/** Completed jobs (or the one job), each with its customer. */
export async function completedJobs(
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
