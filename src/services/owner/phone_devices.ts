import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import {
	ownerAgentApprovals,
	phoneDevices,
	phonePairCodes,
} from "../../db/schema.js";
import {
	keyIdOf,
	p256PublicKey,
} from "../../domain/owner_agent/approval_signature.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps, sqlState } from "../deps.js";
import { effectiveTier } from "./agent_approvals.js";

/*
 * The owner's paired phone (plan 2026-11-30 Task 4; D-141, invariant 12). Only Bobby starts a
 * pairing, at a terminal (`pnpm owner:pair`). A pairing code is 128-bit random, lives 600 s by the
 * server clock and works once; a device secret is 256-bit random and is shown once, in the
 * pairing answer. Only SHA-256 of either is stored, and neither ever reaches a log or the audit
 * trail. One phone at a time: a second pairing is refused until the first is removed at the Mac.
 */

export const PAIR_CODE_MS = 600_000;
const CODE_BYTES = 16;
const SECRET_BYTES = 32;
/** base64url of 16 bytes is 22 characters, of 32 bytes 43. */
const CODE_TEXT = /^[A-Za-z0-9_-]{22}$/;
const SECRET_TEXT = /^[A-Za-z0-9_-]{43}$/;
const KEY_ID = /^[0-9a-f]{16}$/;
const MAX_NAME = 80;

export interface PhoneDevice {
	readonly id: string;
	readonly name: string;
	readonly key_id: string;
	/** The 65-byte X9.63 P-256 point. */
	readonly pub: Buffer;
	readonly created_at: Date;
	readonly removed_at: Date | null;
}

export type PairRefusal =
	| "bad_code"
	| "expired"
	| "used"
	| "already_paired"
	| "bad_key";

const sha256 = (text: string): Buffer =>
	createHash("sha256").update(text, "utf8").digest();

/** The link the phone opens (or a QR code holds). */
export const pairUrl = (code: string): string =>
	`nick://pair?v=1&c=${encodeURIComponent(code)}`;

/** A new one-time code. Any code still open is ended first: one live code at a time. */
export async function startPairing(
	deps: ServiceDeps,
): Promise<{ code: string; expires_at: Date; qr_url: string }> {
	const code = randomBytes(CODE_BYTES).toString("base64url");
	const now = deps.clock.now();
	const expires_at = new Date(now.getTime() + PAIR_CODE_MS);
	await inTransaction(deps, async (tx) => {
		await tx
			.update(phonePairCodes)
			.set({ expiresAt: now })
			.where(
				and(isNull(phonePairCodes.usedAt), gt(phonePairCodes.expiresAt, now)),
			);
		await tx
			.insert(phonePairCodes)
			.values({ codeSha256: sha256(code), expiresAt: expires_at });
		await recordAudit(tx, {
			actor_type: "owner",
			action: "owner_phone_pairing_started",
			entity_type: "phone_pair_code",
			data: { expires_at: expires_at.toISOString() },
			at: now,
		});
	});
	return { code, expires_at, qr_url: pairUrl(code) };
}

/** The 65-byte point from strict base64, or undefined. */
function pointOf(pub: string): Buffer | undefined {
	if (typeof pub !== "string" || pub.length > 200) return undefined;
	const raw = Buffer.from(pub, "base64");
	if (raw.toString("base64") !== pub) return undefined;
	return p256PublicKey(raw) === undefined ? undefined : raw;
}

/**
 * Pairs the phone that holds a live code. Checked in this order: the code (`bad_code`, `used`,
 * `expired`), the key (`bad_key`: a 65-byte point on P-256 whose key_id is its own), then one
 * phone at a time (`already_paired`). A refusal leaves the code as it was.
 */
export async function completePairing(
	deps: ServiceDeps,
	input: { code: string; device_name: string; key_id: string; pub: string },
): Promise<
	| { device_id: string; secret: string; name: string; key_id: string }
	| { refused: PairRefusal }
