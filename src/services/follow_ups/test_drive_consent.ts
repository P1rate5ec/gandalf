import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { appointments, contacts, messageConsents } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";
import { DAY_MS } from "./drafts.js";
import {
	FICTIONAL_WORDING,
	isAbout,
	recordedForVisit,
} from "./fictional_consent.js";
import { recordConsent } from "./owner_consent.js";
import { must } from "./scenario_seed.js";

/*
 * The test drive only (due_control.ts, over the test drive's own database): a made-up consent
 * for one visit, so a reminder of a visit booked on a call can be tried. Whether a caller's
 * spoken yes may be recorded as consent is not decided (D-029, Q-21, Q-36): nothing asks for it
 * on a call, and the real record stays the owner's alone (E-23).
 */

const SHOWN = 30;

export interface ComingVisit {
	readonly id: string;
	readonly who: string;
	readonly starts_at: Date;
	/** "none": a consent can be recorded; "recorded": one covers it; "no_address": nobody to write to. */
	readonly consent: "none" | "recorded" | "no_address";
}

const SERVICE = ["service", "marketing"];

function comingRows(deps: ServiceDeps) {
	return deps.db
		.select({ visit: appointments, contact: contacts })
		.from(appointments)
		.innerJoin(contacts, eq(contacts.id, appointments.contactId))
		.where(
			and(
				eq(appointments.status, "booked"),
				gt(appointments.startsAt, deps.clock.now()),
			),
		)
		.orderBy(asc(appointments.startsAt))
		.limit(SHOWN);
}

export async function comingVisits(deps: ServiceDeps): Promise<ComingVisit[]> {
	const rows = await comingRows(deps);
	if (rows.length === 0) return [];
	const given = await deps.db
		.select()
		.from(messageConsents)
		.where(
			inArray(
				messageConsents.contactId,
				rows.map((row) => row.contact.id),
			),
		);
	const now = deps.clock.now().getTime();
	return rows.map(({ visit, contact }) => ({
		id: visit.id,
		who: contact.fullName ?? "no name",
		starts_at: visit.startsAt,
		consent:
			contact.phoneE164 === null && contact.email === null
				? "no_address"
				: given.some(
							(c) =>
								c.contactId === contact.id &&
								isAbout(c, visit.id) &&
								c.status === "given" &&
								SERVICE.includes(c.purpose) &&
								c.revokedAt === null &&
								(c.expiresAt === null || c.expiresAt.getTime() > now),
						)
					? "recorded"
					: "none",
	}));
}

/** Made up, for messages about this visit's time only: it ends a day after the visit. */
export async function recordFictionalConsent(
	deps: ServiceDeps,
	visitId: string,
): Promise<boolean> {
	const row = (await comingRows(deps)).find((r) => r.visit.id === visitId);
	if (row === undefined) return false;
	const { contact, visit } = row;
	if (contact.phoneE164 === null && contact.email === null) return false;
	await must(
		recordConsent(
			deps,
			{
				contact_id: contact.id,
				channel: contact.phoneE164 === null ? "email" : "sms",
				purpose: "service",
				status: "given",
				source: "call",
				wording_version: FICTIONAL_WORDING,
				expires_at: new Date(visit.endsAt.getTime() + DAY_MS),
			},
			recordedForVisit(visit.id),
		),
	);
	return true;
}
