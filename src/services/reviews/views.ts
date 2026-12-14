import { and, count, desc, eq, isNull, lte } from "drizzle-orm";
import { businessReviewReplies, businessReviews } from "../../db/schema.js";
import { LOW_RATING_MAX } from "../../domain/reviews/index.js";
import type { ServiceDeps } from "../deps.js";
import { type WaitingReply, waitingReplies } from "./replies.js";

/*
 * What the phone and the desktop page show of the owner's Google reviews (D-167): a summary (how
 * many, the average in tenths of a star, low ratings waiting for him, replies waiting for his yes)
 * and the reviews newest first, each with the reply waiting for it.
 */

export interface ReviewView {
	readonly id: string;
	readonly reviewer: string | null;
	readonly rating: number | null;
	readonly comment: string | null;
	readonly written_at: Date;
	readonly reply: {
		readonly comment: string;
		readonly at: Date | null;
		readonly state: "PENDING" | "APPROVED" | "REJECTED" | null;
	} | null;
	/** A low rating that still waits for the owner to look at it. */
	readonly needs_you: boolean;
	readonly waiting: WaitingReply | null;
}

export interface ReviewsSummary {
	readonly total: number;
	/** The average of rated reviews in tenths of a star (43 is 4.3); null with none. */
	readonly average_tenths: number | null;
	readonly low_waiting: number;
	readonly replies_waiting: number;
	readonly unanswered: number;
	readonly last_read_at: Date | null;
}

export const REVIEWS_SHOWN = 100;

const replyState = (v: string | null) =>
	v === "PENDING" || v === "APPROVED" || v === "REJECTED" ? v : null;

/** Low ratings that still wait for the owner (for alerts and the brief). */
export async function lowReviewsWaiting(
	deps: ServiceDeps,
): Promise<{ id: string; rating: number }[]> {
	const rows = await deps.db
		.select({ id: businessReviews.id, rating: businessReviews.rating })
		.from(businessReviews)
		.where(
			and(
				isNull(businessReviews.alertClosedAt),
				lte(businessReviews.rating, LOW_RATING_MAX),
			),
		)
		.orderBy(desc(businessReviews.writtenAt))
		.limit(200);
	return rows.flatMap((r) =>
		r.rating === null ? [] : [{ id: r.id, rating: r.rating }],
	);
}

export async function reviewsSummary(
	deps: ServiceDeps,
): Promise<ReviewsSummary> {
	const all = await deps.db
		.select({
			rating: businessReviews.rating,
			reply: businessReviews.replyComment,
			seen: businessReviews.seenAt,
		})
		.from(businessReviews);
	const rated = all.flatMap((r) => (r.rating === null ? [] : [r.rating]));
	const sum = rated.reduce((a, b) => a + b, 0);
	const [waiting] = await deps.db
		.select({ n: count() })
		.from(businessReviewReplies)
		.where(
			and(
				eq(businessReviewReplies.state, "waiting"),
				isNull(businessReviewReplies.decidedAt),
			),
		);
	let last: Date | null = null;
	for (const r of all) if (last === null || r.seen > last) last = r.seen;
	return {
		total: all.length,
		// Integer arithmetic: round half up to tenths.
		average_tenths:
			rated.length === 0
				? null
				: Math.floor((sum * 20 + rated.length) / (2 * rated.length)),
		low_waiting: (await lowReviewsWaiting(deps)).length,
		replies_waiting: Number(waiting?.n ?? 0),
		unanswered: all.filter((r) => r.reply === null).length,
		last_read_at: last,
	};
}

export async function reviewViews(deps: ServiceDeps): Promise<ReviewView[]> {
	const rows = await deps.db
		.select()
		.from(businessReviews)
		.orderBy(desc(businessReviews.writtenAt))
		.limit(REVIEWS_SHOWN);
	const waiting = new Map(
		(await waitingReplies(deps)).map((w) => [w.review_id, w]),
	);
	return rows.map((r) => ({
		id: r.id,
		reviewer: r.reviewer,
		rating: r.rating,
		comment: r.comment,
		written_at: r.writtenAt,
		reply:
			r.replyComment === null
				? null
				: {
						comment: r.replyComment,
						at: r.replyAt,
						state: replyState(r.replyState),
					},
		needs_you:
			r.alertClosedAt === null &&
			r.rating !== null &&
			r.rating <= LOW_RATING_MAX,
		waiting: waiting.get(r.id) ?? null,
	}));
}
