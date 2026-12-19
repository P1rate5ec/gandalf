// FL-340 and D-179 on the phone. A waiting message whose words alone may hold a card number says
// it may be changed, and new words (screened again) make it approvable; the phone never sees the
// card. What the written-draft check finds is part of the payload a yes covers.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { outboundMessages } from "../../../src/db/schema.js";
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
		body: "About the deck.",
		idempotency_key: key,
	});
	if (!drafted.ok) throw new Error("no draft");
	await h.deps.db
		.update(outboundMessages)
		.set({ body })
		.where(eq(outboundMessages.id, drafted.value.message_id));
	return drafted.value.message_id;
}

const statusOf = async (id: string) =>
	(
		await h.deps.db
			.select({ status: outboundMessages.status })
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id))
	)[0]?.status;

const listed = async (id: string) =>
	(await h.get("/approvals")).body.approvals.find(
		(a: { id: string }) => a.id === `message:${id}`,
	);

describe("FL-340: new words for a message whose words may hold a card number", () => {
	test("it says it may be changed; card words are refused; clean words make it approvable", async () => {
		const id = await waiting(`Pay with ${CARD} please.`, "mend");
		const one = await listed(id);
		expect(JSON.stringify(one)).not.toContain("4111");
		expect(one.can_change_words).toBe(true);
		expect(
			await h.post(`/approvals/${one.id}`, {
				answer: "approve",
				shown_sha256: one.payload_sha256,
			}),
		).toMatchObject({ status: 409, body: { error: "holds_card" } });
		const bad = await h.post(`/messages/${id}/change`, {
			shown_sha256: one.payload_sha256,
			body: `Use 4111 1111 1111 1111 instead.`,
		});
		expect(bad).toMatchObject({ status: 422, body: { error: "bad_words" } });
		const good = await h.post(`/messages/${id}/change`, {
			shown_sha256: one.payload_sha256,
			body: "We will call you to settle the bill. See you Tuesday.",
		});
		expect(good).toEqual({
			status: 200,
			body: { outcome: "changed_words", approval_id: `message:${id}` },
		});
		const now = await listed(id);
		expect(
			await h.post(`/approvals/${now.id}`, {
				answer: "approve",
				shown_sha256: now.payload_sha256,
			}),
		).toEqual({ status: 200, body: { outcome: "approved" } });
		expect(await statusOf(id)).toBe("approved");
	});
	test("an address that may be a card number cannot be mended by words", async () => {
		const id = await waiting("See you Tuesday.", "mend-address");
		await h.deps.db
			.update(outboundMessages)
			.set({ toAddress: `+1${CARD}` })
			.where(eq(outboundMessages.id, id));
		const one = await listed(id);
		expect(one.can_change_words).toBe(false);
		const tried = await h.post(`/messages/${id}/change`, {
			shown_sha256: one.payload_sha256,
			body: "Other words.",
		});
		expect(tried).toMatchObject({ status: 409, body: { error: "holds_card" } });
	});
});

describe("D-179: what the written-draft check finds is shown, and the yes covers it", () => {
	test("another phone number and a wire transfer are in the payload and in checks", async () => {
		const id = await waiting(
			"Call 647 555 0199 and wire the deposit today.",
			"flagged",
		);
		const one = await listed(id);
		expect(one.payload).toContain("Look before you approve:");
		expect(one.checks.join(" ")).toMatch(/phone number that is not yours/);
		expect(one.checks.join(" ")).toMatch(/wire transfer/);
		// The whole other number is never in why; only its last four digits.
		expect(one.checks.join(" ")).not.toContain("647");
		expect(
			await h.post(`/approvals/${one.id}`, {
				answer: "approve",
				shown_sha256: one.payload_sha256,
			}),
		).toEqual({ status: 200, body: { outcome: "approved" } });
		expect(await statusOf(id)).toBe("approved");
	});
	test("an ordinary message has no checks and its payload is as before", async () => {
		const id = await waiting("See you Tuesday at 10.", "clean");
		const one = await listed(id);
		expect(one.checks).toEqual([]);
		expect(one.can_change_words).toBe(true);
		expect(one.payload).not.toContain("Look before you approve");
	});
});
