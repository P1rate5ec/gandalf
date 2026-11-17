import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { calls, contacts, jobSites } from "../db/schema.js";
import type { PreferredContactMethod } from "../domain/contact/index.js";
import type { ActorType, PhoneOwnership } from "../domain/shared/enums.js";
import { recordAudit } from "./audit.js";
import { callerIdOrNull } from "./caller_id.js";
import { inTransaction, lockCall, type ServiceDeps, type Tx } from "./deps.js";
import {
	isContactVerified,
	refreshCallLinks,
	upsertTaskForCall,
} from "./intake.js";

type ContactRow = typeof contacts.$inferSelect;
type ContactSet = Partial<typeof contacts.$inferInsert>;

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
	/** Possible-duplicate review tasks raised (ids only). */
	duplicate_task_ids?: string[];
}

/*
 * Identity binding (R-06/R-16 supersession, security C-1 and H-1).
 *
 * The contact a call writes to is decided ONLY by the call itself, never by what the
 * caller says:
 *   1. the call's own contact (one this call created or attached), else
 *   2. an existing contact whose phone_e164 equals the call's stored, valid E.164
 *      caller ID and whose phone_ownership is 'caller_id' (attach), else
 *   3. a NEW contact.
 * A phone number or email the caller merely states never selects, merges into or
 * overwrites another contact. When it matches another contact, that contact is left
 * untouched, the number is kept on this call's contact in phone_raw only, and a
 * `review_unverified` possible-duplicate task (ids only) is raised for the owner.
 *
 * phone_ownership records how phone_e164 became known: 'caller_id' when it equals the
 * line the call came from, 'stated' otherwise. phone_verified_at keeps its meaning:
 * read back and confirmed by the caller. Self-service (appointment_changes.ts) only
 * trusts 'caller_id' numbers.
 *
 * One exception moves data off another contact: when the line owner calls (caller ID
 * valid) and confirms their own number, but another contact holds that number only as
 * 'stated', the stated number is moved to that contact's phone_raw (nothing else on it
 * changes) so the line owner can hold it; a possible-duplicate task is raised.
 *
 * Round 5 (GR-1, OP-30): each phone field has its own confirmation. phone_verified_at is the
 * E.164 number's; phone_raw_verified_at (migration 0006) is the raw number's, stamped by a
 * confirmed save that writes the raw number (given as raw, or an E.164 number kept as raw) and
 * cleared whenever an unconfirmed raw number is written. An unverified save never replaces a
 * confirmed raw number, as it never replaces a confirmed E.164 one. The marker always moves
 * with its value (the line-owner move carries the moved number's confirmation).
 */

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

