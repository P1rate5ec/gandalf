import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { MessageChannel } from "../../adapters/messaging/port.js";
import {
	calls,
	carrierDeliveries,
	consentRecords,
	contacts,
	type DeliverySource,
} from "../../db/schema.js";
import { checkConsent } from "../../domain/automations/engine/consent.js";
import { isQuietAt } from "../../domain/automations/engine/quiet_hours.js";
import {
	consentVoidUntil,
	optedOutIn,
	parseEvents,
	uncertainIn,
} from "../../domain/automations/engine/stops.js";
import type { ServiceDeps } from "../deps.js";
import type { FollowUpContext } from "../follow_ups/context.js";
import { type Recipient, recipientsOf } from "../follow_ups/drafts.js";
import { readConsents, readEvents } from "../follow_ups/facts.js";
import { hasTextOptOut } from "../text_opt_out.js";

/*
 * What is known now of the person a message would go to: whether they opted out, agreed, are
 * asleep, and how much they were sent. The follow-up engine's own readers and rules are used, so
 * one STOP means the same thing everywhere.
 */

const DAY_MS = 24 * 3_600_000;

/** States that may have reached the provider, or still may. */
export const COUNTED = [
	"sending",
	"retry",
	"sent",
	"delivered",
	"undelivered",
	"unknown",
] as const;

/** The person at this very address, whatever the contact record says of it today. */
export function at(
	person: Recipient,
	channel: MessageChannel,
	address: string,
): Recipient {
	return channel === "email"
		? { ...person, email: address }
		: { ...person, phone: address };
}

export async function optOutOf(
	ctx: FollowUpContext,
	person: Recipient,
	channel: MessageChannel,
	address: string,
): Promise<"no" | "yes" | "uncertain"> {
	if (channel !== "email" && (await hasTextOptOut(ctx.deps, address)))
		return "yes";
	const events = parseEvents(await readEvents(ctx, person, ""));
	// A record that cannot be read may be a STOP.
	if (events === undefined) return "uncertain";
	if (optedOutIn(events, ctx.now_ms)) return "yes";
	return uncertainIn(events, ctx.now_ms) ? "uncertain" : "no";
}

/** Agreed to hear from us on this channel: on a call, or recorded by the owner; newest wins. */
export async function consentOf(
	ctx: FollowUpContext,
	person: Recipient,
	channel: MessageChannel,
	address: string,
	call_id: string | null,
): Promise<boolean> {
	if (person.id === null) return false;
	const kind = channel === "email" ? "email" : "sms";
	const [latest] = await ctx.deps.db
		.select({
			status: consentRecords.status,
			created_at: consentRecords.createdAt,
		})
		.from(consentRecords)
		.leftJoin(calls, eq(calls.id, consentRecords.callId))
		.where(
			and(
				eq(consentRecords.kind, kind),
				inArray(consentRecords.status, ["given", "declined"]),
				or(
					eq(consentRecords.contactId, person.id),
					eq(calls.contactId, person.id),
					call_id === null ? undefined : eq(consentRecords.callId, call_id),
				),
			),
		)
		// A decline wins a tie.
		.orderBy(desc(consentRecords.createdAt), consentRecords.status)
		.limit(1);
	if (latest?.status === "declined") return false;
	const recorded = await readConsents(ctx, person, null);
	if (latest?.status === "given") {
		const since = latest.created_at.getTime();
		// What the owner wrote down afterwards is newer than what was said on the call.
		const withdrawn = recorded.some(
			(row) =>
				row.address === address &&
				row.channel === kind &&
				((row.status === "declined" &&
					Date.parse(String(row.recorded_at)) >= since) ||
					(row.revoked_at !== null &&
						Date.parse(String(row.revoked_at)) >= since)),
		);
		return !withdrawn;
	}
	const events = parseEvents(await readEvents(ctx, person, ""));
	if (events === undefined) return false;
	const voided = consentVoidUntil(events, ctx.now_ms);
	return checkConsent({
		basis: "transactional_reply",
		contact_id: person.id,
		address,
		channel: kind,
		records: recorded,
		now: ctx.now.toISOString(),
		...(voided === undefined
			? {}
			: { recorded_after: new Date(voided).toISOString() }),
	}).satisfied;
}

/** Whoever holds this address today, for a message that names no contact (a supplier's, say). */
async function holdersOf(
	ctx: FollowUpContext,
	channel: MessageChannel,
	address: string,
): Promise<Recipient[]> {
	const column = channel === "email" ? contacts.email : contacts.phoneE164;
	const rows = await ctx.deps.db
		.select({ id: contacts.id })
		.from(contacts)
		.where(and(isNull(contacts.deletedAt), eq(sql`lower(${column})`, address)))
		.limit(50);
	const held = await recipientsOf(
		ctx,
		rows.map((row) => row.id),
	);
	return [...held.values()];
}

export interface AddressFacts {
	readonly opted_out: "no" | "yes" | "uncertain";
	readonly consent: boolean;
	readonly quiet: boolean | null;
	/** One who holds it is made up (the demo data). */
	readonly made_up: boolean;
}

/**
 * What is known of a bare address: every opt-out of it or of anyone who holds it, and a "no" to
 * this channel that was written down for it. A message made on a call still needs the yes that
 * call recorded; any other needs none, for no person's agreement is on record to go by.
 */
