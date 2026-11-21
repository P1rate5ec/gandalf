import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { calls, contacts, pendingActions } from "../db/schema.js";
import { normalizeEmail } from "../domain/contact/index.js";
import { callerIdOrNull } from "./caller_id.js";
import { isUuid, type ServiceDeps } from "./deps.js";
import { DETAILS, detailsSchema } from "./settle_details.js";

// Wave 3 task 4 (K-08; design 5.5): "confirmed on this call". What a call may book, hold or have
// sent is decided only by the `save_caller_details` actions that this call itself confirmed.
// Nothing here reads caller ID, a contact's stored values or a contact's verified marks; the
// contact row is joined only for its id and to refuse a deleted or erased one.

/** The details a caller agreed to on one call. Optional strings, never null. */
export interface CallConfirmedDetails {
	/** `calls.contact_id` of this call; the contact is not deleted. */
	contact_id: string;
	name?: string;
	phone_e164?: string;
	email?: string;
	/** The latest `resolved_at` among the call's usable confirmed details actions. */
	confirmed_at: Date;
}

/**
 * The newest confirmed details actions of one call that are read. A call that confirmed more
 * than this many times loses the oldest, which can only take a field away (fail closed).
 */
const MAX_ACTIONS = 50;

const filled = (value: string | undefined): value is string =>
	value !== undefined && value !== "";

/**
 * T4-6: a stored payload's shape is not trusted beyond the strict schema. A phone counts only
 * when the repository's own E.164 check gives it back unchanged, an email only when the email
 * normaliser does. Anything else is treated as absent; no message is queued to an unchecked string.
 */
const reachablePhone = (value: string | undefined): value is string =>
	filled(value) && callerIdOrNull(value) === value;

function reachableEmail(value: string | undefined): value is string {
	if (!filled(value)) return false;
	const normalized = normalizeEmail(value);
	return normalized.ok && normalized.value === value;
}

/**
 * What this call confirmed about its caller, or undefined when the call confirmed no way to
 * reach them (a phone in E.164 or an email; a name alone or a raw number is not one), or when
 * the call's contact is missing, deleted or erased.
 *
 * One read of at most MAX_ACTIONS rows: this call's actions with the details tool and status
 * `confirmed`. They are merged oldest `resolved_at` first, ties by `id`; a later field replaces
 * an earlier one and an absent field erases nothing. A payload the details schema refuses is
 * skipped whole; a phone or an email that fails its own check is skipped alone (T4-6).
 */
export async function getConfirmedDetailsForCall(
	deps: ServiceDeps,
	call_id: string,
): Promise<CallConfirmedDetails | undefined> {
	if (!isUuid(call_id)) return undefined;
	const newestFirst = await deps.db
		.select({
			contact_id: contacts.id,
			payload: pendingActions.payload,
			resolved_at: pendingActions.resolvedAt,
		})
		.from(pendingActions)
		.innerJoin(calls, eq(calls.id, pendingActions.callId))
		.innerJoin(contacts, eq(contacts.id, calls.contactId))
		.where(
			and(
				eq(pendingActions.callId, call_id),
				eq(pendingActions.toolName, DETAILS),
				eq(pendingActions.status, "confirmed"),
				isNotNull(pendingActions.resolvedAt),
				isNull(contacts.deletedAt),
			),
		)
		.orderBy(desc(pendingActions.resolvedAt), desc(pendingActions.id))
		.limit(MAX_ACTIONS);

	let contact_id: string | undefined;
	let name: string | undefined;
	let phone_e164: string | undefined;
	let email: string | undefined;
	let confirmed_at: Date | undefined;
	// Oldest first, so that a later confirmation replaces an earlier one.
	for (const row of newestFirst.reverse()) {
		if (row.resolved_at === null) continue;
		const parsed = detailsSchema.safeParse(row.payload);
		if (!parsed.success) continue;
		contact_id = row.contact_id;
		if (filled(parsed.data.full_name)) name = parsed.data.full_name;
		if (reachablePhone(parsed.data.phone_e164))
			phone_e164 = parsed.data.phone_e164;
		if (reachableEmail(parsed.data.email)) email = parsed.data.email;
		confirmed_at = row.resolved_at;
	}
	if (contact_id === undefined || confirmed_at === undefined) return undefined;
	if (phone_e164 === undefined && email === undefined) return undefined;
	return {
		contact_id,
		...(name !== undefined ? { name } : {}),
		...(phone_e164 !== undefined ? { phone_e164 } : {}),
		...(email !== undefined ? { email } : {}),
		confirmed_at,
	};
}
