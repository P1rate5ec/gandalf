import { and, desc, eq, inArray } from "drizzle-orm";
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
 * Round 3 (ER-2, OP-23): the same guards hold for the raw number. A raw number is confirmed when
 * the latest details save of the contact that wrote it (its audit names `phone_raw` or
 * `phone_e164`, which planPhone may keep as raw) is `contact_details_confirmed`: the existing
 * audit trail is the marker, no column is added. A raw number equal to the call's caller ID is
 * the line's own and is never touched either.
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

const DETAILS_SAVES = [
	"contact_details_confirmed",
	"contact_details_saved_unverified",
];
const PHONE_FIELDS = new Set(["phone_raw", "phone_e164"]);

/** True when the latest details save that wrote the contact's phone was a confirmed one. */
async function rawConfirmed(tx: Tx, contact_id: string): Promise<boolean> {
	const saves = await tx
		.select({ action: auditEvents.action, data: auditEvents.data })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.entityType, "contact"),
				eq(auditEvents.entityId, contact_id),
				inArray(auditEvents.action, DETAILS_SAVES),
			),
		)
		.orderBy(desc(auditEvents.id));
	for (const save of saves) {
		const fields = (save.data as { fields?: unknown } | null)?.fields;
		if (!Array.isArray(fields)) continue;
		if (fields.some((f) => typeof f === "string" && PHONE_FIELDS.has(f)))
			return save.action === "contact_details_confirmed";
	}
	return false;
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
			!isLine(contact.phoneRaw) &&
			!(await rawConfirmed(tx, contact.id))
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
