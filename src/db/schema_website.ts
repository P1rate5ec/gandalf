import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import { calls, contacts, leads } from "./schema.js";

/*
 * The public website's own records (2026-11-24): what was sent through a form (the lead, the
 * contact and the visit are the ordinary rows), the photos of a lead (the files are outside the
 * database), and the owner's calendar links (hashes only). Re-exported by schema.ts.
 */

const id = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();

/** One row per form sent. Its call row makes it idempotent (startCall). */
export const webInquiries = pgTable(
	"web_inquiries",
	{
		id: id(),
		kind: text("kind").notNull(),
		callId: uuid("call_id")
			.notNull()
			.references(() => calls.id),
		leadId: uuid("lead_id").references(() => leads.id),
		contactId: uuid("contact_id").references(() => contacts.id),
		receivedAt: ts("received_at").notNull(),
		createdAt: createdAt(),
	},
	(t) => [
		unique("web_inquiries_call_id_key").on(t.callId),
		check(
			"web_inquiries_kind_check",
			sql`${t.kind} in ('estimate', 'booking', 'booking_request', 'change_request')`,
		),
		index("web_inquiries_received_idx").on(t.receivedAt),
	],
);

export const leadPhotos = pgTable(
	"lead_photos",
	{
		id: id(),
		leadId: uuid("lead_id")
			.notNull()
			.references(() => leads.id),
		/** Random; says nothing about the visitor or their file. */
		fileName: text("file_name").notNull(),
		mediaType: text("media_type").notNull(),
		bytes: integer("bytes").notNull(),
		createdAt: createdAt(),
	},
	(t) => [
		unique("lead_photos_file_name_key").on(t.fileName),
		check(
			"lead_photos_file_name_check",
			sql`${t.fileName} ~ '^[a-f0-9]{48}[.](jpg|png|webp)$'`,
		),
		check(
			"lead_photos_media_type_check",
			sql`${t.mediaType} in ('image/jpeg', 'image/png', 'image/webp')`,
		),
		check("lead_photos_bytes_check", sql`${t.bytes} > 0`),
		index("lead_photos_lead_idx").on(t.leadId),
	],
);

/** The secret links of the owner's calendar feed: a SHA-256 of each, never the link. */
export const calendarFeeds = pgTable(
	"calendar_feeds",
	{
		id: id(),
		tokenHash: text("token_hash").notNull(),
		createdAt: ts("created_at").notNull(),
		revokedAt: ts("revoked_at"),
		lastUsedAt: ts("last_used_at"),
	},
	(t) => [
		unique("calendar_feeds_token_hash_key").on(t.tokenHash),
		check(
			"calendar_feeds_token_hash_check",
			sql`${t.tokenHash} ~ '^[a-f0-9]{64}$'`,
		),
	],
);
