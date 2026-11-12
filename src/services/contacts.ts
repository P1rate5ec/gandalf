import { and, eq, isNull, sql } from "drizzle-orm";
import { calls, contacts, jobSites } from "../db/schema.js";
import type { PreferredContactMethod } from "../domain/contact/index.js";
import type { ActorType } from "../domain/shared/enums.js";
import { recordAudit } from "./audit.js";
import {
	inTransaction,
	lockCall,
	type ServiceDeps,
	ServiceError,
	type Tx,
} from "./deps.js";
import { isContactVerified, refreshCallLinks } from "./intake.js";

type ContactRow = typeof contacts.$inferSelect;

/** Already normalized by the caller (src/domain/contact). */
export interface CallerDetailsInput {
	full_name?: string;
	phone_e164?: string;
	/** Digits kept as given when no country is known; never treated as a verified E.164. */
	phone_raw?: string;
	email?: string;
	address?: string;
	preferred_contact_method?: PreferredContactMethod;
}

export interface SaveDetailsResult {
	contact_id: string;
	created: boolean;
	fields: string[];
	job_site_id?: string;
}

function providedFields(details: CallerDetailsInput): string[] {
	return Object.entries(details)
		.filter(([, value]) => value !== undefined)
		.map(([key]) => key);
}

async function findByPhone(
	tx: Tx,
	phone: string,
): Promise<ContactRow | undefined> {
	const [row] = await tx
		.select()
		.from(contacts)
		.where(and(eq(contacts.phoneE164, phone), isNull(contacts.deletedAt)));
	return row;
}

async function findByEmail(
	tx: Tx,
	email: string,
): Promise<ContactRow | undefined> {
	const [row] = await tx
		.select()
		.from(contacts)
		.where(
			and(
				sql`lower(${contacts.email}) = ${email.toLowerCase()}`,
				isNull(contacts.deletedAt),
			),
		)
		.limit(1);
	return row;
}

async function findById(
	tx: Tx,
	id: string | null,
): Promise<ContactRow | undefined> {
	if (id === null) return undefined;
	const [row] = await tx
		.select()
		.from(contacts)
		.where(and(eq(contacts.id, id), isNull(contacts.deletedAt)));
	return row;
}

/** Dedupe order: phone E.164, then the call's own contact, then email. */
async function resolveContact(
	tx: Tx,
	callContactId: string | null,
	details: CallerDetailsInput,
): Promise<ContactRow | undefined> {
	if (details.phone_e164 !== undefined) {
		const byPhone = await findByPhone(tx, details.phone_e164);
		if (byPhone !== undefined) return byPhone;
	}
	const own = await findById(tx, callContactId);
	if (own !== undefined) return own;
	if (details.email !== undefined) return findByEmail(tx, details.email);
	return undefined;
}

async function upsertJobSite(
	tx: Tx,
	deps: ServiceDeps,
	contact_id: string,
	address: string,
	verified: boolean,
): Promise<string> {
	const now = deps.clock.now();
	const [existing] = await tx
		.select()
		.from(jobSites)
		.where(
			and(
				eq(jobSites.contactId, contact_id),
				eq(jobSites.addressText, address),
			),
		);
	if (existing !== undefined) {
		if (verified && existing.addressVerifiedAt === null) {
			await tx
				.update(jobSites)
				.set({ addressVerifiedAt: now })
				.where(eq(jobSites.id, existing.id));
		}
		return existing.id;
	}
	const id = deps.ids.uuid();
	await tx.insert(jobSites).values({
		id,
		contactId: contact_id,
		addressText: address,
		addressVerifiedAt: verified ? now : null,
		createdAt: now,
	});
	return id;
}

/**
 * Details the caller just confirmed after a read-back. Find-or-create by dedupe key,
 * stamp each provided field as verified now, attach the call, audit (no values).
 */
export async function saveConfirmedCallerDetails(
	deps: ServiceDeps,
	call_id: string,
	details: CallerDetailsInput,
	actor: ActorType = "receptionist",
): Promise<SaveDetailsResult> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, call_id);
		const existing = await resolveContact(tx, call.contact_id, details);
		const set: Partial<typeof contacts.$inferInsert> = { updatedAt: now };
		if (details.full_name !== undefined) {
			set.fullName = details.full_name;
			set.nameVerifiedAt = now;
		}
		if (details.phone_e164 !== undefined) {
			set.phoneE164 = details.phone_e164;
			set.phoneVerifiedAt = now;
		}
		if (details.phone_raw !== undefined) set.phoneRaw = details.phone_raw;
		if (details.email !== undefined) {
			set.email = details.email;
			set.emailVerifiedAt = now;
		}
		if (details.preferred_contact_method !== undefined) {
			set.preferredContactMethod = details.preferred_contact_method;
		}
		let contact_id: string;
		if (existing === undefined) {
			contact_id = txDeps.ids.uuid();
			await tx
				.insert(contacts)
				.values({ id: contact_id, createdAt: now, ...set });
		} else {
			contact_id = existing.id;
			// Never move a verified phone away from its owner by confirming a different one.
			if (
				details.phone_e164 !== undefined &&
				existing.phoneE164 !== null &&
				existing.phoneE164 !== details.phone_e164 &&
				existing.phoneVerifiedAt !== null
			) {
				const owner = await findByPhone(tx, details.phone_e164);
				if (owner !== undefined && owner.id !== existing.id) {
					throw new ServiceError(
						"saveConfirmedCallerDetails",
						"phone belongs to another contact",
					);
				}
			}
			await tx.update(contacts).set(set).where(eq(contacts.id, contact_id));
			if (
				details.full_name !== undefined &&
				existing.fullName !== null &&
				existing.fullName !== details.full_name
			) {
				await recordAudit(tx, {
					actor_type: actor,
					action: "contact_name_changed",
					entity_type: "contact",
					entity_id: contact_id,
					call_id,
					data: { previously_verified: existing.nameVerifiedAt !== null },
					at: now,
				});
			}
		}
		let job_site_id: string | undefined;
		if (details.address !== undefined) {
			job_site_id = await upsertJobSite(
				tx,
				txDeps,
				contact_id,
				details.address,
				true,
			);
		}
		await tx
			.update(calls)
			.set({ contactId: contact_id })
			.where(eq(calls.id, call_id));
		await refreshCallLinks(tx, call_id);
		const fields = providedFields(details);
		await recordAudit(tx, {
			actor_type: actor,
			action: "contact_details_confirmed",
			entity_type: "contact",
			entity_id: contact_id,
			call_id,
			data: { fields, created: existing === undefined },
			at: now,
		});
		const result: SaveDetailsResult = {
			contact_id,
			created: existing === undefined,
			fields,
		};
		if (job_site_id !== undefined) result.job_site_id = job_site_id;
		return result;
	});
}

