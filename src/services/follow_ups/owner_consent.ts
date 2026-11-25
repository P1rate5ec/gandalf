import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
	complaints,
	contacts,
	contactTimezones,
	followUpOwnerEvents,
	inboundMessages,
	messageConsents,
	messageOptOuts,
} from "../../db/schema.js";
import { normaliseAddress } from "../../domain/automations/engine/claim_normalise.js";
import { isTimeZone } from "../../domain/automations/run/settings.js";
import { inTransaction, isUuid, type ServiceDeps, type Tx } from "../deps.js";
import { cancelQueued } from "./inbound_messages.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
} from "./owner_common.js";

/*
 * What the owner records about a person: consent (E-18, E-23: only here), opt-outs, the
 * clearing of an uncertain STOP, complaints, a time zone, a decline. Addresses come from
 * the contact record, never from a form, so an owner cannot consent for a number not on it.
 */

async function contactRow(tx: Tx, id: string) {
	if (!isUuid(id)) return undefined;
	const [row] = await tx
		.select()
		.from(contacts)
		.where(eq(contacts.id, id))
		.for("update");
	return row === undefined || row.deletedAt !== null ? undefined : row;
}

function addressOn(
	row: { phoneE164: string | null; email: string | null },
	channel: "sms" | "email",
): string | undefined {
	const raw = channel === "sms" ? row.phoneE164 : row.email;
	const normal = normaliseAddress(channel, raw);
	return normal.ok ? normal.address : undefined;
}

const NO_CONTACT = () => refuse("not_found", "There is no such contact.");
const NO_ADDRESS = () =>
	refuse("invalid_input", "That contact has no usable address on file.");

const consentInput = z.object({
	contact_id: z.string(),
	channel: z.enum(["sms", "email"]),
	purpose: z.enum(["transactional", "service", "marketing"]),
	status: z.enum(["given", "declined"]),
	source: z.enum(["call", "web_form", "paper", "in_person", "message"]),
	wording_version: z.string().trim().min(1).max(40),
	expires_at: z.date().optional(),
});

export async function recordConsent(
	deps: ServiceDeps,
	raw: z.input<typeof consentInput>,
	/** Anything but the owner is the test drive only (test_drive_consent.ts). */
	by: string = OWNER,
): Promise<OwnerResult<{ consent_id: string }>> {
	const parsed = consentInput.safeParse(raw);
	if (!parsed.success)
		return refuse("invalid_input", "The consent record is incomplete.");
	const input = parsed.data;
	return inTransaction(deps, async (tx, txDeps) => {
		const contact = await contactRow(tx, input.contact_id);
		if (contact === undefined) return NO_CONTACT();
		const address = addressOn(contact, input.channel);
		if (address === undefined) return NO_ADDRESS();
		const consent_id = txDeps.ids.uuid();
		await tx.insert(messageConsents).values({
			id: consent_id,
			contactId: contact.id,
			address,
			channel: input.channel,
			purpose: input.purpose,
			status: input.status,
			source: input.source,
			wordingVersion: input.wording_version,
			recordedBy: by,
			recordedAt: deps.clock.now(),
			expiresAt: input.expires_at ?? null,
		});
		await auditOwner(
			tx,
			deps,
			"message_consent_recorded",
			"consent",
			consent_id,
			{
				contact_id: contact.id,
				channel: input.channel,
				purpose: input.purpose,
				status: input.status,
			},
		);
		return done({ consent_id });
	});
}

export async function revokeConsent(
	deps: ServiceDeps,
	input: { consent_id: string },
): Promise<OwnerResult<{ consent_id: string }>> {
	if (!isUuid(input.consent_id))
		return refuse("not_found", "There is no such consent record.");
	const rows = await deps.db
		.update(messageConsents)
		.set({ revokedAt: deps.clock.now() })
		.where(eq(messageConsents.id, input.consent_id))
		.returning({ id: messageConsents.id });
	if (rows.length === 0)
		return refuse("not_found", "There is no such consent record.");
	await auditOwner(
		deps.db,
		deps,
		"message_consent_revoked",
		"consent",
		input.consent_id,
	);
	return done({ consent_id: input.consent_id });
}

async function ownerOptEvent(
	deps: ServiceDeps,
	input: { contact_id: string; channel: "sms" | "email" },
	kind: "owner_console_opt_out" | "opt_in",
): Promise<OwnerResult<{ event_id: string; cancelled: number }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const contact = await contactRow(tx, input.contact_id);
		if (contact === undefined) return NO_CONTACT();
		const address = addressOn(contact, input.channel);
		if (address === undefined) return NO_ADDRESS();
		const event_id = txDeps.ids.uuid();
		const now = deps.clock.now();
		await tx.insert(messageOptOuts).values({
			id: event_id,
			address,
			contactId: contact.id,
			kind,
			source: "owner_console",
			at: now,
		});
		const cancelled =
			kind === "opt_in"
				? 0
				: await cancelQueued(tx, now, { address, contact_ids: [contact.id] });
		await auditOwner(tx, deps, "opt_out_recorded", "opt_out", event_id, {
			kind,
			channel: input.channel,
			contact_id: contact.id,
		});
		return done({ event_id, cancelled });
	});
}

export const consoleOptOut = (
	deps: ServiceDeps,
	input: { contact_id: string; channel: "sms" | "email" },
) => ownerOptEvent(deps, input, "owner_console_opt_out");