async function findOtherByEmail(
	tx: Tx,
	email: string,
	self: string | undefined,
): Promise<ContactRow | undefined> {
	const [row] = await tx
		.select()
		.from(contacts)
		.where(
			and(
				sql`lower(${contacts.email}) = ${email.toLowerCase()}`,
				isNull(contacts.deletedAt),
				...(self === undefined ? [] : [ne(contacts.id, self)]),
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

/** The only contact this call may write to (rules 1 and 2), or undefined (create, rule 3). */
export async function resolveCallContact(
	tx: Tx,
	call: { contact_id: string | null; from_e164: string | null },
): Promise<ContactRow | undefined> {
	const own = await findById(tx, call.contact_id);
	if (own !== undefined) return own;
	const callerId = callerIdOrNull(call.from_e164);
	if (callerId === null) return undefined;
	const line = await findByPhone(tx, callerId);
	return line?.phoneOwnership === "caller_id" ? line : undefined;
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

type DuplicateMatch = "phone" | "email";

interface PhonePlan {
	/** Columns for this call's contact. */
	set: ContactSet;
	/** Another contact whose stated number moves to its phone_raw (line owner calling). */
	moveFrom?: ContactRow;
	duplicateOf?: { contact: ContactRow; match: DuplicateMatch };
}

/**
 * Where a stated E.164 number may go on this call's contact. Never touches another
 * contact except the documented line-owner move of a merely stated number.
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
	const owner = await findByPhone(tx, phone);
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
	if (ownership === "caller_id" && owner.phoneOwnership !== "caller_id") {
		return {
			set: take,
			moveFrom: owner,
			duplicateOf: { contact: owner, match: "phone" },
		};
	}
	return { set: asRaw, duplicateOf: { contact: owner, match: "phone" } };
}

async function raiseDuplicateTask(
	deps: ServiceDeps,
	call_id: string,
	contact_id: string,
	other_id: string,
	match: DuplicateMatch,
): Promise<string> {
	const task = await upsertTaskForCall(deps, call_id, {
		kind: "review_unverified",
		title: `Possible duplicate contact (${match})`,
		body: `Contact ${contact_id} may be the same person as contact ${other_id} (same ${match}). Neither record was merged; review both.`,
		contact_id,
		match: "kind_and_title",
		actor: "system",
	});
	await recordAudit(deps.db, {
		actor_type: "system",
		action: "contact_possible_duplicate",
		entity_type: "contact",
		entity_id: contact_id,
		call_id,
		data: { other_contact_id: other_id, match, task_id: task.task_id },
		at: deps.clock.now(),
	});
	return task.task_id;
}

interface WriteOptions {
	/** Confirmed after a read-back: stamp verified timestamps. */
	verified: boolean;
	actor: ActorType;
	audit_action: string;
}

/** Field names whose stored value would change (no values). */
function changedFields(existing: ContactRow, set: ContactSet): string[] {
	const names: [keyof ContactSet, keyof ContactRow, string][] = [
		["fullName", "fullName", "full_name"],
		["email", "email", "email"],
		["phoneE164", "phoneE164", "phone_e164"],
		["phoneRaw", "phoneRaw", "phone_raw"],
		[
			"preferredContactMethod",
			"preferredContactMethod",
			"preferred_contact_method",
		],
	];
	return names
		.filter(
			([key, column]) =>
				set[key] !== undefined &&
				existing[column] !== null &&
				existing[column] !== set[key],
		)
		.map(([, , name]) => name);
}

async function writeCallerDetails(
	deps: ServiceDeps,
	call_id: string,
	details: CallerDetailsInput,
	options: WriteOptions,
): Promise<SaveDetailsResult> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, call_id);
		const callerId = callerIdOrNull(call.from_e164);
		const existing = await resolveCallContact(tx, call);
		const verifiedAt = options.verified ? now : null;
		// Unconfirmed values never overwrite a value that was confirmed.
		const writable = (verified: Date | null | undefined) =>
			options.verified || verified === null || verified === undefined;
		const set: ContactSet = { updatedAt: now };
		// GR-1: the raw number and its confirmation are written together, never over a confirmed one.
		const setRaw = (raw: string) => {
			if (!writable(existing?.phoneRawVerifiedAt)) return;
			set.phoneRaw = raw;
			set.phoneRawVerifiedAt = verifiedAt;
		};
		if (details.full_name !== undefined && writable(existing?.nameVerifiedAt)) {
			set.fullName = details.full_name;
			if (verifiedAt !== null) set.nameVerifiedAt = verifiedAt;
		}
		let phonePlan: PhonePlan | undefined;
		if (
			details.phone_e164 !== undefined &&
			writable(existing?.phoneVerifiedAt)
		) {
			phonePlan = await planPhone(
				tx,
				existing,
				details.phone_e164,
				callerId,
				verifiedAt,
			);
			const { phoneRaw: keptAsRaw, ...planned } = phonePlan.set;
			Object.assign(set, planned);
			if (typeof keptAsRaw === "string") setRaw(keptAsRaw);
		}
		if (details.phone_raw !== undefined) setRaw(details.phone_raw);
		let emailDuplicate: ContactRow | undefined;
		if (details.email !== undefined && writable(existing?.emailVerifiedAt)) {
			set.email = details.email;
			if (verifiedAt !== null) set.emailVerifiedAt = verifiedAt;
			emailDuplicate = await findOtherByEmail(tx, details.email, existing?.id);
		}
		if (
			details.preferred_contact_method !== undefined &&
			(options.verified || (existing?.preferredContactMethod ?? null) === null)
		) {
			set.preferredContactMethod = details.preferred_contact_method;
		}
		if (phonePlan?.moveFrom !== undefined) {
			const from = phonePlan.moveFrom;
			await tx
				.update(contacts)
				.set({
					phoneE164: null,
					phoneOwnership: null,
					phoneVerifiedAt: null,
					phoneRaw: from.phoneRaw ?? from.phoneE164,
					// The raw number keeps its own confirmation, or takes the moved number's.
					phoneRawVerifiedAt:
						from.phoneRaw !== null
							? from.phoneRawVerifiedAt
							: from.phoneVerifiedAt,
					updatedAt: now,
				})
				.where(eq(contacts.id, from.id));
			await recordAudit(tx, {
				actor_type: "system",
				action: "contact_stated_phone_released",
				entity_type: "contact",
				entity_id: from.id,
				call_id,
				data: { reason: "line_owner_confirmed" },
				at: now,
			});
		}
		let contact_id: string;
		if (existing === undefined) {
			contact_id = txDeps.ids.uuid();
			await tx
				.insert(contacts)
				.values({ id: contact_id, createdAt: now, ...set });
		} else {
			contact_id = existing.id;
			const changed = changedFields(existing, set);
			await tx.update(contacts).set(set).where(eq(contacts.id, contact_id));
			if (changed.length > 0) {
				await recordAudit(tx, {
					actor_type: options.actor,
					action: "contact_fields_changed",
					entity_type: "contact",
					entity_id: contact_id,
					call_id,
					// Field NAMES only (old -> new values are never written to the audit trail).
					data: { fields: changed, confirmed: options.verified },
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
				options.verified,
			);
		}
		if (call.contact_id !== contact_id) {
			await tx
				.update(calls)
				.set({ contactId: contact_id })
				.where(eq(calls.id, call_id));
		}
		await refreshCallLinks(tx, call_id);
		const duplicate_task_ids: string[] = [];
		if (phonePlan?.duplicateOf !== undefined) {
			duplicate_task_ids.push(
				await raiseDuplicateTask(
					txDeps,
					call_id,
					contact_id,
					phonePlan.duplicateOf.contact.id,
					"phone",
				),
			);
		}
		if (emailDuplicate !== undefined) {
			duplicate_task_ids.push(
				await raiseDuplicateTask(
					txDeps,
					call_id,
					contact_id,
					emailDuplicate.id,
					"email",
				),
			);
		}
		const fields = providedFields(details);
		await recordAudit(tx, {
			actor_type: options.actor,
			action: options.audit_action,
			entity_type: "contact",
			entity_id: contact_id,
			call_id,
			data: {
				fields,
				created: existing === undefined,
				...(set.phoneOwnership !== undefined && set.phoneOwnership !== null
					? { phone_ownership: set.phoneOwnership }
					: {}),
			},
			at: now,
		});
		const result: SaveDetailsResult = {
			contact_id,
			created: existing === undefined,
			fields,
		};
		if (job_site_id !== undefined) result.job_site_id = job_site_id;
		if (duplicate_task_ids.length > 0)
			result.duplicate_task_ids = duplicate_task_ids;
		return result;
	});
}

/**
 * Details the caller just confirmed after a read-back, written to this call's own
 * contact only (see the identity-binding rule above), stamped verified, audited
 * with field names only.
 */
export async function saveConfirmedCallerDetails(
	deps: ServiceDeps,
	call_id: string,
	details: CallerDetailsInput,
	actor: ActorType = "receptionist",
): Promise<SaveDetailsResult> {
	return writeCallerDetails(deps, call_id, details, {
		verified: true,
		actor,
		audit_action: "contact_details_confirmed",
	});
}

/**
 * Call-end (or spool replay) persistence of details never confirmed: stored without
 * verified timestamps, never over a verified field, and under the same identity
 * binding as confirmed details (never another caller's contact).
 */
export async function saveUnverifiedCallerDetails(
	deps: ServiceDeps,
	call_id: string,
	details: CallerDetailsInput,
	actor: ActorType = "system",
): Promise<SaveDetailsResult | undefined> {
	if (providedFields(details).length === 0) return undefined;
	return writeCallerDetails(deps, call_id, details, {
		verified: false,
		actor,
		audit_action: "contact_details_saved_unverified",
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
