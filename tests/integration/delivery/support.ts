import { randomUUID } from "node:crypto";
import { asc } from "drizzle-orm";
import type {
	DeliveryMessage,
	DeliverySendError,
	DeliverySender,
} from "../../../src/adapters/messaging/port.js";
import {
	calls,
	carrierDeliveries,
	consentRecords,
	outboundMessages,
	ownerAlerts,
	tasks,
} from "../../../src/db/schema.js";
import { err, ok } from "../../../src/domain/shared/result.js";
import type { DeliverySettings } from "../../../src/services/delivery/settings.js";
import { runPass } from "../../../src/services/delivery/worker.js";
import { approveOutboundMessage } from "../../../src/services/owner/outbound_approval.js";
import { createWorld, must, START, type World } from "../follow_ups/support.js";

export { contactWith, must, START, type World } from "../follow_ups/support.js";
export const OWNER = "+14165550111";
export const SECOND = "+14165550112";

export const ON: DeliverySettings = {
	outbound_messages: true,
	follow_ups: true,
	owner_alerts: true,
	text_replies: true,
	// F-01: off here too, so that no other file's calls send a note; its own files turn it on.
	call_notes: false,
	allow_list: { kind: "everyone" },
	since: new Date(START.getTime() - 3_600_000),
	max_age_ms: 24 * 3_600_000,
	daily_cap: 20,
	daily_cap_per_recipient: 2,
	reply_daily_cap: 20,
	reply_daily_cap_per_recipient: 5,
	channels: new Set(["sms", "whatsapp", "email"]),
	alert: {
		channel: "sms",
		first: OWNER,
		second: SECOND,
		chase_ms: 5 * 60_000,
		max_per_person: 2,
	},
};
export const OFF: DeliverySettings = {
	...ON,
	outbound_messages: false,
	follow_ups: false,
	owner_alerts: false,
	text_replies: false,
	call_notes: false,
	allow_list: { kind: "nobody" },
	since: undefined,
};

/** The provider, on this machine: what it was handed, and what it answers next. */
export class FakeSender implements DeliverySender {
	readonly sent: DeliveryMessage[] = [];
	readonly answers: (DeliverySendError["code"] | "ok" | "throw")[] = [];
	before: (() => Promise<void>) | undefined;
	async send(message: DeliveryMessage) {
		await this.before?.();
		this.sent.push(message);
		const answer = this.answers.shift() ?? "ok";
		if (answer === "throw") throw new Error("the process died here");
		return answer === "ok"
			? ok({
					provider_message_id: `SM${this.sent.length}${randomUUID().slice(0, 8)}`,
				})
			: err({ code: answer, message: "the provider said so" });
	}
}

export async function createDelivery(
	settings: Partial<DeliverySettings> = {},
	world?: World,
) {
	const w = world ?? (await createWorld());
	const sender = new FakeSender();
	const all = { ...ON, ...settings };
	return {
		w,
		deps: w.deps,
		sender,
		settings: all,
		pass: (over: Partial<DeliverySettings> = {}) =>
			runPass(w.deps, { ...all, ...over }, { sender }),
		close: () => w.close(),
	};
}

export const rows = (w: World) =>
	w.deps.db
		.select()
		.from(carrierDeliveries)
		.orderBy(asc(carrierDeliveries.createdAt), asc(carrierDeliveries.id));

export async function call(
	w: World,
	over: Partial<typeof calls.$inferInsert> = {},
): Promise<string> {
	const id = w.deps.ids.uuid();
	await w.deps.db.insert(calls).values({
		id,
		direction: "inbound",
		provider: "twilio",
		providerCallId: `CA-${id}`,
		startedAt: w.now(),
		isSimulated: false,
		...over,
	});
	return id;
}

/** A message queued on a call, agreed to on it. */
export async function queued(
	w: World,
	contact: { id: string; phone: string },
	over: Partial<typeof outboundMessages.$inferInsert> & {
		consent?: "given" | "declined" | null;
		simulated?: boolean;
	} = {},
): Promise<string> {
	const { consent = "given", simulated = false, ...row } = over;
	const callId = await call(w, {
		contactId: contact.id,
		isSimulated: simulated,
	});
	if (consent !== null)
		await w.deps.db.insert(consentRecords).values({
			callId,
			contactId: contact.id,
			kind: "sms",
			status: consent,
			wordingVersion: "v1",
			createdAt: w.now(),
		});
	const id = w.deps.ids.uuid();
	await w.deps.db.insert(outboundMessages).values({
		id,
		callId,
		contactId: contact.id,
		channel: "sms",
		toAddress: contact.phone,
		template: "call_confirmation",
		body: "Thank you for calling. We have your request.",
		status: "pending_approval",
		idempotencyKey: `k-${id}`,
		createdAt: w.now(),
		...row,
	});
	return id;
}
export async function approve(w: World, id: string): Promise<void> {
	await must(
		approveOutboundMessage(w.deps, { message_id: id, by: "the owner" }),
	);
}

export async function alert(w: World, simulated = false): Promise<string> {
	const callId = await call(w, { isSimulated: simulated });
	const taskId = w.deps.ids.uuid();
	await w.deps.db.insert(tasks).values({
		id: taskId,
		kind: "callback",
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
	return id;
}
