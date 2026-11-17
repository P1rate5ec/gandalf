import { eq } from "drizzle-orm";
import { contacts } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "./deps.js";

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
 */

/** A stored number made from `run`: the same digits, or a country code in front of them. */
function madeFrom(stored: string, run: string): boolean {
	const digits = stored.replace(/\D/g, "");
	return digits === run || (run.length >= 7 && digits.endsWith(run));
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
		const fields: string[] = [];
		const set: Partial<typeof contacts.$inferInsert> = {};
		if (matches(contact.phoneRaw)) {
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
