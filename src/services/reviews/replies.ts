import { createHash } from "node:crypto";
import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { businessReviewReplies, businessReviews } from "../../db/schema.js";
import { useIsOn } from "../../domain/connections/index.js";
import {
	checkReply,
	draftReply,
	type ReplyProblem,
} from "../../domain/reviews/index.js";
import { recordAudit } from "../audit.js";
import type { ConnectionsKit } from "../connections/kit.js";
import { connectionRow } from "../connections/records.js";
import { problemWords, withToken } from "../connections/tokens.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";

/*
 * Replies to Google reviews that wait for the owner's yes (D-167). Code writes one per review (in his
 * writing style when that is on); he may change the words, which makes a new reply with a new hash
 * and withdraws the old one. A yes is given to the SHA-256 of the exact words shown, and posts
 * exactly those words, only while "Google reviews" is on with "Post replies you approve". A no needs
 * no connection. Nothing here runs by itself: a reply is never posted without his yes.
 */

export const REPLY_DAYS_OPEN = 14;

export const sha256 = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

export type AddReply =
	| { readonly ok: true; readonly id: string; readonly styled: boolean }
	| {
			readonly ok: false;
			readonly code: "not_found" | "already_waiting" | ReplyProblem;
	  };

/** Words styled by the owner's style when it is on; the plain words when styling fails or breaks the gate. */
async function styled(
	deps: ServiceDeps,
	text: string,
): Promise<{ text: string; styled: boolean }> {
	if (deps.style_drafts === undefined) return { text, styled: false };
	try {
		const out = await deps.style_drafts(deps.db, {
			body: text,
			channel: "email",
			contact_id: null,
		});
		return out !== text && checkReply(out).ok
			? { text: out, styled: true }
			: { text, styled: false };
	} catch {
		return { text, styled: false };
	}
}

/**
 * A reply that waits for the owner's yes. Code's words take his style; his own words are kept as he
 * wrote them and replace the one waiting for this review.
 */
export async function addReply(
	deps: ServiceDeps,
	input: {
		review_id: string;
		text: string;
		written_by: "code" | "owner";
	},
): Promise<AddReply> {
	const checked = checkReply(input.text);
	if (!checked.ok) return { ok: false, code: checked.problem };
	const words =
		input.written_by === "code"
			? await styled(deps, checked.text)
			: { text: checked.text, styled: false };
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const [review] = await tx
			.select({ id: businessReviews.id })
			.from(businessReviews)
			.where(eq(businessReviews.id, input.review_id))
			.for("update");
		if (review === undefined) return { ok: false, code: "not_found" } as const;
		const [waiting] = await tx
			.select({ id: businessReviewReplies.id })
			.from(businessReviewReplies)
			.where(
				and(
					eq(businessReviewReplies.reviewId, input.review_id),
					eq(businessReviewReplies.state, "waiting"),
				),
			);
		if (waiting !== undefined) {
			if (input.written_by === "code")
				return { ok: false, code: "already_waiting" } as const;
			await tx
				.update(businessReviewReplies)
				.set({
					state: "withdrawn",
					decidedAt: now,
					resultNote: "You changed the words.",
				})
				.where(eq(businessReviewReplies.id, waiting.id));
		}
		const id = txDeps.ids.uuid();
		await tx.insert(businessReviewReplies).values({
			id,
			reviewId: input.review_id,
			state: "waiting",
			comment: words.text,
			commentSha256: sha256(words.text),
			writtenBy: input.written_by,
			styled: words.styled,
			createdAt: now,
			expiresAt: new Date(now.getTime() + REPLY_DAYS_OPEN * 86_400_000),
		});
		await recordAudit(tx, {
			actor_type: input.written_by === "owner" ? "owner" : "system",
			action: "review_reply_prepared",
			entity_type: "review_reply",
			entity_id: id,
			data: { written_by: input.written_by, styled: words.styled },
			at: now,
		});
		return { ok: true, id, styled: words.styled } as const;
	});
}

/** The owner asks for a reply written by code (again) for one review. */
export async function writeReplyFor(
	deps: ServiceDeps,
	review_id: string,
): Promise<AddReply> {
	if (!isUuid(review_id)) return { ok: false, code: "not_found" };
	const [review] = await deps.db
		.select({
			rating: businessReviews.rating,
			reviewer: businessReviews.reviewer,
		})
		.from(businessReviews)
		.where(eq(businessReviews.id, review_id));
	if (review === undefined) return { ok: false, code: "not_found" };
	return addReply(deps, {
		review_id,
		text: draftReply({
			rating: review.rating,
			reviewer: review.reviewer,
			business_name: deps.config.business.name ?? null,
		}),
		written_by: "code",
	});
}

