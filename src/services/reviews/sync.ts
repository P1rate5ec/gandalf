import {
	and,
	eq,
	inArray,
	isNotNull,
	isNull,
	lt,
	ne,
	notInArray,
	or,
} from "drizzle-orm";
import type { GoogleReview } from "../../adapters/google_business/port.js";
import { businessReviewReplies, businessReviews } from "../../db/schema.js";
import { useIsOn } from "../../domain/connections/index.js";
import { draftReply, isLowRating } from "../../domain/reviews/index.js";
import { redactCardNumbers } from "../../domain/safety/index.js";
import { recordAudit } from "../audit.js";
import type { ConnectionsKit } from "../connections/kit.js";
import type { ConnectionRow } from "../connections/records.js";
import { problemWords, withToken } from "../connections/tokens.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import { addReply } from "./replies.js";
import { purgeOldReviews, reviewCutoff, reviewIsExpired } from "./retention.js";

/*
 * One read of the owner's Google reviews (D-167), only while "Google reviews" with "Read reviews" is
 * on and a business is picked: up to MAX_PAGES pages, newest change first. Each review is kept
 * (card numbers removed); a low rating with no reply opens an alert for the owner; a review with no
 * reply gets one reply written by code (in his style when that is on) that waits for his yes. A
 * reply Google now shows that Gandalf did not post withdraws the one waiting (a yes would replace
 * it). Nothing is posted here, ever.
 */

export const MAX_PAGES = 4;
/** Replies written in one read, at most. */
export const DRAFTS_PER_READ = 20;
/** A review older than this gets no reply written by itself (the owner can still ask for one). */
export const DRAFT_DAYS = 90;
/** Decided replies are kept this long (as the connections' drafts, D-157). */
export const REPLY_KEEP_DAYS = 30;

export interface ReviewsRead {
	readonly outcome: "ok" | "failed";
	readonly note: string;
	readonly counts: Readonly<Record<string, number>>;
}

const cardless = (text: string | null): string | null => {
	if (text === null) return null;
	const found = redactCardNumbers(text);
	return found.redactions === 0 ? text : found.text;
};

async function keep(
	deps: ServiceDeps,
	r: GoogleReview,
	location: string,
): Promise<{ id: string; is_new: boolean; low: boolean }> {
	const now = deps.clock.now();
	const values = {
		location,
		reviewer: cardless(r.reviewer),
		rating: r.rating,
		comment: cardless(r.comment),
		writtenAt: r.created_at,
		changedAt: r.updated_at,
		replyComment: cardless(r.reply?.comment ?? null),
		replyAt: r.reply?.updated_at ?? null,
		replyState:
			r.reply?.state === "PENDING" ||
			r.reply?.state === "APPROVED" ||
			r.reply?.state === "REJECTED"
				? r.reply.state
				: null,
		seenAt: now,
	};
	return inTransaction(deps, async (tx, txDeps) => {
		const [before] = await tx
			.select({
				id: businessReviews.id,
				rating: businessReviews.rating,
				closed: businessReviews.alertClosedAt,
			})
			.from(businessReviews)
			.where(eq(businessReviews.externalName, r.name))
			.for("update");
		const low = isLowRating(r.rating);
		if (before === undefined) {
			const id = txDeps.ids.uuid();
			await tx.insert(businessReviews).values({
				id,
				externalName: r.name,
				...values,
				firstSeenAt: now,
				// Answered already, or not low: nothing waits for the owner.
				alertClosedAt: low && r.reply === null ? null : now,
			});
			return { id, is_new: true, low: low && r.reply === null };
		}
		// A rating changed to low opens the alert again; a reply on Google closes it.
		const reopened = low && before.rating !== r.rating && r.reply === null;
		await tx
			.update(businessReviews)
			.set({
				...values,
				...(reopened
					? { alertClosedAt: null }
					: r.reply !== null && before.closed === null
						? { alertClosedAt: now }
						: {}),
			})
			.where(eq(businessReviews.id, before.id));
		return { id: before.id, is_new: false, low: reopened };
	});
}

