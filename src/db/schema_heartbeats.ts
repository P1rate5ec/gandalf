import { sql } from "drizzle-orm";
import { check, pgPolicy, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/*
 * When the follow-up clock last ran and what the delivery worker says of itself (migration
 * 0018, F-02). Two rows at most; codes and states only, never a message, a host or a name.
 * Re-exported by schema.ts.
 */

export const HEARTBEAT_NAMES = ["follow_up_clock", "delivery_worker"] as const;
export type HeartbeatName = (typeof HEARTBEAT_NAMES)[number];
export const BEAT_ERROR_KINDS = [
	"switches_unreadable",
	"database",
	"unexpected",
	"provider_refused",
] as const;
export type BeatErrorKind = (typeof BEAT_ERROR_KINDS)[number];
export const WORKER_STATES = ["on", "off"] as const;
export type WorkerState = (typeof WORKER_STATES)[number];

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** A check cannot take parameters: these are the constants above, as SQL literals. */
const literals = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * Whose row it is. The migration cannot name the roles (they are the owner's to choose), and the
 * one thing that separates the office role from the public one is a grant: only the office may
 * update the switches. A role with neither may write the worker's row only. Both names carry
 * their schema, so nothing a session puts first on its search path stands in for them.
 */
const MAY_WRITE = sql.raw(
	`"name" = 'delivery_worker' or pg_catalog.has_table_privilege(current_user, 'public.follow_up_switches', 'UPDATE')`,
);

export const processHeartbeats = pgTable(
	"process_heartbeats",
	{
		name: text("name").primaryKey(),
		lastOkAt: ts("last_ok_at"),
		lastErrorKind: text("last_error_kind"),
		updatedAt: ts("updated_at").notNull(),
		/** The delivery worker's own word; the clock has none. */
		state: text("state"),
	},
	(t) => [
		check(
			"process_heartbeats_name_check",
			sql`${t.name} in (${literals(HEARTBEAT_NAMES)})`,
		),
		check(
			"process_heartbeats_error_check",
			sql`${t.lastErrorKind} is null or ${t.lastErrorKind} in (${literals(BEAT_ERROR_KINDS)})`,
		),
		check(
			"process_heartbeats_state_check",
			sql`(${t.name} = 'delivery_worker' and ${t.state} is not null and ${t.state} in (${literals(WORKER_STATES)})) or (${t.name} = 'follow_up_clock' and ${t.state} is null)`,
		),
		pgPolicy("heartbeats_read", { for: "select", using: sql`true` }),
		pgPolicy("heartbeats_insert", { for: "insert", withCheck: MAY_WRITE }),
		// USING too: without it the clock's row could be taken over by renaming it.
		pgPolicy("heartbeats_update", {
			for: "update",
			using: MAY_WRITE,
			withCheck: MAY_WRITE,
		}),
	],
);
