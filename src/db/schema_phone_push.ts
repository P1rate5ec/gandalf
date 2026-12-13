import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import { ownerAgentPhoneDevices } from "./schema_phone.js";

/*
 * Push alerts to the owner's paired phones (migration 0024, lane pushvoice, D-158). Named
 * owner_agent_phone_... so that neither runtime role may read or write them (statement 9 of
 * src/db/runtime_role.ts): only the owner's phone API reaches them. Exported again from schema.ts.
 *
 * - push_tokens: the Expo push token of a phone whose owner turned alerts on, one per device. A
 *   token that Expo says is no longer registered, a phone that is unpaired, or alerts turned off
 *   drop it (`dropped_at`, `dropped_reason`); a dropped row is never sent to.
 * - push_messages: every notification handed to the push service, with its ticket id, and what
 *   its receipt said. Only codes are kept, never the words sent.
 * - push_items: what each phone has been told about (`alert:<id>`, `approval:<id>`, ...), so one
 *   thing is announced once. `message_id` is null for things that were already open when alerts
 *   were turned on (they are shown in the app, not pushed).
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const PUSH_PLATFORMS = ["ios", "android"] as const;
export const PUSH_DROP_REASONS = [
	"device_not_registered",
	"unpaired",
	"turned_off",
] as const;
export const PUSH_MESSAGE_STATES = [
	/** The push service took it (a ticket); its receipt is not read yet. */
	"accepted",
	/** The receipt says Apple or Google took it. Not proof that the owner saw it. */
	"delivered",
	/** The ticket or the receipt was an error (`error` holds its code). */
	"failed",
] as const;

/** An Expo push token as the phone sends it. */
export const EXPO_PUSH_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/;

export const ownerAgentPhonePushTokens = pgTable(
	"owner_agent_phone_push_tokens",
	{
		deviceId: uuid("device_id")
			.primaryKey()
			.references(() => ownerAgentPhoneDevices.id),
		token: text("token").notNull(),
		platform: text("platform").notNull(),
		/** Only urgent things (an emergency call) are pushed to this phone. */
		urgentOnly: boolean("urgent_only").notNull().default(false),
		registeredAt: ts("registered_at").notNull(),
		updatedAt: ts("updated_at").notNull(),
		droppedAt: ts("dropped_at"),
		droppedReason: text("dropped_reason"),
	},
	(t) => [
		unique("owner_agent_phone_push_tokens_token_key").on(t.token),
		check(
			"owner_agent_phone_push_tokens_token_check",
			sql`${t.token} ~ '^Expo(nent)?PushToken\\[[A-Za-z0-9_-]{8,200}\\]$'`,
		),
		check(
			"owner_agent_phone_push_tokens_platform_check",
			sql`${t.platform} in ('ios', 'android')`,
		),
		check(
			"owner_agent_phone_push_tokens_dropped_check",
			sql`(${t.droppedAt} is null) = (${t.droppedReason} is null) and (${t.droppedReason} is null or ${t.droppedReason} in ('device_not_registered', 'unpaired', 'turned_off'))`,
		),
	],
);

export const ownerAgentPhonePushMessages = pgTable(
	"owner_agent_phone_push_messages",
	{
		id: uuid("id").primaryKey(),
		deviceId: uuid("device_id")
			.notNull()
			.references(() => ownerAgentPhoneDevices.id),
		sentAt: ts("sent_at").notNull(),
		urgent: boolean("urgent").notNull(),
		/** How many things it announced. */
		items: integer("items").notNull(),
		/** The push service's ticket (receipt) id; null when the ticket was an error. */
		ticketId: text("ticket_id"),
		state: text("state").notNull(),
		/** The push service's error code, never its message. */
		error: text("error"),
		checkedAt: ts("checked_at"),
	},
	(t) => [
		check(
			"owner_agent_phone_push_messages_state_check",
			sql`${t.state} in ('accepted', 'delivered', 'failed')`,
		),
		check("owner_agent_phone_push_messages_items_check", sql`${t.items} >= 0`),
		check(
			"owner_agent_phone_push_messages_error_check",
			sql`${t.error} is null or ${t.error} ~ '^[A-Za-z_]{1,64}$'`,
		),
		check(
			"owner_agent_phone_push_messages_ticket_check",
			sql`${t.ticketId} is null or char_length(${t.ticketId}) between 1 and 200`,
		),
		index("owner_agent_phone_push_messages_device_idx").on(
			t.deviceId,
			t.sentAt,
		),
		index("owner_agent_phone_push_messages_state_idx").on(t.state, t.sentAt),
	],
);

export const ownerAgentPhonePushItems = pgTable(
	"owner_agent_phone_push_items",
	{
		deviceId: uuid("device_id")
			.notNull()
			.references(() => ownerAgentPhoneDevices.id),
		itemKey: text("item_key").notNull(),
		messageId: uuid("message_id").references(
			() => ownerAgentPhonePushMessages.id,
		),
		noticedAt: ts("noticed_at").notNull(),
	},
	(t) => [
		primaryKey({
			name: "owner_agent_phone_push_items_pkey",
			columns: [t.deviceId, t.itemKey],
		}),
		check(
			"owner_agent_phone_push_items_key_check",
			sql`${t.itemKey} ~ '^[a-z_]{1,20}:[A-Za-z0-9_-]{1,80}$'`,
		),
	],
);
