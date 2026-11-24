import { and, eq, gte } from "drizzle-orm";
import { jobs } from "../../db/schema.js";
import {
	type Builder,
	draft,
	firstReason,
	MAX_SOURCES,
	MINUTE_MS,
	recipientsOf,
	staleMs,
} from "./drafts.js";

/*
 * 3, 9, 20 and 28, one shared trigger: one review request per completed job, to every
 * customer whose job completed, with nothing offered for it. The link is an owner setting.
 */
export const reviewAfterCompletion: Builder = {
	needs: ["review_wait_minutes"],
	async drafts(ctx, source_id) {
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
	},
};
