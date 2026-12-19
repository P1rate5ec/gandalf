import { sql } from "drizzle-orm";
import {
	check,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

/*
 * Numbers the owner blocked (migration 0034, lane leadintake, D-188). Written by the owner's side
 * only (not in PUBLIC_WRITE_TABLES); the receptionist reads it when a call ends, to screen the call
 * as spam. Nothing is deleted: unblocking sets `unblocked_at`, and blocking again adds a row. At
 * most one row per number is live. Exported again from schema.ts.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const blockedNumbers = pgTable(
	"blocked_numbers",
	{
		id: uuid("id").primaryKey(),
		phoneE164: text("phone_e164").notNull(),
		/** The call the owner blocked it from, when there was one. */
		callId: uuid("call_id"),
		blockedAt: ts("blocked_at").notNull(),
		unblockedAt: ts("unblocked_at"),
	},
	(t) => [
		check(
			"blocked_numbers_phone_check",
			sql`${t.phoneE164} ~ '^\\+[1-9][0-9]{6,14}$'`,
		),
		uniqueIndex("blocked_numbers_live_key")
			.on(t.phoneE164)
			.where(sql`${t.unblockedAt} is null`),
	],
);
