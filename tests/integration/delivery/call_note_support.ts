// F-01: what the call note's own delivery tests share. Fictional names and numbers.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
	calls,
	callTurns,
	carrierDeliveries,
	ownerAlerts,
	pendingActions,
	tasks,
} from "../../../src/db/schema.js";
import type { DeliverySettings } from "../../../src/services/delivery/settings.js";
import { call, ON, type World } from "./support.js";

export const NAME = "Maria Lopez";
export const NUMBER = "+14165550107";
export const LINE = "+14165550199";
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
/** The note of `ended()`, as it is sent. */
export const NOTE =
	"Maria Lopez (confirmed on this call). Left no request. Call back 416 555 0107 (confirmed on this call). Nothing for you to do.";

/** Only the fifth switch. */
export const NOTES: Partial<DeliverySettings> = {
	call_notes: true,
	owner_alerts: false,
	outbound_messages: false,
	follow_ups: false,
	text_replies: false,
};

/** A confirmed save of a name and a number on a call, as the receptionist's own commit leaves it. */
export async function confirmedOn(
	w: World,
	callId: string,
	payload: unknown = { full_name: NAME, phone_e164: NUMBER },
): Promise<void> {
	const at = new Date(w.now().getTime() - 2 * MINUTE);
	await w.deps.db.insert(pendingActions).values({
		callId,
		toolName: "save_caller_details",
		payload,
		payloadHash: "hash",
		readBack: "I have your name.",
		status: "confirmed",
		issuedAfterCallerSeq: 1,
		expiresAt: w.now(),
		createdAt: at,
		resolvedAt: at,
		result: { status: "ok", code: null },
	});
}

/** A carrier call that ended 61 s ago, with a caller who spoke and confirmed a name and a number. */
export async function ended(
	w: World,
	over: Partial<typeof calls.$inferInsert> = {},
	payload?: unknown,
): Promise<string> {
	const now = w.now().getTime();
	const id = await call(w, {
		startedAt: new Date(now - 5 * MINUTE),
		endedAt: new Date(now - 61_000),
		endReason: "caller_hangup",
		fromE164: LINE,
		...over,
	});
	await w.deps.db.insert(callTurns).values({
		callId: id,
		seq: 1,
		role: "caller",
		kind: "speech",
		text: "Hello",
		createdAt: new Date(now - 4 * MINUTE),
	});
	await confirmedOn(w, id, payload);
	return id;
}

/** An emergency nobody has acknowledged, on a call that has ended. */
export async function endedAlert(
	w: World,
	over: Partial<typeof calls.$inferInsert> = {},
): Promise<{ id: string; callId: string }> {
	const callId = await ended(w, { urgent: true, ...over });
	const taskId = w.deps.ids.uuid();
	await w.deps.db.insert(tasks).values({
		id: taskId,
		kind: "urgent",
		title: "Urgent",
		callId,
		priority: 2,
		status: "open",
	});
	const id = w.deps.ids.uuid();
	await w.deps.db.insert(ownerAlerts).values({
		id,
		kind: "emergency",
		callId,
		taskId,
		createdAt: w.now(),
		updatedAt: w.now(),
	});
	return { id, callId };
}

/** Rows of the ledger, as they would stand, for other calls. */
export async function seedRows(
	w: World,
	n: number,
	at: Date,
	over: Partial<typeof carrierDeliveries.$inferInsert> = {},
): Promise<void> {
	if (n === 0) return;
	const state = over.state ?? "sent";
	await w.deps.db.insert(carrierDeliveries).values(
		Array.from({ length: n }, () => {
			const sourceId = randomUUID();
			return {
				id: randomUUID(),
				source: "call_note" as const,
				sourceId,
				idempotencyKey: `call_note:${sourceId}`,
				recipientKind: "owner" as const,
				channel: "sms" as const,
				toAddress: ON.alert.first ?? "",
				attempts: 1,
				createdAt: at,
				updatedAt: at,
				...(state === "sending"
					? {
							leaseOwner: randomUUID(),
							leasedUntil: new Date(at.getTime() + HOUR),
						}
					: {}),
				...(state === "retry"
					? { notBefore: new Date(at.getTime() + 48 * HOUR) }
					: {}),
				...over,
				state,
			};
		}),
	);
}

export const endCallNow = (w: World, id: string) =>
	w.deps.db.update(calls).set({ endedAt: w.now() }).where(eq(calls.id, id));
