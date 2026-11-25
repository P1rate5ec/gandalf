import { and, asc, eq, ne } from "drizzle-orm";
import { contacts, suppliers } from "../../db/schema.js";
import { normalizePhone } from "../../domain/contact/phone.js";
import { textProblem } from "../../domain/office/price_book_csv.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";

/** Who the business buys from. Only the owner adds or changes one. */

export interface Supplier {
	readonly id: string;
	readonly name: string;
	readonly contact_id: string | null;
	readonly phone: string | null;
	readonly email: string | null;
	readonly notes: string | null;
	readonly active: boolean;
	readonly is_seeded: boolean;
}

const view = (row: typeof suppliers.$inferSelect): Supplier => ({
	id: row.id,
	name: row.name,
	contact_id: row.contactId,
	phone: row.phoneE164,
	email: row.email,
	notes: row.notes,
	active: row.isActive,
	is_seeded: row.isSeeded,
});

export async function listSuppliers(deps: ServiceDeps): Promise<Supplier[]> {
	const rows = await deps.db
		.select()
		.from(suppliers)
		.orderBy(asc(suppliers.name))
		.limit(500);
	return rows.map(view);
}

export async function getSupplier(
	deps: ServiceDeps,
	id: string,
): Promise<Supplier | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(suppliers)
		.where(eq(suppliers.id, id));
	return row === undefined ? undefined : view(row);
}

export async function saveSupplier(
	deps: ServiceDeps,
	input: {
		/** "" for a new one. */
		supplier_id: string;
		name: string;
		contact_id: string;
		phone: string;
		email: string;
		notes: string;
		active: boolean;
	},
): Promise<OwnerResult<{ supplier_id: string }>> {
	const problem =
		textProblem("name", input.name, 120) ??
		(input.notes === "" ? undefined : textProblem("notes", input.notes, 500));
	if (problem !== undefined) return refuse("invalid_input", `${problem}.`);
	const name = input.name.trim();
	const phone =
		input.phone.trim() === ""
			? null
			: normalizePhone(input.phone, deps.config.locale.default_country ?? null);
	if (phone !== null && !phone.ok)
		return refuse("invalid_input", "That is not a full phone number.");
	const email = input.email.trim() === "" ? null : input.email.trim();
	if (email !== null && !/^[^\s@<>"']{1,64}@[^\s@<>"']{3,190}$/.test(email))
		return refuse("invalid_input", "That is not an email address.");
	if (input.contact_id !== "" && !isUuid(input.contact_id))
		return refuse("not_found", "There is no such contact.");
	if (input.supplier_id !== "" && !isUuid(input.supplier_id))
		return refuse("not_found", "There is no such supplier.");
	const at = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		if (input.contact_id !== "") {
			const [contact] = await tx
				.select({ deletedAt: contacts.deletedAt })
				.from(contacts)
				.where(eq(contacts.id, input.contact_id))
				.for("share");
			if (contact === undefined || contact.deletedAt !== null)
				return refuse("not_found", "There is no such contact.");
		}
		const [taken] = await tx
			.select({ id: suppliers.id })
			.from(suppliers)
			.where(
				and(
					eq(suppliers.name, name),
					input.supplier_id === ""
						? undefined
						: ne(suppliers.id, input.supplier_id),
				),
			);
		if (taken !== undefined)
			return refuse("not_allowed", "There is already a supplier of that name.");
		const values = {
			name,
			contactId: input.contact_id === "" ? null : input.contact_id,
			phoneE164: phone === null ? null : phone.value.e164,
			email,
			notes: input.notes.trim() === "" ? null : input.notes.trim(),
			isActive: input.active,
			updatedAt: at,
		};
		const [row] =
			input.supplier_id === ""
				? await tx
						.insert(suppliers)
						.values({ id: txDeps.ids.uuid(), createdAt: at, ...values })
						.returning({ id: suppliers.id })
				: await tx
						.update(suppliers)
						.set(values)
						.where(eq(suppliers.id, input.supplier_id))
						.returning({ id: suppliers.id });
		if (row === undefined)
			return refuse("not_found", "There is no such supplier.");
		await auditOwner(tx, deps, "supplier_saved", "supplier", row.id, {
			new: input.supplier_id === "",
		});
		return done({ supplier_id: row.id });
	});
}
