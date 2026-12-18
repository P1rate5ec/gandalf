// m-1 on the phone (ported from lane/k1-int): what the phone is shown of a message that waits
// for a yes never holds a whole card number, and a yes is never taken for one that may hold one.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { contacts, outboundMessages } from "../../../src/db/schema.js";
import { NOT_SHOWN } from "../../../src/domain/delivery/card_address.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { draftMessage } from "../../../src/services/owner/crm_acts.js";
import { CONTACT, type Harness, harness, seed } from "./support.js";

/** The networks' published test card; every address and name here is made up. */
const CARD = "4111111111111111";

let h: Harness;
beforeEach(async () => {
	h = await harness();
	await seed(h.deps);
});
afterEach(async () => {
	await h.close();
});

async function waiting(body: string, key: string): Promise<string> {
	const drafted = await draftMessage(h.deps, {
		contact_id: CONTACT,
		channel: "sms",
		body,
		idempotency_key: key,
	});
	if (!drafted.ok) throw new Error("no draft");
	return drafted.value.message_id;
}

const statusOf = async (id: string) =>
	(
		await h.deps.db
			.select({ status: outboundMessages.status })
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id))
	)[0]?.status;

describe("approvals: a message that may hold a card number", () => {
	test("an address that may be a card number is not shown, and no yes is taken for it", async () => {
		const id = await waiting("See you Tuesday.", "card-address");
		// Stored with its country code: one run of 17 digits, which the plain redaction misses.
		await h.deps.db
			.update(outboundMessages)
			.set({ toAddress: `+1${CARD}` })
			.where(eq(outboundMessages.id, id));
		const { status, body } = await h.get("/approvals");
		expect(status).toBe(200);
		expect(JSON.stringify(body)).not.toContain(CARD);
		const [one] = body.approvals;
		expect(one.payload).toContain(NOT_SHOWN);
		expect(one.payload).toContain("See you Tuesday.");
		const yes = await h.post(`/approvals/${one.id}`, {
			answer: "approve",
			shown_sha256: one.payload_sha256,
		});
		expect(yes).toMatchObject({ status: 409, body: { error: "holds_card" } });
		expect(await statusOf(id)).toBe("pending_approval");
		const no = await h.post(`/approvals/${one.id}`, {
			answer: "decline",
			shown_sha256: one.payload_sha256,
		});
		expect(no).toEqual({ status: 200, body: { outcome: "declined" } });
		expect(await statusOf(id)).toBe("cancelled");
	});
	test("a card split between the person's name and the words is shown as marks, and no yes is taken for it", async () => {
		await h.deps.db
			.update(contacts)
			.set({ fullName: "Pat 4111 1111" })
			.where(eq(contacts.id, CONTACT));
		const id = await waiting("1111 1111 is the rest of it.", "card-split");
		const { body } = await h.get("/approvals");
		const [one] = body.approvals;
		// Either half alone is no card; the two together are.
		const shown = JSON.stringify(body);
		expect(shown.includes("4111 1111") && shown.includes("1111 1111 is")).toBe(
			false,
		);
		expect(one.payload).toContain(CARD_REDACTION_MARK);
		expect(one.summary).not.toContain("4111");
		const yes = await h.post(`/approvals/${one.id}`, {
			answer: "approve",
			shown_sha256: one.payload_sha256,
		});
		expect(yes).toMatchObject({ status: 409, body: { error: "holds_card" } });
		expect(await statusOf(id)).toBe("pending_approval");
	});
	test("an ordinary message is shown whole and approved as before", async () => {
		const id = await waiting("See you Tuesday at 10.", "plain");
		const [one] = (await h.get("/approvals")).body.approvals;
		expect(one.payload).not.toContain(NOT_SHOWN);
		expect(one.payload).not.toContain(CARD_REDACTION_MARK);
		expect(
			await h.post(`/approvals/${one.id}`, {
				answer: "approve",
				shown_sha256: one.payload_sha256,
			}),
		).toEqual({ status: 200, body: { outcome: "approved" } });
		expect(await statusOf(id)).toBe("approved");
	});
});
