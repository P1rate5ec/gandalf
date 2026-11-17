import { and, eq } from "drizzle-orm";
import { auditEvents, contacts } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import {
	inTransaction,
	isUuid,
	lockCall,
	type ServiceDeps,
	type Tx,
} from "./deps.js";

/*
 * Task 13c round 2 (OR-1, OP-12): a callback number this call saved from digits that turned out
 * to be part of a card number is taken off the call's contact again. The fallback's bounded
 * close (or a replayed spool record) may save twelve card digits as the phone; once the last
 * group is said and the card is recognised across turns, the number is withdrawn in memory and
 * here in storage.
 *
 * Only an unverified, stated number is removed, and only when its digits are one of `digits`
 * (the withdrawn number itself, or a digit run the card redaction masked): a number the caller
 * confirmed, or the line's own caller ID, is never touched. The audit names the fields only.
 *
 * Round 3 (ER-2, OP-23): the same guards hold for the raw number. A raw number equal to the
 * call's caller ID is the line's own and is never touched either.
 *
 * Round 4 (FR-3, OP-27): a contact whose phone was EVER confirmed keeps it, raw and E.164: any
 * `contact_details_confirmed` save of the contact naming `phone_raw` or `phone_e164` (planPhone
 * may keep a stated E.164 as raw), whatever unverified saves followed. The existing audit trail
 * is the marker, no column is added; it names fields, never values, so the rule holds for the
 * contact's phone as a whole.
 */

/** Longest country code in front of a national number (ITU E.164: one to three digits). */
const MAX_COUNTRY_CODE = 3;

/**
 * A stored number made from `run`: its digits ARE the run, or the run with a country code (one
 * to three digits) in front. A run that is only the tail of a longer number does not make it.
 */
function madeFrom(stored: string, run: string): boolean {
	const digits = stored.replace(/\D/g, "");
	if (digits === run) return true;
	const extra = digits.length - run.length;
	return extra >= 1 && extra <= MAX_COUNTRY_CODE && digits.endsWith(run);
}

const PHONE_FIELDS = new Set(["phone_raw", "phone_e164"]);

/** True when any confirmed details save of the contact wrote its phone (FR-3: ever, not latest). */
async function everConfirmed(tx: Tx, contact_id: string): Promise<boolean> {
	const saves = await tx
		.select({ data: auditEvents.data })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.entityType, "contact"),
				eq(auditEvents.entityId, contact_id),
				eq(auditEvents.action, "contact_details_confirmed"),
			),
		);
	return saves.some((save) => {
		const fields = (save.data as { fields?: unknown } | null)?.fields;
		return (
			Array.isArray(fields) &&
			fields.some((f) => typeof f === "string" && PHONE_FIELDS.has(f))
		);
	});
}

/** Removes the call's unverified phone made from one of `digits`; true when one was removed. */
export async function withdrawCallPhone(
	deps: ServiceDeps,
	call_id: string,
	digits: readonly string[],
): Promise<boolean> {
	const runs = digits.filter((d) => d.length > 0);
	if (!isUuid(call_id) || runs.length === 0) return false;
	return inTransaction(deps, async (tx) => {
		const call = await lockCall(tx, call_id);
		if (call.contact_id === null) return false;
		const [contact] = await tx
			.select()
			.from(contacts)
			.where(eq(contacts.id, call.contact_id));
		if (contact === undefined || contact.deletedAt !== null) return false;
		if (await everConfirmed(tx, contact.id)) return false;
		const matches = (value: string | null) =>
			value !== null && runs.some((run) => madeFrom(value, run));
		// The line's own number written as raw (with or without its country code) is never taken.
		const isLine = (value: string) => {
			const digits = value.replace(/\D/g, "");
			return (
				call.from_e164 !== null &&
				digits.length > 0 &&
				madeFrom(call.from_e164, digits)
			);
		};
		const fields: string[] = [];
		const set: Partial<typeof contacts.$inferInsert> = {};
		if (
			contact.phoneRaw !== null &&
			matches(contact.phoneRaw) &&
			!isLine(contact.phoneRaw)
		) {
			set.phoneRaw = null;
			fields.push("phone_raw");
		}
		if (
			matches(contact.phoneE164) &&
			contact.phoneVerifiedAt === null &&
			contact.phoneOwnership !== "caller_id"
		) {
			set.phoneE164 = null;
			set.phoneOwnership = null;
			fields.push("phone_e164");
		}
		if (fields.length === 0) return false;
		const now = deps.clock.now();
		await tx
			.update(contacts)
			.set({ ...set, updatedAt: now })
			.where(eq(contacts.id, contact.id));
		await recordAudit(tx, {
			actor_type: "system",
			action: "contact_phone_withdrawn",
			entity_type: "contact",
			entity_id: contact.id,
			call_id,
			data: { fields, reason: "card_digits" },
			at: now,
		});
		return true;
	});
}
