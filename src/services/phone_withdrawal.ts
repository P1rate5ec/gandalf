import { eq } from "drizzle-orm";
import type { SpoolRecord } from "../adapters/spool/port.js";
import { contacts } from "../db/schema.js";
import { isMadeOfCard } from "../domain/safety/index.js";
import { recordAudit } from "./audit.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "./deps.js";
import { noteWithdrawnPhone } from "./withdrawn_phone_note.js";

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
 * Round 5 (GR-1, OP-30), per field: a confirmed number is never withdrawn (the E.164 number by
 * `phone_verified_at`, the raw number by `phone_raw_verified_at`, migration 0006), and an
 * unverified one made of the digits is always withdrawn, whatever else the contact holds. An
 * unverified save never replaces a confirmed number (contacts.ts), so a confirmed number stays
 * confirmed until a confirmed save changes it (round 4's contact-wide "ever confirmed" check is
 * removed: it kept card digits saved after any confirmation).
 *
 * HR-4: a withdrawal is named in the call's open callback tasks (withdrawn_phone_note.ts).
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

/**
 * Removes the call's unverified phone made from one of `digits`, or from a piece of one of `cards`
 * (a whole card's digits: the number may be cut short or hold a country code); true when one was
 * removed.
 */
export async function withdrawCallPhone(
	deps: ServiceDeps,
	call_id: string,
	digits: readonly string[],
	cards: readonly string[] = [],
): Promise<boolean> {
	const runs = digits.filter((d) => d.length > 0);
	if (!isUuid(call_id) || (runs.length === 0 && cards.length === 0))
		return false;
	return inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, call_id);
		if (call.contact_id === null) return false;
		// H1R-1's rule: decided on the row it writes (the call, then its contact, row-locked), so a
		// line-owner move committed meanwhile (a confirmed raw number) is seen, never withdrawn.
		const [contact] = await tx
			.select()
			.from(contacts)
			.where(eq(contacts.id, call.contact_id))
			.for("update");
		if (contact === undefined || contact.deletedAt !== null) return false;
		const matches = (value: string | null) =>
			value !== null &&
			(runs.some((run) => madeFrom(value, run)) || isMadeOfCard(value, cards));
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
			contact.phoneRawVerifiedAt === null &&
			!isLine(contact.phoneRaw)
		) {
			set.phoneRaw = null;
			set.phoneRawVerifiedAt = null;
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
		// HR-4: the callback task says a number was withdrawn (fixed words, no digits).
		await noteWithdrawnPhone(txDeps, call_id, { replaceUnreadable: false });
		return true;
	});
}

/**
 * OR-1, after a spool record's turns are merged (inside the import's transaction): a saved phone
 * made of digits that the redaction of a row named by its id masked is withdrawn (it was a
 * card's; withdrawCallPhone keeps a confirmed one). HR-4: a record whose session withdrew its
 * number says so in the callback task; when it holds no phone any more, the import's earlier
 * "could not be read" line was that number and is replaced.
 */
export async function withdrawAfterReplay(
	deps: ServiceDeps,
	call_id: string,
	masked_digits: readonly string[],
	record: SpoolRecord,
): Promise<void> {
	if (masked_digits.length > 0)
		await withdrawCallPhone(deps, call_id, masked_digits);
	if (record.phone_withdrawn === true)
		await noteWithdrawnPhone(deps, call_id, {
			replaceUnreadable: record.captured.phone === undefined,
		});
}
