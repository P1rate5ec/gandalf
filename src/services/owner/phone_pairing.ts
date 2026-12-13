import { createHash, createHmac } from "node:crypto";
import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import {
	ownerAgentPhoneDevices,
	ownerAgentPhonePairingCodes,
	ownerAgentPhonePushTokens,
	PAIRING_MAX_ATTEMPTS,
} from "../../db/schema.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";

/*
 * OWNER ONLY. Pairing the owner's phone (docs/mobile/api-contract.md, "Transport and identity").
 * A code is made only by `pnpm phone:pair`, which Bobby runs (CLAUDE.md invariant 12); the phone
 * gives it once and gets a device token. A code is stored only as HMAC-SHA256 under the owner's
 * pairing key (review M1, 2026-12-13: src/owner/phone_api/pairing_key.ts), so a digest read from the
 * database cannot be searched offline; a device token (32 random bytes) only as its SHA-256. The
 * column keeps its name, `code_sha256`. The randomness and the key come in from the caller
 * (services hold none).
 */

/** Ten minutes. */
export const PAIRING_CODE_MS = 10 * 60 * 1000;
export const PAIRING_CODE_LENGTH = 8;
/** 32 symbols, none that reads as another (no I, O, 0, 1). */
export const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const DEVICE_TOKEN_BYTES = 32;

export type RandomBytes = (size: number) => Uint8Array;

export const sha256Hex = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

/** At least this many bytes of key; the owner's file holds 32. */
export const MIN_PAIRING_KEY_BYTES = 32;

/** A pairing code as stored: HMAC-SHA256 under the owner's pairing key, lowercase hex. */
export function codeDigest(key: Uint8Array, code: string): string {
	if (key.length < MIN_PAIRING_KEY_BYTES)
		throw new Error("codeDigest: the pairing key is too short");
	return createHmac("sha256", key).update(code, "utf8").digest("hex");
}

/** Upper case, without spaces or dashes; undefined when it cannot be a code. */
export function normalizeCode(given: string): string | undefined {
	const code = given.toUpperCase().replace(/[\s-]/g, "");
	if (code.length !== PAIRING_CODE_LENGTH) return undefined;
	for (const ch of code) if (!PAIRING_ALPHABET.includes(ch)) return undefined;
	return code;
}

/** A device's own name: printable, trimmed, 1 to 60 characters. */
export function deviceName(given: string): string | undefined {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
	const name = given.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
	return name.length >= 1 && name.length <= 60 ? name : undefined;
}

export interface PairingCode {
	readonly code: string;
	readonly expires_at: Date;
}

/** One new code; every code made before stays as it was. */
export async function createPairingCode(
	deps: ServiceDeps,
	random: RandomBytes,
	key: Uint8Array,
): Promise<PairingCode> {
	const bytes = random(PAIRING_CODE_LENGTH);
	if (bytes.length !== PAIRING_CODE_LENGTH)
		throw new Error("createPairingCode: not enough random bytes");
	const code = [...bytes]
		.map((b) => PAIRING_ALPHABET[b % PAIRING_ALPHABET.length])
		.join("");
	const digest = codeDigest(key, code);
	const now = deps.clock.now();
	const expires_at = new Date(now.getTime() + PAIRING_CODE_MS);
	const id = deps.ids.uuid();
	await inTransaction(deps, async (tx) => {
		await tx.insert(ownerAgentPhonePairingCodes).values({
			id,
			codeSha256: digest,
			createdAt: now,
			expiresAt: expires_at,
		});
		await recordAudit(tx, {
			actor_type: "owner",
			action: "phone_pairing_code_created",
			entity_type: "phone_pairing_code",
			entity_id: id,
			at: now,
		});
	});
	return { code, expires_at };
}

export type PairError =
	| {
			/** Wrong, used, expired or locked: the phone is told the same of each. */
			code: "refused";
			/** For the record only. */
			why: "malformed" | "wrong" | "used" | "expired" | "locked" | "no_key";
	  }
	/** The phone's own name is not one (review m5): a 400, never a try against the code. */
	| { code: "bad_name" };

/**
 * The code, once, for a device token. A wrong code counts against every open code; a bad name
 * does not (nothing was tried), and neither does a try while the computer has no pairing key
 * (no code can have been made, so none is open to lock).
 */