> {
	if (typeof input.code !== "string" || !CODE_TEXT.test(input.code))
		return { refused: "bad_code" };
	const codeHash = sha256(input.code);
	const name =
		String(input.device_name ?? "")
			.replace(/[\p{C}]/gu, "")
			.trim()
			.slice(0, MAX_NAME) || "Phone";
	const secret = randomBytes(SECRET_BYTES).toString("base64url");
	try {
		return await inTransaction(deps, async (tx) => {
			const now = deps.clock.now();
			const [code] = await tx
				.select()
				.from(phonePairCodes)
				.where(eq(phonePairCodes.codeSha256, codeHash))
				.for("update");
			if (code === undefined || !timingSafeEqual(code.codeSha256, codeHash))
				return { refused: "bad_code" as const };
			if (code.usedAt !== null) return { refused: "used" as const };
			if (now.getTime() >= code.expiresAt.getTime())
				return { refused: "expired" as const };
			const pub = pointOf(input.pub);
			if (
				pub === undefined ||
				typeof input.key_id !== "string" ||
				!KEY_ID.test(input.key_id) ||
				keyIdOf(pub) !== input.key_id
			)
				return { refused: "bad_key" as const };
			const [active] = await tx
				.select({ id: phoneDevices.id })
				.from(phoneDevices)
				.where(isNull(phoneDevices.removedAt))
				.for("update");
			if (active !== undefined) return { refused: "already_paired" as const };
			const id = deps.ids.uuid();
			await tx.insert(phoneDevices).values({
				id,
				name,
				secretSha256: sha256(secret),
				keyId: input.key_id,
				pub,
				createdAt: now,
			});
			await tx
				.update(phonePairCodes)
				.set({ usedAt: now })
				.where(eq(phonePairCodes.codeSha256, codeHash));
			await recordAudit(tx, {
				actor_type: "owner",
				action: "owner_phone_paired",
				entity_type: "phone_device",
				entity_id: id,
				data: { key_id: input.key_id },
				at: now,
			});
			// D-149: the fingerprint stored, which the phone shows for Bobby to compare.
			return { device_id: id, secret, name, key_id: input.key_id };
		});
	} catch (error) {
		// Two pairings at once: the one-active index lets one through.
		if (sqlState(error) === "23505") return { refused: "already_paired" };
		throw error;
	}
}

/**
 * The one active phone whose secret this is, or null. The secret is compared as SHA-256, in
 * constant time, against the active device's; a removed phone's secret finds nothing.
 */
export async function deviceBySecret(
	deps: ServiceDeps,
	secret: string,
): Promise<PhoneDevice | null> {
	const given = sha256(typeof secret === "string" ? secret : "");
	const [row] = await deps.db
		.select()
		.from(phoneDevices)
		.where(isNull(phoneDevices.removedAt))
		.limit(1);
	if (row === undefined) return null;
	const match = timingSafeEqual(row.secretSha256, given);
	if (!match || typeof secret !== "string" || !SECRET_TEXT.test(secret))
		return null;
	return toDevice(row);
}

/**
 * The phone with this id while it is paired, or null. With `lock` (inside a transaction) the row
 * is held FOR SHARE until the transaction ends: a removal waits for it, and a removal that
 * committed first is seen (the row no longer matches), so no decision outlives the removal.
 */
export async function activeDevice(
	deps: ServiceDeps,
	device_id: string,
	options: { lock?: boolean } = {},
): Promise<PhoneDevice | null> {
	if (typeof device_id !== "string" || !isUuid(device_id)) return null;
	const query = deps.db
		.select()
		.from(phoneDevices)
		.where(and(eq(phoneDevices.id, device_id), isNull(phoneDevices.removedAt)));
	const [row] = options.lock === true ? await query.for("share") : await query;
	return row === undefined ? null : toDevice(row);
}

/**
 * A read of the system catalogue for owner:phone's start check (phoneWritersProblem): fixed text
 * written in code, never a value from outside; no parameters.
 */
export const catalogQuery =
	(deps: ServiceDeps) =>
	async (
		text: string,
		params: unknown[],
	): Promise<Record<string, unknown>[]> => {
		if (params.length > 0) throw new Error("catalogQuery takes no parameters");
		return (await deps.db.execute(sql.raw(text))).rows as Record<
			string,
			unknown
		>[];
	};

/** Whether a phone is paired now (with one, a spoken yes to tier 2 is `needs_phone`). */
export async function phonePaired(deps: ServiceDeps): Promise<boolean> {
	const [row] = await deps.db
		.select({ id: phoneDevices.id })
		.from(phoneDevices)
		.where(isNull(phoneDevices.removedAt))
		.limit(1);
	return row !== undefined;
}

