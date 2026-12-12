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

/*
 * The owner's paired phones (migration 0019, the phone API). Only SHA-256 digests of the codes
 * and the device tokens are kept: neither can be read back. A code is made only by `pnpm
 * phone:pair`, which Bobby runs (CLAUDE.md invariant 12); it lasts ten minutes, is used once,
 * and every open code locks after five wrong tries. Named owner_agent_... so that neither the
 * public runtime role nor the office role may write them (src/db/runtime_role.ts). Exported
 * again from schema.ts.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** The most wrong codes tried before every open code is locked. */
export const PAIRING_MAX_ATTEMPTS = 5;

export const ownerAgentPhoneDevices = pgTable(
	"owner_agent_phone_devices",
	{
		id: uuid("id").primaryKey(),
		/** What the phone called itself when it paired; the owner's own device, not a caller's. */
		name: text("name").notNull(),
		/** SHA-256 (hex) of the device token; the token itself is never stored. */
		tokenSha256: text("token_sha256").notNull(),
		createdAt: ts("created_at").notNull(),
		lastSeenAt: ts("last_seen_at"),
		revokedAt: ts("revoked_at"),
	},
	(t) => [
		unique("owner_agent_phone_devices_token_key").on(t.tokenSha256),
		check(
			"owner_agent_phone_devices_token_check",
			sql`${t.tokenSha256} ~ '^[0-9a-f]{64}$'`,
		),
		check(
			"owner_agent_phone_devices_name_check",
			sql`char_length(${t.name}) between 1 and 60`,
		),
	],
);

export const ownerAgentPhonePairingCodes = pgTable(
	"owner_agent_phone_pairing_codes",
	{
		id: uuid("id").primaryKey(),
		/** SHA-256 (hex) of the normalized code. */
		codeSha256: text("code_sha256").notNull(),
		createdAt: ts("created_at").notNull(),
		expiresAt: ts("expires_at").notNull(),
		usedAt: ts("used_at"),
		/** The device the code paired, once used. */
		deviceId: uuid("device_id").references(() => ownerAgentPhoneDevices.id),
		/** Wrong codes tried while this one was open. */
		failedAttempts: integer("failed_attempts").notNull().default(0),
		lockedAt: ts("locked_at"),
	},
	(t) => [
		unique("owner_agent_phone_pairing_codes_code_key").on(t.codeSha256),
		check(
			"owner_agent_phone_pairing_codes_code_check",
			sql`${t.codeSha256} ~ '^[0-9a-f]{64}$'`,
		),
		check(
			"owner_agent_phone_pairing_codes_used_check",
			sql`(${t.usedAt} is null) = (${t.deviceId} is null)`,
		),
		check(
			"owner_agent_phone_pairing_codes_attempts_check",
			sql`${t.failedAttempts} >= 0`,
		),
		index("owner_agent_phone_pairing_codes_open_idx").on(
			t.usedAt,
			t.lockedAt,
			t.expiresAt,
		),
	],
);
