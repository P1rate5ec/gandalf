import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import {
	appointments,
	calls,
	complaints,
	followUpOwnerEvents,
	followUpQueue,
	inboundMessages,
	messageConsents,
	messageOptOuts,
	outboundMessages,
	sendApprovals,
} from "../../db/schema.js";
import { normaliseListAddress } from "../../domain/automations/engine/claim_normalise.js";
import type { FollowUpContext } from "./context.js";
import { DAY_MS, type Recipient } from "./drafts.js";
import { isAbout } from "./fictional_consent.js";

/*
 * Everything the engine reads about one recipient, fresh (ClaimFacts in
 * claim_contract.ts): what they did and said, what they agreed to, and what was sent.
 * Reads only. The text of an inbound message goes to the pure engine and nowhere else.
 */

type Row = Record<string, unknown>;

export function addressesOf(recipient: Recipient): string[] {
	return [recipient.phone, recipient.email]
		.filter((value) => value !== null)
		.map((value) => normaliseListAddress(value));
}

const iso = (date: Date) => date.toISOString();

/** Opt-outs of the contact, plus every one no contact can be found for (contract C3). */
async function optOutEvents(
	ctx: FollowUpContext,
	recipient: Recipient,
	addresses: readonly string[],
): Promise<Row[]> {
	const unattributed = and(
		isNull(messageOptOuts.contactId),
		sql`${messageOptOuts.address} !~ '^[+][0-9]{7,15}$'`,
		sql`${messageOptOuts.address} !~ '@'`,
	);
	const rows = await ctx.deps.db
		.select()
		.from(messageOptOuts)
		.where(
			or(
				addresses.length > 0
					? inArray(messageOptOuts.address, [...addresses])
					: undefined,
				recipient.id === null
					? undefined
					: eq(messageOptOuts.contactId, recipient.id),
				unattributed,
				eq(messageOptOuts.kind, "owner_cleared_opt_out"),
			),
		);
	return rows.map((row) => ({
		kind: row.kind,
		at: iso(row.at),
		address: row.address,
		id: row.id,
		...(row.contactId === null ? {} : { contact_id: row.contactId }),
		...(row.clearsEventId === null
			? {}
			: { clears_event_id: row.clearsEventId }),
	}));
}

async function inboundEvents(
	ctx: FollowUpContext,
	recipient: Recipient,
	addresses: readonly string[],
): Promise<Row[]> {
	const rows = await ctx.deps.db
		.select()
		.from(inboundMessages)
		.where(
			or(
				addresses.length > 0
					? inArray(inboundMessages.fromNormal, [...addresses])
					: undefined,
				recipient.id === null
					? undefined
					: eq(inboundMessages.contactId, recipient.id),
				and(
					isNull(inboundMessages.fromNormal),
					inArray(inboundMessages.classification, ["stop", "stop_uncertain"]),
				),
			),
		);
	return rows.map((row) => ({
		kind: "inbound_message",
		at: iso(row.receivedAt),
		address: row.fromNormal ?? row.fromAddress,
		text: row.body,
		/* FL-98: read from the body as it came, before its card numbers were removed. */
		classification: row.classification,
		id: row.id,
		...(row.contactId === null ? {} : { contact_id: row.contactId }),
	}));
}

/** Calls, bookings, complaints and what the owner recorded, for a contact on record. */
async function recordEvents(
	ctx: FollowUpContext,
	recipient: Recipient,
	addresses: readonly string[],
): Promise<Row[]> {
	const { db } = ctx.deps;
	const id = recipient.id;
	const callRows = await db
		.select({ at: calls.startedAt })
		.from(calls)
		.where(
			and(
				eq(calls.direction, "inbound"),
				or(
					id === null ? undefined : eq(calls.contactId, id),
					addresses.length > 0
						? inArray(calls.fromE164, [...addresses])
						: undefined,
				),
			),
		);
	const ref = id ?? recipient.ref;
	const own = (kind: string, at: Date, extra: Row = {}): Row => ({
		kind,
		at: iso(at),
		contact_id: ref,
		...extra,
	});
	const out = callRows.map((row) => own("inbound_contact", row.at));
	if (id === null) return out;
	const booked = await db
		.select({ at: appointments.createdAt })
		.from(appointments)
		.where(
			and(eq(appointments.contactId, id), eq(appointments.status, "booked")),
		);
	const open = await db
		.select({ at: complaints.openedAt })
		.from(complaints)
		.where(and(eq(complaints.contactId, id), eq(complaints.status, "open")));
	const recorded = await db
		.select()
		.from(followUpOwnerEvents)
		.where(eq(followUpOwnerEvents.contactId, id));
	out.push(...booked.map((row) => own("booked", row.at)));
	out.push(...open.map((row) => own("complaint_open", row.at)));
	out.push(...recorded.map((row) => own(row.kind, row.at)));
	return out;
}