/** Reads the reviews; called by the connection's read (src/services/connections/sync.ts). */
export async function syncReviews(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	row: ConnectionRow,
): Promise<ReviewsRead> {
	if (!useIsOn(row, "read_reviews"))
		return {
			outcome: "ok",
			note: "Reading reviews is off; nothing was read.",
			counts: {},
		};
	const location = row.settings.business_location;
	if (location === undefined)
		return {
			outcome: "ok",
			note: "No business is picked, so nothing was read. Pick it on the computer: pnpm connect locations",
			counts: {},
		};
	const seen: string[] = [];
	const fresh: { id: string; review: GoogleReview }[] = [];
	let page: string | null = null;
	let whole = false;
	let lows = 0;
	let added = 0;
	// FL-310 (D-184): a review past retention.review_days is not kept (and one kept goes below).
	const tooOld = reviewCutoff(deps);
	for (let i = 0; i < MAX_PAGES; i++) {
		const read = await withToken(deps, kit, "google_business", (token) =>
			kit.business_profile(token).reviews(location, page),
		);
		if (!read.ok) {
			if (i === 0)
				return {
					outcome: "failed",
					note: problemWords(read.code),
					counts: {},
				};
			break;
		}
		for (const review of read.value.reviews) {
			seen.push(review.name);
			if (reviewIsExpired(review, tooOld)) continue;
			const kept = await keep(deps, review, location);
			if (kept.is_new) added++;
			if (kept.low) lows++;
			fresh.push({ id: kept.id, review });
		}
		page = read.value.next_page;
		if (page === null) {
			whole = true;
			break;
		}
	}
	const now = deps.clock.now();
	// Only after a whole read: a review no longer on Google (removed by its writer) goes here too.
	if (whole)
		await deps.db
			.delete(businessReviews)
			.where(
				seen.length === 0
					? eq(businessReviews.location, location)
					: and(
							eq(businessReviews.location, location),
							notInArray(businessReviews.externalName, seen),
						),
			);
	// A business picked before keeps nothing once another is picked.
	await deps.db
		.delete(businessReviews)
		.where(ne(businessReviews.location, location));
	const withdrawn = await withdrawAnswered(deps);
	let drafted = 0;
	const since = new Date(now.getTime() - DRAFT_DAYS * 86_400_000);
	for (const { id, review } of fresh) {
		if (drafted >= DRAFTS_PER_READ) break;
		if (review.reply !== null || review.created_at < since) continue;
		const [before] = await deps.db
			.select({ id: businessReviewReplies.id })
			.from(businessReviewReplies)
			.where(eq(businessReviewReplies.reviewId, id))
			.limit(1);
		// One written by code per review, whatever became of it; the owner can ask for another.
		if (before !== undefined) continue;
		const made = await addReply(deps, {
			review_id: id,
			text: draftReply({
				rating: review.rating,
				reviewer: review.reviewer,
				business_name: deps.config.business.name ?? null,
			}),
			written_by: "code",
		});
		if (made.ok) drafted++;
	}
	await purgeOldReplies(deps);
	await purgeOldReviews(deps);
	if (lows > 0)
		await recordAudit(deps.db, {
			actor_type: "system",
			action: "review_low_rating_flagged",
			entity_type: "connection",
			entity_id: "google_business",
			data: { count: lows },
			at: now,
		});
	const parts = [`${seen.length} review${seen.length === 1 ? "" : "s"} read`];
	if (added > 0) parts.push(`${added} new`);
	if (lows > 0)
		parts.push(`${lows} low rating${lows === 1 ? "" : "s"} for you to see`);
	if (drafted > 0)
		parts.push(
			`${drafted} repl${drafted === 1 ? "y waits" : "ies wait"} for your yes`,
		);
	if (withdrawn > 0)
		parts.push(
			`${withdrawn} waiting repl${withdrawn === 1 ? "y was" : "ies were"} withdrawn: Google already shows one`,
		);
	if (!whole) parts.push("the oldest were not read this time");
	return {
		outcome: "ok",
		note: `${parts.join("; ")}.`,
		counts: {
			reviews: seen.length,
			new: added,
			low: lows,
			drafted,
			withdrawn,
		},
	};
}

/** A waiting reply to a review Google now shows a reply on (not posted by Gandalf) is withdrawn. */
async function withdrawAnswered(deps: ServiceDeps): Promise<number> {
	const answered = await deps.db
		.select({ id: businessReviews.id })
		.from(businessReviews)
		.where(isNotNull(businessReviews.replyComment));
	if (answered.length === 0) return 0;
	const gone = await deps.db
		.update(businessReviewReplies)
		.set({
			state: "withdrawn",
			decidedAt: deps.clock.now(),
			resultNote:
				"Google already shows a reply to this review; a yes would have replaced it.",
		})
		.where(
			and(
				eq(businessReviewReplies.state, "waiting"),
				isNull(businessReviewReplies.decidedAt),
				inArray(
					businessReviewReplies.reviewId,
					answered.map((a) => a.id),
				),
				// A reply the owner wrote after seeing Google's stays: he chose to replace it.
				eq(businessReviewReplies.writtenBy, "code"),
			),
		)
		.returning({ id: businessReviewReplies.id });
	return gone.length;
}

/** Decided replies after 30 days, and waiting ones 30 days past their end. */
export async function purgeOldReplies(
	deps: Pick<ServiceDeps, "db" | "clock">,
): Promise<number> {
	const cutoff = new Date(
		deps.clock.now().getTime() - REPLY_KEEP_DAYS * 86_400_000,
	);
	const gone = await deps.db
		.delete(businessReviewReplies)
		.where(
			or(
				and(
					ne(businessReviewReplies.state, "waiting"),
					lt(businessReviewReplies.decidedAt, cutoff),
				),
				lt(businessReviewReplies.expiresAt, cutoff),
			),
		)
		.returning({ id: businessReviewReplies.id });
	return gone.length;
}