/**
 * The owner's own words for a review's reply. `replacing` with the hash he was shown keeps a change
 * from overwriting a reply he did not see; without a waiting reply both are null.
 */
export async function changeReply(
	deps: ServiceDeps,
	input: {
		review_id: string;
		text: string;
		replacing: { id: string; shown_sha256: string } | null;
	},
): Promise<AddReply | { readonly ok: false; readonly code: "changed" }> {
	if (!isUuid(input.review_id)) return { ok: false, code: "not_found" };
	const [waiting] = await deps.db
		.select({
			id: businessReviewReplies.id,
			sha: businessReviewReplies.commentSha256,
		})
		.from(businessReviewReplies)
		.where(
			and(
				eq(businessReviewReplies.reviewId, input.review_id),
				eq(businessReviewReplies.state, "waiting"),
			),
		);
	if (
		(waiting === undefined) !== (input.replacing === null) ||
		(waiting !== undefined &&
			(waiting.id !== input.replacing?.id ||
				waiting.sha !== input.replacing.shown_sha256))
	)
		return { ok: false, code: "changed" };
	return addReply(deps, {
		review_id: input.review_id,
		text: input.text,
		written_by: "owner",
	});
}

export interface WaitingReply {
	readonly id: string;
	readonly review_id: string;
	readonly reviewer: string | null;
	readonly rating: number | null;
	readonly comment: string;
	readonly comment_sha256: string;
	readonly written_by: "code" | "owner";
	readonly styled: boolean;
	readonly created_at: Date;
	readonly expires_at: Date;
}

/** What waits now, oldest first: not expired, not being acted on. */
export async function waitingReplies(
	deps: ServiceDeps,
): Promise<WaitingReply[]> {
	const rows = await deps.db
		.select({
			id: businessReviewReplies.id,
			review_id: businessReviewReplies.reviewId,
			reviewer: businessReviews.reviewer,
			rating: businessReviews.rating,
			comment: businessReviewReplies.comment,
			comment_sha256: businessReviewReplies.commentSha256,
			written_by: businessReviewReplies.writtenBy,
			styled: businessReviewReplies.styled,
			created_at: businessReviewReplies.createdAt,
			expires_at: businessReviewReplies.expiresAt,
		})
		.from(businessReviewReplies)
		.innerJoin(
			businessReviews,
			eq(businessReviews.id, businessReviewReplies.reviewId),
		)
		.where(
			and(
				eq(businessReviewReplies.state, "waiting"),
				isNull(businessReviewReplies.decidedAt),
				gt(businessReviewReplies.expiresAt, deps.clock.now()),
			),
		)
		.orderBy(asc(businessReviewReplies.createdAt))
		.limit(200);
	return rows.map((r) => ({
		...r,
		written_by: r.written_by === "owner" ? "owner" : "code",
	}));
}

export type ReplyDecision =
	| { readonly outcome: "posted"; readonly note: string }
	| { readonly outcome: "declined" }
	| {
			readonly outcome:
				| "changed"
				| "expired"
				| "not_found"
				| "already_answered";
	  }
	| { readonly outcome: "refused"; readonly note: string }
	| { readonly outcome: "failed"; readonly note: string };

async function settle(
	deps: ServiceDeps,
	id: string,
	state: "posted" | "failed" | "declined" | "withdrawn",
	note: string,
) {
	const now = deps.clock.now();
	await deps.db
		.update(businessReviewReplies)
		.set({
			state,
			decidedAt: now,
			resultNote: note,
			...(state === "posted" ? { postedAt: now } : {}),
		})
		.where(eq(businessReviewReplies.id, id));
	await recordAudit(deps.db, {
		actor_type: state === "withdrawn" ? "system" : "owner",
		action: `review_reply_${state}`,
		entity_type: "review_reply",
		entity_id: id,
		at: now,
	});
}

/** Takes the reply for this answer, so two answers can never both act. */
async function claim(deps: ServiceDeps, id: string): Promise<boolean> {
	const taken = await deps.db
		.update(businessReviewReplies)
		.set({ decidedAt: deps.clock.now() })
		.where(
			and(
				eq(businessReviewReplies.id, id),
				eq(businessReviewReplies.state, "waiting"),
				isNull(businessReviewReplies.decidedAt),
			),
		)
		.returning({ id: businessReviewReplies.id });
	return taken.length === 1;
}