export async function redeemPairingCode(
	deps: ServiceDeps,
	input: { code: string; device_name: string },
	random: RandomBytes,
	key: Uint8Array | undefined,
): Promise<Result<{ device_id: string; token: string }, PairError>> {
	const now = deps.clock.now();
	const name = deviceName(input.device_name);
	if (name === undefined) return err<PairError>({ code: "bad_name" });
	const code = normalizeCode(input.code);
	if (key === undefined) {
		await recordAudit(deps.db, {
			actor_type: "system",
			action: "phone_pairing_refused",
			data: { why: "no_key" },
			at: now,
		});
		return err<PairError>({ code: "refused", why: "no_key" });
	}
	return inTransaction(deps, async (tx) => {
		const no = async (why: Extract<PairError, { code: "refused" }>["why"]) => {
			// Every open code pays for a wrong try; the fifth locks them.
			await tx
				.update(ownerAgentPhonePairingCodes)
				.set({
					failedAttempts: sql`${ownerAgentPhonePairingCodes.failedAttempts} + 1`,
					lockedAt: sql`case when ${ownerAgentPhonePairingCodes.failedAttempts} + 1 >= ${PAIRING_MAX_ATTEMPTS} then ${now.toISOString()}::timestamptz else null end`,
				})
				.where(
					and(
						isNull(ownerAgentPhonePairingCodes.usedAt),
						isNull(ownerAgentPhonePairingCodes.lockedAt),
						gt(ownerAgentPhonePairingCodes.expiresAt, now),
					),
				);
			await recordAudit(tx, {
				actor_type: "system",
				action: "phone_pairing_refused",
				data: { why },
				at: now,
			});
			return err<PairError>({ code: "refused", why });
		};
		if (code === undefined) return no("malformed");
		const [row] = await tx
			.select()
			.from(ownerAgentPhonePairingCodes)
			.where(eq(ownerAgentPhonePairingCodes.codeSha256, codeDigest(key, code)))
			.for("update");
		if (row === undefined) return no("wrong");
		if (row.lockedAt !== null) return no("locked");
		if (row.usedAt !== null) return no("used");
		if (row.expiresAt.getTime() <= now.getTime()) return no("expired");
		const bytes = random(DEVICE_TOKEN_BYTES);
		if (bytes.length !== DEVICE_TOKEN_BYTES)
			throw new Error("redeemPairingCode: not enough random bytes");
		const token = Buffer.from(bytes).toString("base64url");
		const device_id = deps.ids.uuid();
		await tx.insert(ownerAgentPhoneDevices).values({
			id: device_id,
			name,
			tokenSha256: sha256Hex(token),
			createdAt: now,
		});
		await tx
			.update(ownerAgentPhonePairingCodes)
			.set({ usedAt: now, deviceId: device_id })
			.where(eq(ownerAgentPhonePairingCodes.id, row.id));
		await recordAudit(tx, {
			actor_type: "owner",
			action: "phone_paired",
			entity_type: "phone_device",
			entity_id: device_id,
			at: now,
		});
		return ok({ device_id, token });
	});
}

export interface PairedDevice {
	readonly id: string;
	readonly name: string;
	readonly created_at: Date;
	readonly last_seen_at: Date | null;
	readonly revoked_at: Date | null;
}

const deviceColumns = {
	id: ownerAgentPhoneDevices.id,
	name: ownerAgentPhoneDevices.name,
	created_at: ownerAgentPhoneDevices.createdAt,
	last_seen_at: ownerAgentPhoneDevices.lastSeenAt,
	revoked_at: ownerAgentPhoneDevices.revokedAt,
};

/** `last_seen_at` is written at most this often per phone (review n6): not on every request. */
export const LAST_SEEN_EVERY_MS = 60_000;

/** The device a token belongs to, unless it was unpaired. Notes when it was last seen, once a minute. */
export async function deviceByToken(
	deps: ServiceDeps,
	token: string,
): Promise<PairedDevice | undefined> {
	if (token.length < 16 || token.length > 128) return undefined;
	const [row] = await deps.db
		.select(deviceColumns)
		.from(ownerAgentPhoneDevices)
		.where(
			and(
				eq(ownerAgentPhoneDevices.tokenSha256, sha256Hex(token)),
				isNull(ownerAgentPhoneDevices.revokedAt),
			),
		);
	if (row === undefined) return undefined;
	const now = deps.clock.now();
	const due = new Date(now.getTime() - LAST_SEEN_EVERY_MS);
	if (row.last_seen_at !== null && row.last_seen_at > due) return row;
	const [seen] = await deps.db
		.update(ownerAgentPhoneDevices)
		.set({ lastSeenAt: now })
		.where(
			and(
				eq(ownerAgentPhoneDevices.id, row.id),
				isNull(ownerAgentPhoneDevices.revokedAt),
				or(
					isNull(ownerAgentPhoneDevices.lastSeenAt),
					lte(ownerAgentPhoneDevices.lastSeenAt, due),
				),
			),
		)
		.returning(deviceColumns);
	return seen ?? row;
}

export function listDevices(deps: ServiceDeps): Promise<PairedDevice[]> {
	return deps.db
		.select(deviceColumns)
		.from(ownerAgentPhoneDevices)
		.orderBy(
			asc(ownerAgentPhoneDevices.createdAt),
			asc(ownerAgentPhoneDevices.id),
		);
}

/** Unpairs one phone; its token stops working at once. `by_phone`: the phone unpaired itself (n4). */
export async function revokeDevice(
	deps: ServiceDeps,
	device_id: string,
	options: { by_phone?: boolean } = {},
): Promise<Result<{ device_id: string }, { code: "not_found" | "already" }>> {
	if (!isUuid(device_id)) return err({ code: "not_found" });
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [row] = await tx
			.select({ revoked_at: ownerAgentPhoneDevices.revokedAt })
			.from(ownerAgentPhoneDevices)
			.where(eq(ownerAgentPhoneDevices.id, device_id))
			.for("update");
		if (row === undefined) return err({ code: "not_found" as const });
		if (row.revoked_at !== null) return err({ code: "already" as const });
		await tx
			.update(ownerAgentPhoneDevices)
			.set({ revokedAt: now })
			.where(eq(ownerAgentPhoneDevices.id, device_id));
		// Its push token goes with it (D-158): an unpaired phone is never sent an alert.
		await tx
			.update(ownerAgentPhonePushTokens)
			.set({ droppedAt: now, droppedReason: "unpaired", updatedAt: now })
			.where(
				and(
					eq(ownerAgentPhonePushTokens.deviceId, device_id),
					isNull(ownerAgentPhonePushTokens.droppedAt),
				),
			);
		await recordAudit(tx, {
			actor_type: "owner",
			action: "phone_unpaired",
			entity_type: "phone_device",
			entity_id: device_id,
			...(options.by_phone === true ? { data: { via: "owner_phone" } } : {}),
			at: now,
		});
		return ok({ device_id });
	});
}