export async function readEvents(
	ctx: FollowUpContext,
	recipient: Recipient,
	source_id: string,
): Promise<Row[]> {
	const addresses = addressesOf(recipient);
	const optOuts = await optOutEvents(ctx, recipient, addresses);
	if (recipient.ref === "owner") {
		const acknowledged = await ctx.deps.db
			.select()
			.from(followUpOwnerEvents)
			.where(
				and(
					eq(followUpOwnerEvents.kind, "owner_acknowledged"),
					eq(followUpOwnerEvents.sourceId, source_id),
				),
			);
		return [
			...optOuts,
			...acknowledged.map((row) => ({
				kind: row.kind,
				at: iso(row.at),
				subject_id: source_id,
			})),
		];
	}
	return [
		...optOuts,
		...(await inboundEvents(ctx, recipient, addresses)),
		...(await recordEvents(ctx, recipient, addresses)),
	];
}

/**
 * What they agreed to. A made-up consent of the test drive is read only for the record it is
 * about, and by what really sends not at all (null): it is nobody's yes, and nobody's no.
 */
export async function readConsents(
	ctx: FollowUpContext,
	recipient: Recipient,
	about: string | null,
): Promise<Row[]> {
	if (recipient.id === null) return [];
	const rows = await ctx.deps.db
		.select()
		.from(messageConsents)
		.where(eq(messageConsents.contactId, recipient.id));
	const read = rows.filter((row) => isAbout(row, about));
	return read.map((row) => ({
		id: row.id,
		contact_id: row.contactId,
		address: row.address,
		channel: row.channel,
		purpose: row.purpose,
		status: row.status,
		recorded_at: iso(row.recordedAt),
		revoked_at: row.revokedAt === null ? null : iso(row.revokedAt),
		expires_at: row.expiresAt === null ? null : iso(row.expiresAt),
	}));
}

/** Every queue row and kernel message that a cap or an exactly-once rule could count. */
export async function readHistory(
	ctx: FollowUpContext,
	about: {
		readonly trigger_id: string;
		readonly subject_id: string;
		readonly idempotency_key: string;
		readonly recipient: Recipient;
	},
): Promise<Row[]> {
	const { db } = ctx.deps;
	const { recipient } = about;
	const addresses = addressesOf(recipient);
	const since = new Date(ctx.now_ms - DAY_MS);
	const rows = await db
		.select()
		.from(followUpQueue)
		.where(
			or(
				eq(followUpQueue.idempotencyKey, about.idempotency_key),
				and(
					eq(followUpQueue.triggerId, about.trigger_id),
					eq(followUpQueue.subjectId, about.subject_id),
				),
				and(
					or(
						gt(followUpQueue.dueAt, since),
						gt(followUpQueue.sentAt, since),
						inArray(followUpQueue.state, [
							"queued",
							"leased",
							"pending_approval",
						]),
					),
					or(
						eq(followUpQueue.triggerId, about.trigger_id),
						eq(followUpQueue.contactRef, recipient.ref),
						addresses.length > 0
							? inArray(followUpQueue.address, addresses)
							: undefined,
					),
				),
			),
		);
	const out: Row[] = rows.map((row) => ({
		idempotency_key: row.idempotencyKey,
		trigger_id: row.triggerId,
		contact_id: row.contactRef,
		subject_id: row.subjectId,
		address: row.address,
		/* A row still waiting counts now, however long ago it was due. */
		at: iso(
			row.sentAt ??
				(row.state === "skipped" || row.state === "dead"
					? row.dueAt
					: new Date(Math.max(row.dueAt.getTime(), ctx.now_ms))),
		),
		status: row.state,
	}));
	if (recipient.ref === "owner") return out;
	const kernel = await db
		.select()
		.from(outboundMessages)
		.where(
			and(
				inArray(outboundMessages.status, ["approved", "sent"]),
				or(
					gt(outboundMessages.sentAt, since),
					gt(outboundMessages.createdAt, since),
				),
				or(
					recipient.id === null
						? undefined
						: eq(outboundMessages.contactId, recipient.id),
					addresses.length > 0
						? inArray(outboundMessages.toAddress, addresses)
						: undefined,
				),
			),
		);
	out.push(
		...kernel.map((row) => ({
			idempotency_key: row.idempotencyKey,
			trigger_id: "kernel_message",
			contact_id: row.contactId ?? "",
			subject_id: "",
			address: row.toAddress,
			at: iso(row.sentAt ?? row.createdAt),
			status: row.status,
		})),
	);
	return out;
}

/** The latest answer the owner gave for this key, as decide() reads an approval. */
export async function readApproval(
	ctx: FollowUpContext,
	idempotency_key: string,
): Promise<Row | null> {
	const [row] = await ctx.deps.db
		.select()
		.from(sendApprovals)
		.where(eq(sendApprovals.idempotencyKey, idempotency_key))
		.orderBy(desc(sendApprovals.createdAt))
		.limit(1);
	if (row === undefined) return null;
	return {
		id: row.id,
		kind: row.kind,
		state: row.state,
		idempotency_key: row.idempotencyKey,
		payload_hash: row.payloadHash,
		payload_sha256: row.payloadSha256,
		policy_version_id: row.policyVersionId,
		expires_at: iso(row.expiresAt),
	};
}
