// Wave 3 task 4 ("confirmed on this call", K-08): shared setup of the two proof files
// (w3_call_confirmed_details.test.ts, w3_call_confirmed_rule.test.ts). Fictional data only.
import { eq } from "drizzle-orm";
import {
	appointments,
	calls,
	contacts,
	outboundMessages,
	pendingActions,
	productRequests,
} from "../../../src/db/schema.js";
import { stablePayloadHash } from "../../../src/domain/confirmation/index.js";
import type { CallHarness } from "../tools/harness.js";
import { SCHEDULING_CONFIG } from "./support.js";

/** The line every call of these proofs comes from unless a test says otherwise. */
export const LINE = "+14165550101";
/** Another number a caller may give on the call. */
export const OTHER_NUMBER = "+14165550303";
/** The stored email of the seeded contact; no call of these proofs ever confirms it. */
export const STORED_EMAIL = "stored@example.com";
/** Tuesday 2030-01-08 10:00 Toronto: bookable under SCHEDULING_CONFIG. */
export const SLOT = "2030-01-08T15:00:00.000Z";

/** Scheduling and messaging enabled, so a refusal can only be about the contact details. */
export const ALL_ON = { ...SCHEDULING_CONFIG, messaging: { enabled: true } };

/**
 * A contact as an EARLIER call left it: the line's number as its own (`caller_id`), a name and
 * an email, every field stamped verified an hour ago. Nothing of it was confirmed on this call.
 */
export async function seedMarkedContact(
	h: CallHarness,
	phone: string = LINE,
): Promise<string> {
	const earlier = new Date(h.deps.clock.now().getTime() - 3_600_000);
	const [row] = await h.deps.db
		.insert(contacts)
		.values({
			fullName: "Stored Name",
			phoneE164: phone,
			phoneOwnership: "caller_id",
			email: STORED_EMAIL,
			nameVerifiedAt: earlier,
			phoneVerifiedAt: earlier,
			emailVerifiedAt: earlier,
			createdAt: earlier,
			updatedAt: earlier,
		})
		.returning({ id: contacts.id });
	if (row === undefined) throw new Error("seedMarkedContact: no row");
	return row.id;
}

/** Links the call to a contact by hand, as a caller-ID match does (design 5.5: "linked to it"). */
export async function linkCall(
	h: CallHarness,
	contact_id: string,
): Promise<void> {
	await h.deps.db
		.update(calls)
		.set({ contactId: contact_id })
		.where(eq(calls.id, h.callId));
}

/** A seeded, marked contact on the call's own line, linked to the call; nothing confirmed. */
export async function linkedMarkedContact(h: CallHarness): Promise<string> {
	const id = await seedMarkedContact(h);
	await linkCall(h, id);
	return id;
}

export async function contactOfCall(h: CallHarness): Promise<string | null> {
	const [row] = await h.deps.db
		.select({ contactId: calls.contactId })
		.from(calls)
		.where(eq(calls.id, h.callId));
	return row?.contactId ?? null;
}

export interface HandMadeAction {
	status: (typeof pendingActions.$inferInsert)["status"];
	payload: unknown;
	/** Default: the clock's time, or null for a `proposed` row. */
	resolvedAt?: Date | null;
	createdAt?: Date;
	id?: string;
	toolName?: string;
}

/**
 * A pending-action row of this call written by hand, for the states and payloads a real call
 * cannot be driven into cheaply (a failed commit, equal instants, a scrubbed payload).
 */
export async function insertAction(
	h: CallHarness,
	row: HandMadeAction,
): Promise<string> {
	const now = h.deps.clock.now();
	const resolvedAt =
		row.resolvedAt !== undefined
			? row.resolvedAt
			: row.status === "proposed"
				? null
				: now;
	const [inserted] = await h.deps.db
		.insert(pendingActions)
		.values({
			...(row.id !== undefined ? { id: row.id } : {}),
			callId: h.callId,
			toolName: row.toolName ?? "save_caller_details",
			payload: row.payload,
			payloadHash: stablePayloadHash(row.payload),
			readBack: "I have the details you gave me.",
			status: row.status,
			issuedAfterCallerSeq: 0,
			expiresAt: new Date(now.getTime() + 180_000),
			readBackSpokenAt: now,
			createdAt: row.createdAt ?? now,
			resolvedAt,
		})
		.returning({ id: pendingActions.id });
	if (inserted === undefined) throw new Error("insertAction: no row");
	return inserted.id;
}

/** What the consumers wrote, in the whole database. */
export async function written(h: CallHarness) {
	return {
		appointments: (await h.deps.db.select().from(appointments)).length,
		holds: (await h.deps.db.select().from(productRequests)).length,
		messages: await h.deps.db.select().from(outboundMessages),
	};
}

/** Proposes the caller's details through the real tool and commits them as the reply check does. */
export async function confirmDetails(
	h: CallHarness,
	args: Record<string, unknown>,
): Promise<void> {
	const result = await h.proposeAndConfirm("save_caller_details", args);
	if (result.status !== "ok")
		throw new Error(`details not confirmed: ${JSON.stringify(result)}`);
}