/** Lifts an opt-out for that address; consent recorded before it stays void (the engine's rule). */
export const recordOptIn = (
	deps: ServiceDeps,
	input: { contact_id: string; channel: "sms" | "email" },
) => ownerOptEvent(deps, input, "opt_in");

/** Clears one message that only looked like a STOP, by its id (ruling N5). */
export async function clearUncertainStop(
	deps: ServiceDeps,
	input: { message_id: string },
): Promise<OwnerResult<{ event_id: string }>> {
	if (!isUuid(input.message_id))
		return refuse("not_found", "There is no such message.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [message] = await tx
			.select()
			.from(inboundMessages)
			.where(eq(inboundMessages.id, input.message_id));
		if (message === undefined)
			return refuse("not_found", "There is no such message.");
		if (message.classification !== "stop_uncertain")
			return refuse("not_allowed", "Only an uncertain STOP can be cleared.");
		const event_id = txDeps.ids.uuid();
		await tx.insert(messageOptOuts).values({
			id: event_id,
			address: message.fromNormal ?? message.fromAddress,
			contactId: message.contactId,
			kind: "owner_cleared_opt_out",
			source: "owner_console",
			clearsEventId: message.id,
			at: deps.clock.now(),
		});
		await auditOwner(tx, deps, "opt_out_recorded", "opt_out", event_id, {
			kind: "owner_cleared_opt_out",
			clears: message.id,
		});
		return done({ event_id });
	});
}

export async function openComplaint(
	deps: ServiceDeps,
	input: { contact_id: string; job_id?: string },
): Promise<OwnerResult<{ complaint_id: string }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const contact = await contactRow(tx, input.contact_id);
		if (contact === undefined) return NO_CONTACT();
		const complaint_id = txDeps.ids.uuid();
		await tx.insert(complaints).values({
			id: complaint_id,
			contactId: contact.id,
			jobId: input.job_id ?? null,
			openedAt: deps.clock.now(),
		});
		await auditOwner(tx, deps, "complaint_opened", "complaint", complaint_id, {
			contact_id: contact.id,
		});
		return done({ complaint_id });
	});
}

export async function closeComplaint(
	deps: ServiceDeps,
	input: { complaint_id: string },
): Promise<OwnerResult<{ complaint_id: string }>> {
	if (!isUuid(input.complaint_id))
		return refuse("not_found", "There is no such complaint.");
	const rows = await deps.db
		.update(complaints)
		.set({ status: "closed", closedAt: deps.clock.now() })
		.where(
			and(eq(complaints.id, input.complaint_id), eq(complaints.status, "open")),
		)
		.returning({ id: complaints.id });
	if (rows.length === 0)
		return refuse("not_found", "There is no such open complaint.");
	await auditOwner(
		deps.db,
		deps,
		"complaint_closed",
		"complaint",
		input.complaint_id,
	);
	return done({ complaint_id: input.complaint_id });
}

export async function setContactTimezone(
	deps: ServiceDeps,
	input: { contact_id: string; timezone: string },
): Promise<OwnerResult<{ contact_id: string }>> {
	if (!isTimeZone(input.timezone))
		return refuse("invalid_input", "That is not a time zone.");
	return inTransaction(deps, async (tx) => {
		const contact = await contactRow(tx, input.contact_id);
		if (contact === undefined) return NO_CONTACT();
		const set = {
			timezone: input.timezone,
			recordedBy: OWNER,
			recordedAt: deps.clock.now(),
		};
		await tx
			.insert(contactTimezones)
			.values({ contactId: contact.id, ...set })
			.onConflictDoUpdate({ target: contactTimezones.contactId, set });
		await auditOwner(
			tx,
			deps,
			"contact_timezone_set",
			"contact",
			contact.id,
			undefined,
		);
		return done({ contact_id: contact.id });
	});
}

/** "Not interested", or "that address does not work": it ends what they are in. */
export async function recordContactEvent(
	deps: ServiceDeps,
	input: { contact_id: string; kind: "declined" | "invalid_number_or_bounce" },
): Promise<OwnerResult<{ event_id: string }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const contact = await contactRow(tx, input.contact_id);
		if (contact === undefined) return NO_CONTACT();
		const event_id = txDeps.ids.uuid();
		await tx.insert(followUpOwnerEvents).values({
			id: event_id,
			kind: input.kind,
			contactId: contact.id,
			at: deps.clock.now(),
			recordedBy: OWNER,
		});
		await auditOwner(
			tx,
			deps,
			"follow_up_event_recorded",
			"contact",
			contact.id,
			{ kind: input.kind },
		);
		return done({ event_id });
	});
}

/** The owner has the emergency: no more alerts for that call. */
export async function acknowledgeUrgentCall(
	deps: ServiceDeps,
	input: { call_id: string },
): Promise<OwnerResult<{ event_id: string }>> {
	if (!isUuid(input.call_id))
		return refuse("not_found", "There is no such call.");
	const event_id = deps.ids.uuid();
	await deps.db.insert(followUpOwnerEvents).values({
		id: event_id,
		kind: "owner_acknowledged",
		sourceId: input.call_id,
		at: deps.clock.now(),
		recordedBy: OWNER,
	});
	await auditOwner(
		deps.db,
		deps,
		"urgent_call_acknowledged",
		"call",
		input.call_id,
	);
	return done({ event_id });
}