/**
 * Whether a phone has ever been paired: any row in phone_devices, removed or not (D-147 rule 2).
 * D-146 rule 2's spoken yes for tier 2 holds only while this is false, so removing the phone is
 * never a downgrade.
 */
export async function phoneEverPaired(deps: ServiceDeps): Promise<boolean> {
	const [row] = await deps.db
		.select({ id: phoneDevices.id })
		.from(phoneDevices)
		.limit(1);
	return row !== undefined;
}

/** Removes the phone, at the Mac. Its secret and its key stop working at once. */
export async function removeDevice(
	deps: ServiceDeps,
	device_id: string,
	by: "mac",
): Promise<boolean> {
	if (!isUuid(device_id)) return false;
	return inTransaction(deps, async (tx) => {
		const now = deps.clock.now();
		const done = await tx
			.update(phoneDevices)
			.set({ removedAt: now })
			.where(
				and(eq(phoneDevices.id, device_id), isNull(phoneDevices.removedAt)),
			)
			.returning({ id: phoneDevices.id });
		if (done.length === 0) return false;
		await recordAudit(tx, {
			actor_type: "owner",
			action: "owner_phone_removed",
			entity_type: "phone_device",
			entity_id: device_id,
			data: { by },
			at: now,
		});
		return true;
	});
}

/** Thrown inside unpairPhone to undo its voiding when another removal won the race. */
class AlreadyRemoved extends Error {}

/**
 * `pnpm owner:unpair`, at the Mac: removes the paired phone (removeDevice) and, in the same
 * transaction, voids every open approval that waited on it, i.e. every open one of tier 2:
 * expired by the system with result `phone_removed`, so the old phone cannot approve it. Tier 1
 * and 3 stay open. (After any pairing a spoken yes never approves tier 2 either: D-147 rule 2.)
 *
 * Locks are taken in the one order every path uses (D-147 rule 3): every lock on the approvals
 * (the open ones FOR UPDATE, then the voiding writes) before the first on the device (the
 * removal's conditional UPDATE). decidePhoneApproval locks its approval, then the device, so
 * the two never each hold what the other waits for. A removal that commits between the read and
 * the removal makes removeDevice find nothing; the whole transaction is then undone.
 */
export async function unpairPhone(
	deps: ServiceDeps,
	by: "mac",
): Promise<{ removed: boolean; voided: number }> {
	try {
		return await inTransaction(deps, async (tx, txDeps) => {
			const open = await tx
				.select({
					id: ownerAgentApprovals.id,
					tier: ownerAgentApprovals.tier,
					action: ownerAgentApprovals.action,
				})
				.from(ownerAgentApprovals)
				.where(eq(ownerAgentApprovals.state, "open"))
				.for("update");
			// Read only: the device is locked by the removal below, after the approvals.
			const [active] = await tx
				.select({ id: phoneDevices.id })
				.from(phoneDevices)
				.where(isNull(phoneDevices.removedAt))
				.limit(1);
			if (active === undefined) return { removed: false, voided: 0 };
			const voided = open.filter((row) => effectiveTier(row) === 2);
			const now = deps.clock.now();
			for (const row of voided)
				await tx
					.update(ownerAgentApprovals)
					.set({
						state: "expired",
						decidedAt: now,
						decidedBy: "system",
						resultCode: "phone_removed",
					})
					.where(
						and(
							eq(ownerAgentApprovals.id, row.id),
							eq(ownerAgentApprovals.state, "open"),
						),
					);
			if (!(await removeDevice(txDeps, active.id, by)))
				throw new AlreadyRemoved();
			if (voided.length > 0)
				await recordAudit(tx, {
					actor_type: "owner",
					action: "owner_phone_approvals_voided",
					entity_type: "phone_device",
					entity_id: active.id,
					data: { by, voided: voided.length },
					at: now,
				});
			return { removed: true, voided: voided.length };
		});
	} catch (error) {
		if (error instanceof AlreadyRemoved) return { removed: false, voided: 0 };
		throw error;
	}
}

function toDevice(row: typeof phoneDevices.$inferSelect): PhoneDevice {
	return {
		id: row.id,
		name: row.name,
		key_id: row.keyId,
		pub: Buffer.from(row.pub),
		created_at: row.createdAt,
		removed_at: row.removedAt,
	};
}
