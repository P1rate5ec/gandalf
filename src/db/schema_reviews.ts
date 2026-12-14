import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

/*
 * Google reviews and the owner's weekly brief (migration 0028, lane reviews, D-167). Exported again
 * from schema.ts.
 *
 * - business_reviews: what was read from the owner's Google Business Profile while "Google reviews"
 *   with "Read reviews" is on. Card numbers are removed before storing. Deleted when that use is
 *   turned off or the connection is disconnected. `alert_closed_at` null with a rating of 1 or 2
 *   means the low rating still waits for the owner to look at it.
 * - business_review_replies: a reply that waits for the owner's yes, decided by the SHA-256 of its
 *   exact words; at most one waits per review. Gandalf never replies by itself.
 * - weekly_brief_settings: one row; off until the owner picks a day and a time (business time).
 *
 * The public role may not read any of them (src/db/runtime_role_check.ts); the office role reads
 * and writes them and deletes the reviews and replies (a use turned off forgets what was read).
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

export const REVIEW_REPLY_STATES = [
	"waiting",
	"posted",
	"declined",
	"failed",
	"withdrawn",
] as const;
export const REVIEW_REPLY_AUTHORS = ["code", "owner"] as const;
/** Google's own words for a posted reply's moderation. */
export const GOOGLE_REPLY_STATES = ["PENDING", "APPROVED", "REJECTED"] as const;

export const businessReviews = pgTable(
	"business_reviews",
	{
		id: uuid("id").primaryKey(),
		/** Google's name for it: `accounts/{a}/locations/{l}/reviews/{r}`. */
		externalName: text("external_name").notNull(),
		location: text("location").notNull(),
		reviewer: text("reviewer"),
		rating: integer("rating"),
		comment: text("comment"),
		writtenAt: ts("written_at").notNull(),
		changedAt: ts("changed_at").notNull(),
		/** The reply Google has now, whoever wrote it. */
		replyComment: text("reply_comment"),
		replyAt: ts("reply_at"),
		replyState: text("reply_state"),
		firstSeenAt: ts("first_seen_at").notNull(),
		seenAt: ts("seen_at").notNull(),
		/** A low rating stops waiting for the owner when he says he saw it or a reply is posted. */
		alertClosedAt: ts("alert_closed_at"),
	},
	(t) => [
		uniqueIndex("business_reviews_external_key").on(t.externalName),
		check(
			"business_reviews_rating_check",
			sql`${t.rating} is null or ${t.rating} between 1 and 5`,
		),
		check(
			"business_reviews_reply_state_check",
			sql`${t.replyState} is null or ${t.replyState} in (${oneOf(GOOGLE_REPLY_STATES)})`,
		),
		index("business_reviews_written_idx").on(t.writtenAt),
	],
);

export const businessReviewReplies = pgTable(
	"business_review_replies",
	{
		id: uuid("id").primaryKey(),
		reviewId: uuid("review_id")
			.notNull()
			.references(() => businessReviews.id, { onDelete: "cascade" }),
		state: text("state").notNull().default("waiting"),
		/** The exact words that go to Google on a yes. */
		comment: text("comment").notNull(),
		commentSha256: text("comment_sha256").notNull(),
		writtenBy: text("written_by").notNull(),
		/** The owner's writing style changed the words code wrote. */
		styled: boolean("styled").notNull().default(false),
		createdAt: ts("created_at").notNull(),
		expiresAt: ts("expires_at").notNull(),
		decidedAt: ts("decided_at"),
		postedAt: ts("posted_at"),
		/** Fixed words made by code, never Google's message. */
		resultNote: text("result_note"),
	},
	(t) => [
		uniqueIndex("business_review_replies_one_waiting")
			.on(t.reviewId)
			.where(sql`${t.state} = 'waiting'`),
		check(
			"business_review_replies_state_check",
			sql`${t.state} in (${oneOf(REVIEW_REPLY_STATES)})`,
		),
		check(
			"business_review_replies_author_check",
			sql`${t.writtenBy} in (${oneOf(REVIEW_REPLY_AUTHORS)})`,
		),
		check(
			"business_review_replies_sha_check",
			sql`${t.commentSha256} ~ '^[0-9a-f]{64}$'`,
		),
		check(
			"business_review_replies_length_check",
			sql`octet_length(${t.comment}) between 1 and 4096`,
		),
		check(
			"business_review_replies_posted_check",
			sql`(${t.state} = 'posted') = (${t.postedAt} is not null)`,
		),
		index("business_review_replies_state_idx").on(t.state, t.createdAt),
	],
);

export const weeklyBriefSettings = pgTable(
	"weekly_brief_settings",
	{
		id: integer("id").primaryKey(),
		enabled: boolean("enabled").notNull().default(false),
		/** 0 is Sunday. */
		weekday: integer("weekday").notNull(),
		/** HH:MM, business time. */
		at: text("at").notNull(),
		/** The business zone the day and time are in, stored with them. */
		timezone: text("timezone").notNull(),
		/** UTC. Set only while on. */
		nextRunAt: ts("next_run_at"),
		lastSentAt: ts("last_sent_at"),
		updatedAt: ts("updated_at").notNull(),
	},
	(t) => [
		check("weekly_brief_settings_one_check", sql`${t.id} = 1`),
		check(
			"weekly_brief_settings_weekday_check",
			sql`${t.weekday} between 0 and 6`,
		),
		check(
			"weekly_brief_settings_at_check",
			sql`${t.at} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
		),
		check(
			"weekly_brief_settings_next_check",
			sql`${t.enabled} = (${t.nextRunAt} is not null)`,
		),
	],
);