export async function factsOfAddress(
	ctx: FollowUpContext,
	channel: MessageChannel,
	address: string,
	call_id: string | null,
): Promise<AddressFacts> {
	const bare: Recipient = {
		ref: address,
		id: null,
		phone: channel === "email" ? null : address,
		email: channel === "email" ? address : null,
		timezone: null,
		erased_at: null,
	};
	const holders = await holdersOf(ctx, channel, address);
	const people = [bare, ...holders.map((p) => at(p, channel, address))];
	const kind = channel === "email" ? "email" : "sms";
	const answers: AddressFacts["opted_out"][] = [];
	for (const person of people) {
		answers.push(await optOutOf(ctx, person, channel, address));
		if (await declinedHere(ctx, person, kind, address)) answers.push("yes");
	}
	const made_up = await Promise.all(
		holders.map((p) => isMadeUp(ctx.deps, p.id)),
	);
	return {
		opted_out: answers.includes("yes")
			? "yes"
			: answers.includes("uncertain")
				? "uncertain"
				: "no",
		consent:
			call_id === null ? true : await agreedOnCall(ctx.deps, call_id, kind),
		quiet: quietFor(ctx, bare),
		made_up: made_up.includes(true),
	};
}

/** The newest word on this channel, on a call or written down for this address, is a no. */
async function declinedHere(
	ctx: FollowUpContext,
	person: Recipient,
	kind: "email" | "sms",
	address: string,
): Promise<boolean> {
	if (person.id === null) return false;
	const [said] = await ctx.deps.db
		.select({ status: consentRecords.status })
		.from(consentRecords)
		.leftJoin(calls, eq(calls.id, consentRecords.callId))
		.where(
			and(
				eq(consentRecords.kind, kind),
				inArray(consentRecords.status, ["given", "declined"]),
				or(
					eq(consentRecords.contactId, person.id),
					eq(calls.contactId, person.id),
				),
			),
		)
		.orderBy(desc(consentRecords.createdAt), consentRecords.status)
		.limit(1);
	const [written] = (await readConsents(ctx, person, null))
		.filter((row) => row.address === address && row.channel === kind)
		.sort((a, b) => String(b.recorded_at).localeCompare(String(a.recorded_at)));
	return (
		said?.status === "declined" ||
		written?.status === "declined" ||
		(written !== undefined && written.revoked_at !== null)
	);
}

async function agreedOnCall(
	deps: ServiceDeps,
	call_id: string,
	kind: "email" | "sms",
): Promise<boolean> {
	const [latest] = await deps.db
		.select({ status: consentRecords.status })
		.from(consentRecords)
		.where(
			and(
				eq(consentRecords.kind, kind),
				eq(consentRecords.callId, call_id),
				inArray(consentRecords.status, ["given", "declined"]),
			),
		)
		.orderBy(desc(consentRecords.createdAt), consentRecords.status)
		.limit(1);
	return latest?.status === "given";
}

/** In the person's own zone, else the business's. Null when the owner set no quiet hours. */
export function quietFor(
	ctx: FollowUpContext,
	person: Recipient,
): boolean | null {
	return isQuietAt(
		ctx.now.toISOString(),
		person.timezone ?? ctx.timezone,
		ctx.settings.quiet_hours,
	);
}

/** A made-up contact (the demo data): nothing is ever sent to one. */
export async function isMadeUp(
	deps: ServiceDeps,
	contact_id: string | null,
): Promise<boolean> {
	if (contact_id === null) return false;
	const [row] = await deps.db
		.select({ seeded: contacts.isSeeded })
		.from(contacts)
		.where(eq(contacts.id, contact_id));
	return row?.seeded !== false;
}

export interface Counts {
	readonly sent_today: number;
	readonly sent_today_to_address: number;
	readonly complained: boolean;
}

/** What went out in the last 24 hours, replies and the rest counted apart; this key left out. */
export async function countsOf(
	deps: ServiceDeps,
	now: Date,
	source: DeliverySource,
	key: string,
	address: string,
): Promise<Counts> {
	const rows = await deps.db
		.select({
			total: sql<number>`count(*)::int`,
			here: sql<number>`(count(*) filter (where ${carrierDeliveries.toAddress} = ${address}))::int`,
		})
		.from(carrierDeliveries)
		.where(
			and(
				eq(carrierDeliveries.recipientKind, "customer"),
				source === "text_reply"
					? eq(carrierDeliveries.source, "text_reply")
					: ne(carrierDeliveries.source, "text_reply"),
				ne(carrierDeliveries.idempotencyKey, key),
				inArray(carrierDeliveries.state, [...COUNTED]),
				gt(carrierDeliveries.updatedAt, new Date(now.getTime() - DAY_MS)),
			),
		);
	const [complaint] = await deps.db
		.select({ id: carrierDeliveries.id })
		.from(carrierDeliveries)
		.where(
			and(
				eq(carrierDeliveries.toAddress, address),
				eq(carrierDeliveries.errorCode, "complained"),
			),
		)
		.limit(1);
	return {
		sent_today: rows[0]?.total ?? Number.NaN,
		sent_today_to_address: rows[0]?.here ?? Number.NaN,
		complained: complaint !== undefined,
	};
}