/**
 * Call-end persistence of details never confirmed: stored without verified
 * timestamps and never over a verified field. On a contact that is not this
 * call's own, only empty fields are filled.
 */
export async function saveUnverifiedCallerDetails(
	deps: ServiceDeps,
	call_id: string,
	details: CallerDetailsInput,
	actor: ActorType = "system",
): Promise<SaveDetailsResult | undefined> {
	if (providedFields(details).length === 0) return undefined;
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, call_id);
		const existing = await resolveContact(tx, call.contact_id, details);
		const isOwn = existing !== undefined && existing.id === call.contact_id;
		const writable = (current: unknown, verifiedAt: Date | null) =>
			verifiedAt === null &&
			(isOwn || current === null || current === undefined);
		const set: Partial<typeof contacts.$inferInsert> = { updatedAt: now };
		if (
			details.full_name !== undefined &&
			writable(existing?.fullName ?? null, existing?.nameVerifiedAt ?? null)
		) {
			set.fullName = details.full_name;
		}
		if (
			details.phone_e164 !== undefined &&
			writable(
				existing?.phoneE164 ?? null,
				existing?.phoneVerifiedAt ?? null,
			) &&
			(await findByPhone(tx, details.phone_e164)) === undefined
		) {
			set.phoneE164 = details.phone_e164;
		}
		if (
			details.phone_raw !== undefined &&
			(isOwn || (existing?.phoneRaw ?? null) === null)
		) {
			set.phoneRaw = details.phone_raw;
		}
		if (
			details.email !== undefined &&
			writable(existing?.email ?? null, existing?.emailVerifiedAt ?? null)
		) {
			set.email = details.email;
		}
		if (
			details.preferred_contact_method !== undefined &&
			(existing?.preferredContactMethod ?? null) === null
		) {
			set.preferredContactMethod = details.preferred_contact_method;
		}
		let contact_id: string;
		if (existing === undefined) {
			contact_id = txDeps.ids.uuid();
			await tx
				.insert(contacts)
				.values({ id: contact_id, createdAt: now, ...set });
		} else {
			contact_id = existing.id;
			await tx.update(contacts).set(set).where(eq(contacts.id, contact_id));
		}
		let job_site_id: string | undefined;
		if (details.address !== undefined) {
			job_site_id = await upsertJobSite(
				tx,
				txDeps,
				contact_id,
				details.address,
				false,
			);
		}
		if (call.contact_id === null) {
			await tx
				.update(calls)
				.set({ contactId: contact_id })
				.where(eq(calls.id, call_id));
		}
		await refreshCallLinks(tx, call_id);
		const fields = providedFields(details);
		await recordAudit(tx, {
			actor_type: actor,
			action: "contact_details_saved_unverified",
			entity_type: "contact",
			entity_id: contact_id,
			call_id,
			data: { fields, created: existing === undefined },
			at: now,
		});
		const result: SaveDetailsResult = {
			contact_id,
			created: existing === undefined,
			fields,
		};
		if (job_site_id !== undefined) result.job_site_id = job_site_id;
		return result;
	});
}

export interface ConfirmedContact {
	contact_id: string;
	is_verified: boolean;
	phone_e164: string | null;
	email: string | null;
}

/**
 * The contact this call has itself confirmed (a verified phone or email), or
 * undefined. This is the only contact a public tool may act for.
 */
export async function getConfirmedContactForCall(
	deps: ServiceDeps,
	call_id: string,
): Promise<ConfirmedContact | undefined> {
	const [row] = await deps.db
		.select({ contact: contacts })
		.from(calls)
		.innerJoin(contacts, eq(contacts.id, calls.contactId))
		.where(and(eq(calls.id, call_id), isNull(contacts.deletedAt)));
	const contact = row?.contact;
	if (contact === undefined) return undefined;
	const phone = contact.phoneVerifiedAt !== null ? contact.phoneE164 : null;
	const email = contact.emailVerifiedAt !== null ? contact.email : null;
	if (phone === null && email === null) return undefined;
	return {
		contact_id: contact.id,
		is_verified: isContactVerified(contact),
		phone_e164: phone,
		email,
	};
}
