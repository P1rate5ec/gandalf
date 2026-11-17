import { and, eq, isNull, sql } from "drizzle-orm";
import { contacts } from "../db/schema.js";
import type { PhoneOwnership } from "../domain/shared/enums.js";
import { recordAudit } from "./audit.js";
import { callerIdOrNull } from "./caller_id.js";
import type { Tx } from "./deps.js";

/*
 * Where a stated E.164 number goes when a call saves it (split from contacts.ts, 400-line rule),
 * and the one move that takes data off another contact: the line-owner move.
 *
 * HR-1 (the coordinator's ruling, 2026-11-17): the line-owner move never drops a confirmed
 * number. Contact A holds the calling line's number N as a stated phone_e164 (confirmation V)
 * and maybe a raw number R (confirmation RV); the line owner's call saves N:
 *   1. R null: A's raw becomes N with V.
 *   2. R equals N (the same text): kept; its marker is RV, else V (confirmed if either was).
 *   3. R set, V null: A keeps R and RV.
 *   4. R set, V set, RV null: N takes the raw slot with V; the unconfirmed R leaves the record.
 *   5. R, V and RV all set: no move. A is untouched; the line owner keeps N as a raw number,
 *      never over a confirmed raw number of its own, and the call row keeps the line.
 * The possible-duplicate task is raised in every case.
 *
 * Concurrency (PostgreSQL). Lock order: the call row (lockCall), then the number's
 * transaction-scoped advisory lock (lockPhone, only when an E.164 number is saved), then the
 * call's own contact row (resolveCallContact with `lock`: FOR UPDATE, H1R-1), then the other
 * holder's row (FOR UPDATE, in planPhone). Two saves of one number serialize on the advisory
 * lock; the second plans after the first committed (each read-committed statement takes a fresh
 * snapshot), so it sees the number's new holder and never meets the uniqueness rule on
 * phone_e164. H1R-1: a save decides every "never over a confirmed value" check on its own
 * contact as it stands under that row lock, so a move committed meanwhile is seen, never written
 * over. Every wait is bounded by the client's lock_timeout; there is no retry.
 */

export type ContactRow = typeof contacts.$inferSelect;
export type ContactSet = Partial<typeof contacts.$inferInsert>;
export type DuplicateMatch = "phone" | "email";

/** The namespace of the per-number advisory locks ("NPHN"); the key is the number's hash. */
const PHONE_LOCK_NAMESPACE = 0x4e50_484e;

/**
 * Serializes, until the transaction ends, every save that may give `phone` to a contact as its
 * phone_e164. Only the number's hash is the key (no digits reach pg_locks).
 */
export async function lockPhone(tx: Tx, phone: string): Promise<void> {
	await tx.execute(
		sql`select pg_advisory_xact_lock(${PHONE_LOCK_NAMESPACE}::int4, hashtext(${phone}))`,
	);
}

/** The live contact holding `phone` as phone_e164 (unique), optionally row-locked. */
export async function findByPhone(
	tx: Tx,
	phone: string,
	lock = false,
): Promise<ContactRow | undefined> {
	const query = tx
		.select()
		.from(contacts)
		.where(and(eq(contacts.phoneE164, phone), isNull(contacts.deletedAt)));
	const [row] = await (lock ? query.for("update") : query);
	return row;
}

/**
 * The only contact a call may write to (contacts.ts, identity binding): the call's own contact
 * (rule 1), else the live contact holding the call's valid caller ID as its 'caller_id' line
 * (rule 2), else undefined (create, rule 3). With `lock` (H1R-1), the row returned is read FOR
 * UPDATE, so a save decides on the row it writes; a contact that only states the line's number
 * is never locked here.
 */
export async function resolveCallContact(
	tx: Tx,
	call: { contact_id: string | null; from_e164: string | null },
	lock = false,
): Promise<ContactRow | undefined> {
	if (call.contact_id !== null) {
		const query = tx
			.select()
			.from(contacts)
			.where(and(eq(contacts.id, call.contact_id), isNull(contacts.deletedAt)));
		const [own] = await (lock ? query.for("update") : query);
		if (own !== undefined) return own;
	}
	const callerId = callerIdOrNull(call.from_e164);
	if (callerId === null) return undefined;
	const line = await findByPhone(tx, callerId);
	if (line?.phoneOwnership !== "caller_id") return undefined;
	const fresh = lock ? await findByPhone(tx, callerId, true) : line;
	return fresh?.phoneOwnership === "caller_id" ? fresh : undefined;
}

