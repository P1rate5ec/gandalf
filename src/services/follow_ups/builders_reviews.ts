import { and, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { jobs, stockReturns, stockSales } from "../../db/schema.js";
import type { FollowUpContext } from "./context.js";
import {
	type Builder,
	type Draft,
	draft,
	firstReason,
	MAX_SOURCES,
	MINUTE_MS,
	recipientsOf,
	staleMs,
} from "./drafts.js";

/*
 * 3, 9, 20 and 28, one shared trigger: one review request per completed job, to every
 * customer whose job completed and to every buyer of a recorded sale, with nothing offered for it. The link is an owner setting.
 */
export const reviewAfterCompletion: Builder = {
	needs: ["review_wait_minutes"],
	async drafts(ctx, source_id) {
		return [
			...(await jobDrafts(ctx, source_id)),
			...(await saleDrafts(ctx, source_id)),
		];
	},
};

async function jobDrafts(
	ctx: FollowUpContext,
	source_id: string | undefined,
): Promise<Draft[]> {
	const wait = (ctx.settings.review_wait_minutes ?? 0) * MINUTE_MS;
	const stale = staleMs(ctx);
	const rows = await ctx.deps.db
		.select()
		.from(jobs)
		.where(
			source_id === undefined
				? and(
						eq(jobs.status, "completed"),
						gte(jobs.completedAt, new Date(ctx.now_ms - wait - stale)),
					)
				: eq(jobs.id, source_id),
		)
		.orderBy(jobs.completedAt)
		.limit(MAX_SOURCES);
	const people = await recipientsOf(
		ctx,
		rows.map((row) => row.contactId),
	);
	return rows.flatMap((row) => {
		const recipient = people.get(row.contactId);
		if (recipient === undefined || row.completedAt === null) return [];
		const completed = row.completedAt.getTime();
		return [
			draft({
				trigger: "review_after_completion",
				source_id: row.id,
				entity: "job",
				subject_id: row.id,
				occurrence: "review",
				recipient,
				started_at: completed,
				due_at: completed + wait,
				latest_at: completed + wait + stale,
				facts: { review_link: ctx.settings.review_link },
				excluded: firstReason([
					row.status !== "completed",
					"job_not_completed",
				]),
			}),
		];
	});
}

/** A sale with no known buyer asks nobody; one with a return asks nothing. */
async function saleDrafts(
	ctx: FollowUpContext,
	source_id: string | undefined,
): Promise<Draft[]> {
	const wait = (ctx.settings.review_wait_minutes ?? 0) * MINUTE_MS;
	const stale = staleMs(ctx);
	const rows = await ctx.deps.db
		.select()
		.from(stockSales)
		.where(
			source_id === undefined
				? and(
						isNotNull(stockSales.contactId),
						gte(stockSales.soldAt, new Date(ctx.now_ms - wait - stale)),
						lte(stockSales.soldAt, ctx.now),
					)
				: eq(stockSales.id, source_id),
		)
		.orderBy(stockSales.soldAt)
		.limit(MAX_SOURCES);
	if (rows.length === 0) return [];
	const returned = new Set(
		(
			await ctx.deps.db
				.select({ sale: stockReturns.saleId })
				.from(stockReturns)
				.where(
					inArray(
						stockReturns.saleId,
						rows.map((row) => row.id),
					),
				)
		).map((row) => row.sale),
	);
	const people = await recipientsOf(
		ctx,
		rows.map((row) => row.contactId),
	);
	return rows.flatMap((row) => {
		const recipient =
			row.contactId === null ? undefined : people.get(row.contactId);
		if (recipient === undefined) return [];
		const sold = row.soldAt.getTime();
		return [
			draft({
				trigger: "review_after_completion",
				source_id: row.id,
				entity: "sale",
				subject_id: row.id,
				occurrence: "review",
				recipient,
				started_at: sold,
				due_at: sold + wait,
				latest_at: sold + wait + stale,
				facts: { review_link: ctx.settings.review_link },
				excluded: firstReason([returned.has(row.id), "sale_returned"]),
			}),
		];
	});
}
