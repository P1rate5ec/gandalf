// C3 (ruling R-C3): what the database holds as confirmed for one call, read back after a commit
// the caller said yes to. Only fields stamped verified on this call (at or after the call's start)
// count; no phone number, email, address or amount is returned, only whether one was confirmed.
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import {
	appointments,
	calls,
	contacts,
	jobSites,
	leads,
	productRequests,
	products,
} from "../db/schema.js";
import type { ServiceDeps } from "./deps.js";

export interface ConfirmedState {
	/** The caller's name when it was confirmed on this call (caller-supplied text). */
	name: string | null;
	phone_confirmed: boolean;
	email_confirmed: boolean;
	address_confirmed: boolean;
	/** Upcoming visits this call booked or moved, earliest first (purpose is caller-supplied). */
	visits: { starts_at: Date; purpose: string | null }[];
	/** The call's requests (leads): kind and job type (caller-supplied). */
	requests: { kind: string; job_type: string | null }[];
	/** Product holds requested on this call and not withdrawn: the catalog's product names. */
	holds: string[];
}

const onThisCall = (at: Date | null, started: Date): boolean =>
	at !== null && at.getTime() >= started.getTime();

/** Reads the call's confirmed state; undefined when the call row is missing. */
export async function confirmedStateOfCall(
	deps: ServiceDeps,
	call_id: string,
): Promise<ConfirmedState | undefined> {
	const [call] = await deps.db
		.select({ startedAt: calls.startedAt, contactId: calls.contactId })
		.from(calls)
		.where(eq(calls.id, call_id));
	if (call === undefined) return undefined;
	const started = call.startedAt;
	const state: ConfirmedState = {
		name: null,
		phone_confirmed: false,
		email_confirmed: false,
		address_confirmed: false,
		visits: [],
		requests: [],
		holds: [],
	};
	if (call.contactId !== null) {
		const [contact] = await deps.db
			.select({
				fullName: contacts.fullName,
				nameVerifiedAt: contacts.nameVerifiedAt,
				phoneVerifiedAt: contacts.phoneVerifiedAt,
				phoneRawVerifiedAt: contacts.phoneRawVerifiedAt,
				emailVerifiedAt: contacts.emailVerifiedAt,
			})
			.from(contacts)
			.where(and(eq(contacts.id, call.contactId), isNull(contacts.deletedAt)));
		if (contact !== undefined) {
			if (onThisCall(contact.nameVerifiedAt, started))
				state.name = contact.fullName;
			state.phone_confirmed =
				onThisCall(contact.phoneVerifiedAt, started) ||
				onThisCall(contact.phoneRawVerifiedAt, started);
			state.email_confirmed = onThisCall(contact.emailVerifiedAt, started);
			const sites = await deps.db
				.select({ verifiedAt: jobSites.addressVerifiedAt })
				.from(jobSites)
				.where(eq(jobSites.contactId, call.contactId));
			state.address_confirmed = sites.some((site) =>
				onThisCall(site.verifiedAt, started),
			);
		}
	}
	state.visits = await deps.db
		.select({ starts_at: appointments.startsAt, purpose: appointments.purpose })
		.from(appointments)
		.where(
			and(
				eq(appointments.createdByCallId, call_id),
				eq(appointments.status, "booked"),
				gt(appointments.startsAt, deps.clock.now()),
			),
		)
		.orderBy(asc(appointments.startsAt))
		.limit(5);
	state.requests = await deps.db
		.select({ kind: leads.kind, job_type: leads.jobType })
		.from(leads)
		.where(eq(leads.callId, call_id))
		.orderBy(asc(leads.createdAt));
	const holds = await deps.db
		.select({ name: products.name })
		.from(productRequests)
		.innerJoin(products, eq(products.id, productRequests.productId))
		.where(
			and(
				eq(productRequests.callId, call_id),
				eq(productRequests.kind, "hold"),
				inArray(productRequests.status, [
					"pending_owner_approval",
					"approved",
					"fulfilled",
				]),
			),
		)
		.orderBy(asc(productRequests.createdAt))
		.limit(5);
	state.holds = holds.map((hold) => hold.name);
	return state;
}
