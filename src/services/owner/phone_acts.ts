import { and, eq, isNull } from "drizzle-orm";
import { contacts } from "../../db/schema.js";
import { redactCardNumbers } from "../../domain/safety/index.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";

/*
 * OWNER ONLY. What the owner changes from his phone that no existing service changes: a contact's
 * name and notes. A name he writes is his word, not the caller's read-back, so its verification
 * mark is cleared (the receptionist then treats it as unconfirmed). A card number is refused.
 */

export type EditError = { code: "not_found" | "bad_words" | "nothing" };

const words = (text: string, max: number): string | null | undefined => {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused
	if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) return undefined;
	const trimmed = text.trim();
	if (trimmed.length > max) return undefined;
	if (redactCardNumbers(trimmed).redactions > 0) return undefined;
	return trimmed === "" ? null : trimmed;
};

export function editContact(
	deps: ServiceDeps,
	input: { contact_id: string; name?: string; notes?: string },
): Promise<Result<{ contact_id: string; fields: string[] }, EditError>> {
	return inTransaction(deps, async (tx) => {
		if (!isUuid(input.contact_id)) return err({ code: "not_found" as const });
		const set: Partial<typeof contacts.$inferInsert> = {};
		if (input.name !== undefined) {
			const name = words(input.name, 120);
			if (name === undefined) return err({ code: "bad_words" as const });
			set.fullName = name;
			set.nameVerifiedAt = null;
		}
		if (input.notes !== undefined) {
			const notes = words(input.notes, 4000);
			if (notes === undefined) return err({ code: "bad_words" as const });
			set.notes = notes;
		}
		const fields = Object.keys(set).filter((k) => k !== "nameVerifiedAt");
		if (fields.length === 0) return err({ code: "nothing" as const });
		const now = deps.clock.now();
		const rows = await tx
			.update(contacts)
			.set({ ...set, updatedAt: now })
			.where(and(eq(contacts.id, input.contact_id), isNull(contacts.deletedAt)))
			.returning({ id: contacts.id });
		if (rows.length === 0) return err({ code: "not_found" as const });
		await recordAudit(tx, {
			actor_type: "owner",
			action: "contact_edited",
			entity_type: "contact",
			entity_id: input.contact_id,
			data: { fields: fields.map((f) => (f === "fullName" ? "full_name" : f)) },
			at: now,
		});
		return ok({ contact_id: input.contact_id, fields });
	});
}