export interface PhonePlan {
	/** Columns for this call's contact. */
	set: ContactSet;
	/** The line-owner move: another contact releases its stated number (`release` its columns). */
	moveFrom?: ContactRow;
	release?: ContactSet;
	/** HR-1 case 5: the number is kept as raw, but never over a confirmed raw number. */
	keepConfirmedRaw?: true;
	duplicateOf?: { contact: ContactRow; match: DuplicateMatch };
}

/**
 * HR-1: the columns `owner` keeps when it releases its stated `phone` as phone_e164, or
 * undefined when it holds two confirmed numbers (case 5: the move does not happen).
 */
export function releaseOf(
	owner: ContactRow,
	phone: string,
): ContactSet | undefined {
	const v = owner.phoneVerifiedAt;
	const raw = owner.phoneRaw;
	const rv = owner.phoneRawVerifiedAt;
	const released = {
		phoneE164: null,
		phoneOwnership: null,
		phoneVerifiedAt: null,
	};
	// Case 1, and case 4 (an unconfirmed other raw number gives way to the confirmed one).
	if (raw === null || (v !== null && rv === null && raw !== phone))
		return { ...released, phoneRaw: phone, phoneRawVerifiedAt: v };
	// Case 2: the same text; confirmed if either was.
	if (raw === phone)
		return { ...released, phoneRaw: raw, phoneRawVerifiedAt: rv ?? v };
	// Case 3: N was never confirmed; A keeps its own raw number as it was.
	if (v === null) return { ...released, phoneRaw: raw, phoneRawVerifiedAt: rv };
	// Case 5: two confirmed numbers and one raw slot.
	return undefined;
}

/**
 * Where a stated E.164 number may go on this call's contact. Never touches another contact
 * except the documented line-owner move of a merely stated number (HR-1). Takes the number's
 * advisory lock and the other holder's row lock (see the lock order above).
 */
export async function planPhone(
	tx: Tx,
	self: ContactRow | undefined,
	phone: string,
	callerId: string | null,
	verifiedAt: Date | null,
): Promise<PhonePlan> {
	const ownership: PhoneOwnership =
		callerId !== null && phone === callerId ? "caller_id" : "stated";
	const asRaw: ContactSet = { phoneRaw: phone };
	// Never replace a line-verified number from a public call: a different stated
	// number is kept as a raw callback number instead.
	if (
		self?.phoneOwnership === "caller_id" &&
		self.phoneE164 !== null &&
		self.phoneE164 !== phone
	) {
		return { set: asRaw };
	}
	await lockPhone(tx, phone);
	const owner = await findByPhone(tx, phone, true);
	const take: ContactSet = {
		phoneE164: phone,
		phoneOwnership: ownership,
		...(verifiedAt !== null ? { phoneVerifiedAt: verifiedAt } : {}),
	};
	if (owner === undefined || owner.id === self?.id) {
		// The same number again keeps the stronger ownership.
		if (owner !== undefined && owner.phoneOwnership === "caller_id")
			take.phoneOwnership = "caller_id";
		return { set: take };
	}
	const duplicateOf = { contact: owner, match: "phone" as const };
	if (ownership === "caller_id" && owner.phoneOwnership !== "caller_id") {
		const release = releaseOf(owner, phone);
		if (release === undefined)
			return { set: asRaw, keepConfirmedRaw: true, duplicateOf };
		return { set: take, moveFrom: owner, release, duplicateOf };
	}
	return { set: asRaw, duplicateOf };
}

/** The line-owner move's write on the other contact, and its audit (no number in it). */
export async function applyRelease(
	tx: Tx,
	plan: PhonePlan,
	call_id: string,
	now: Date,
): Promise<void> {
	if (plan.moveFrom === undefined || plan.release === undefined) return;
	await tx
		.update(contacts)
		.set({ ...plan.release, updatedAt: now })
		.where(eq(contacts.id, plan.moveFrom.id));
	await recordAudit(tx, {
		actor_type: "system",
		action: "contact_stated_phone_released",
		entity_type: "contact",
		entity_id: plan.moveFrom.id,
		call_id,
		data: { reason: "line_owner_confirmed" },
		at: now,
	});
}
