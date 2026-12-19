import { and, count, inArray, isNull, lt, or } from "drizzle-orm";
import { businessReviewReplies, businessReviews } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";

/*
 * Lane settler (D-184, FL-310): Google reviews kept here are purged by age. A review (the
 * reviewer's name, the review's words, the reply Google shows) is deleted once its last change on
 * Google, the review's or its reply's, is older than `retention.review_days`; the replies kept with
 * it here (waiting or decided) go with it. A read does not keep a review that old (sync.ts), so
 * the purge is not undone by the next read.
 *
 * Run after every read of the reviews and by `pnpm retention:purge`, so they go even when nothing
 * is reading (as the connections' own records, D-161). The review on Google is not touched.
 */

const MS_PER_DAY = 86_400_000;

type Deps = Pick<ServiceDeps, "db" | "clock" | "config">;

export interface ReviewPurge {
	readonly reviews: number;
	/** Replies kept with those reviews (deleted with them). */
	readonly replies: number;
	readonly cutoff: Date;
}

/** Reviews last changed before this are not kept. */
export function reviewCutoff(
	deps: Pick<ServiceDeps, "clock" | "config">,
): Date {
	return new Date(
		deps.clock.now().getTime() - deps.config.retention.review_days * MS_PER_DAY,
	);
}

/** True for a review Google last changed (it or its reply) before the cutoff. */
export function reviewIsExpired(
	r: { updated_at: Date; reply: { updated_at: Date | null } | null },
	cutoff: Date,
): boolean {
	const reply = r.reply?.updated_at ?? null;
	return r.updated_at < cutoff && (reply === null || reply < cutoff);
}

const expired = (cutoff: Date) =>
	and(
		lt(businessReviews.changedAt, cutoff),
		or(isNull(businessReviews.replyAt), lt(businessReviews.replyAt, cutoff)),
	);

/** What the purge would remove now; reads only. */
export async function previewOldReviews(deps: Deps): Promise<ReviewPurge> {
	const cutoff = reviewCutoff(deps);
	const old = deps.db
		.select({ id: businessReviews.id })
		.from(businessReviews)
		.where(expired(cutoff));
	const [reviews] = await deps.db
		.select({ n: count() })
		.from(businessReviews)
		.where(expired(cutoff));
	const [replies] = await deps.db
		.select({ n: count() })
		.from(businessReviewReplies)
		.where(inArray(businessReviewReplies.reviewId, old));
	return { reviews: reviews?.n ?? 0, replies: replies?.n ?? 0, cutoff };
}

/** Deletes the reviews past the period, and the replies kept with them. */
export async function purgeOldReviews(deps: Deps): Promise<ReviewPurge> {
	const cutoff = reviewCutoff(deps);
	return deps.db.transaction(async (tx) => {
		const old = tx
			.select({ id: businessReviews.id })
			.from(businessReviews)
			.where(expired(cutoff));
		const replies = await tx
			.delete(businessReviewReplies)
			.where(inArray(businessReviewReplies.reviewId, old))
			.returning({ id: businessReviewReplies.id });
		const reviews = await tx
			.delete(businessReviews)
			.where(expired(cutoff))
			.returning({ id: businessReviews.id });
		return { reviews: reviews.length, replies: replies.length, cutoff };
	});
}