export const REPLY_REFUSED_OFF =
	'Google reviews with "Post replies you approve" must be connected and on for this.';

/** The owner's answer to one reply, given to the hash of the words he was shown. */
export async function decideReply(
	deps: ServiceDeps,
	kit: ConnectionsKit | undefined,
	input: { id: string; answer: "approve" | "decline"; shown_sha256: string },
): Promise<ReplyDecision> {
	if (!isUuid(input.id)) return { outcome: "not_found" };
	const [row] = await deps.db
		.select({
			reply: businessReviewReplies,
			review: {
				name: businessReviews.externalName,
				location: businessReviews.location,
			},
		})
		.from(businessReviewReplies)
		.innerJoin(
			businessReviews,
			eq(businessReviews.id, businessReviewReplies.reviewId),
		)
		.where(eq(businessReviewReplies.id, input.id));
	if (row === undefined) return { outcome: "not_found" };
	const r = row.reply;
	if (r.state !== "waiting" || r.decidedAt !== null)
		return { outcome: "already_answered" };
	// FL-333: expiry is judged first. A reply that expired while the owner looked is "expired", not
	// "changed"; withdrawing it posts nothing, so it needs no matching hash.
	if (r.expiresAt <= deps.clock.now()) {
		if (await claim(deps, r.id))
			await settle(deps, r.id, "withdrawn", "It waited too long.");
		return { outcome: "expired" };
	}
	if (
		r.commentSha256 !== input.shown_sha256 ||
		sha256(r.comment) !== r.commentSha256
	)
		return { outcome: "changed" };
	if (input.answer === "decline") {
		if (!(await claim(deps, r.id))) return { outcome: "already_answered" };
		await settle(deps, r.id, "declined", "You said no. Nothing was posted.");
		return { outcome: "declined" };
	}
	if (kit === undefined)
		return {
			outcome: "refused",
			note: "This program cannot reach Google; approve it on the computer.",
		};
	const connection = await connectionRow(deps.db, "google_business");
	if (!useIsOn(connection, "reply_reviews"))
		return { outcome: "refused", note: REPLY_REFUSED_OFF };
	if (connection?.settings.business_location !== row.review.location)
		return {
			outcome: "refused",
			note: "This review belongs to a business that is no longer picked.",
		};
	// The gate again: the words that go out pass it now, whatever passed it before.
	if (!checkReply(r.comment).ok) return { outcome: "changed" };
	if (!(await claim(deps, r.id))) return { outcome: "already_answered" };
	const posted = await withToken(deps, kit, "google_business", (token) =>
		kit.business_profile(token).putReply(row.review.name, r.comment),
	);
	if (!posted.ok) {
		const note = problemWords(posted.code);
		await settle(deps, r.id, "failed", note);
		return { outcome: "failed", note };
	}
	const now = deps.clock.now();
	await deps.db
		.update(businessReviews)
		.set({
			replyComment: r.comment,
			replyAt: posted.value.updated_at ?? now,
			replyState:
				posted.value.state === "APPROVED" || posted.value.state === "REJECTED"
					? posted.value.state
					: "PENDING",
			alertClosedAt: now,
		})
		.where(eq(businessReviews.externalName, row.review.name));
	const note =
		"Posted on Google. Google checks replies before showing them, which can take a little while.";
	await settle(deps, r.id, "posted", note);
	return { outcome: "posted", note };
}

/** The owner saw a low rating: it stops waiting for him. True when it was open. */
export async function closeReviewAlert(
	deps: ServiceDeps,
	review_id: string,
): Promise<"closed" | "already" | "not_found"> {
	if (!isUuid(review_id)) return "not_found";
	const now = deps.clock.now();
	const done = await deps.db
		.update(businessReviews)
		.set({ alertClosedAt: now })
		.where(
			and(
				eq(businessReviews.id, review_id),
				isNull(businessReviews.alertClosedAt),
			),
		)
		.returning({ id: businessReviews.id });
	if (done.length === 1) {
		await recordAudit(deps.db, {
			actor_type: "owner",
			action: "review_alert_seen",
			entity_type: "review",
			entity_id: review_id,
			at: now,
		});
		return "closed";
	}
	const [found] = await deps.db
		.select({ id: businessReviews.id })
		.from(businessReviews)
		.where(eq(businessReviews.id, review_id));
	return found === undefined ? "not_found" : "already";
}
