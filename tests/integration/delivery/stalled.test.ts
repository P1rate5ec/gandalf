// "Sending stalled" on the owner's Today: approved messages unsent past the threshold, as a count
// and the oldest one's age only. No name, no address, no words. Everything here is made up.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	contacts,
	outboundApprovals,
	outboundMessages,
} from "../../../src/db/schema.js";
import { sendingStalled } from "../../../src/services/delivery/stalled.js";
import { draftMessage } from "../../../src/services/owner/crm_acts.js";
import { approveOutboundMessage } from "../../../src/services/owner/outbound_approval.js";
import { buildBriefing } from "../../../src/services/owner_day/briefing.js";
import { CONTACT, type Harness, harness, seed } from "../phone_api/support.js";

let h: Harness;
beforeEach(async () => {
	h = await harness();
	await seed(h.deps);
});
afterEach(async () => {
	await h.close();
});

let n = 0;
/** An approved message, approved `minutes` ago. */
async function approvedAgo(minutes: number, words: string): Promise<string> {
	n++;
	const drafted = await draftMessage(h.deps, {
		contact_id: CONTACT,
		channel: "sms",
		body: words,
		idempotency_key: `stalled-${n}`,
	});
	if (!drafted.ok) throw new Error("no draft");
	const id = drafted.value.message_id;
	const done = await approveOutboundMessage(h.deps, {
		message_id: id,
		by: "owner",
	});
	if (!done.ok) throw new Error(`not approved: ${done.error.code}`);
	await h.deps.db
		.update(outboundApprovals)
		.set({
			approvedAt: new Date(h.deps.clock.now().getTime() - minutes * 60_000),
		})
		.where(eq(outboundApprovals.messageId, id));
	return id;
}

const SECRET_WORDS = "Your gate code is in the blue envelope.";

describe("sending stalled", () => {
	test("nothing approved waits: no notice, and Today says nothing of it", async () => {
		await approvedAgo(5, "See you soon.");
		expect(await sendingStalled(h.deps)).toBeUndefined();
		const today = await h.get("/today");
		expect(today.status).toBe(200);
		expect(today.body.sending_stalled).toBeNull();
		expect(today.body.brief).not.toContain("Sending stalled");
	});
	test("approved messages unsent past 30 minutes: count and oldest age only", async () => {
		await approvedAgo(45, SECRET_WORDS);
		await approvedAgo(95, "See you Tuesday.");
		await approvedAgo(5, "Too new to count.");
		// A message that went is not stalled.
		const sent = await approvedAgo(300, "Already sent.");
		await h.deps.db
			.update(outboundMessages)
			.set({ status: "sent", sentAt: h.deps.clock.now() })
			.where(eq(outboundMessages.id, sent));
		expect(await sendingStalled(h.deps)).toEqual({
			count: 2,
			oldest_minutes: 95,
			after_minutes: 30,
		});
		const today = await h.get("/today");
		expect(today.body.sending_stalled).toEqual({
			count: 2,
			oldest_minutes: 95,
		});
		expect(today.body.brief).toContain(
			"Sending stalled: 2 messages you approved have not gone out; the oldest was approved 95 minutes ago.",
		);
		const briefing = await buildBriefing(h.deps, "briefing");
		const [person] = await h.deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.id, CONTACT));
		const said = `${briefing.words} ${JSON.stringify(today.body.sending_stalled)}`;
		expect(said).not.toContain(SECRET_WORDS);
		expect(said).not.toContain(person?.fullName ?? "no name");
		expect(said).not.toContain(person?.phoneE164 ?? "no number");
	});
});
