import { afterEach, describe, expect, test } from "vitest";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { type Harness, harness, OTHER, seed } from "../phone_api/support.js";
import { TEST_CARD } from "../services/support.js";

/* D-165: the phone's text-back settings and a reply by text from a thread. */

let h: Harness;
afterEach(async () => {
	await h?.close();
});

describe("missed-call text-back on the phone", () => {
	test("read, save words, switch on, choose how it sends", async () => {
		h = await harness();
		const first = await h.get("/text-back");
		expect(first.status).toBe(200);
		expect(first.body).toMatchObject({
			on: false,
			sending: "owner_approves_each",
			words: null,
			waiting: 0,
		});
		expect(first.body.starter).toContain("STOP");
		const bad = await h.post("/text-back/words", { body: "Missed you!" });
		expect(bad.status).toBe(422);
		expect(bad.body.problems).toEqual(
			expect.arrayContaining(["business_name_missing", "stop_wording_missing"]),
		);
		expect(bad.body.message).toContain("STOP");
		const card = await h.post("/text-back/words", {
			body: `{{business_name}} ${TEST_CARD} Reply STOP to opt out.`,
		});
		expect(card.status).toBe(422);
		const saved = await h.post("/text-back/words", {
			body: "{{business_name}}: sorry we missed your call. Reply STOP to opt out.",
		});
		expect(saved.status).toBe(200);
		expect(saved.body.words).toMatchObject({ version: 1 });
		const on = await h.post("/text-back", { on: true });
		expect(on.body.on).toBe(true);
		const auto = await h.post("/text-back", { sending: "automatic" });
		expect(auto.body).toMatchObject({ on: true, sending: "automatic" });
		expect((await h.post("/text-back", {})).status).toBe(400);
		expect((await h.post("/text-back", { sending: "always" })).status).toBe(
			400,
		);
	});
});

describe("a reply by text from the thread", () => {
	test("it waits in Approve, never sent on its own", async () => {
		h = await harness();
		await seed(h.deps);
		const made = await h.post(`/inbox/${OTHER}/reply`, {
			body: "Yes, 8 to 4 on Saturday.",
		});
		expect(made.status).toBe(200);
		expect(made.body).toMatchObject({
			state: "awaiting_approval",
			body: "Yes, 8 to 4 on Saturday.",
		});
		const approvals = await h.get("/approvals");
		expect(approvals.body.approvals.map((a: { id: string }) => a.id)).toContain(
			made.body.approval_id,
		);
		const thread = await h.get(`/inbox/${OTHER}`);
		const last = thread.body.items.at(-1);
		expect(last).toMatchObject({
			direction: "out",
			state: "awaiting_approval",
		});
	});

	test("refused after STOP, for no text to reply to, and for a card number", async () => {
		h = await harness();
		await seed(h.deps);
		expect(
			(
				await h.post(`/inbox/${OTHER}/reply`, {
					body: `Card ${TEST_CARD}`,
				})
			).status,
		).toBe(422);
		const unknown = await h.post(
			"/inbox/00000000-0000-4000-8000-00000000ffff/reply",
			{ body: "Hi" },
		);
		expect(unknown.status).toBe(404);
		// The other seeded contact has a call, but has never texted.
		const contacts = await h.get("/contacts");
		const pat = contacts.body.contacts.find(
			(c: { id: string }) => c.id !== OTHER,
		);
		const none = await h.post(`/inbox/${pat.id}/reply`, { body: "Hi" });
		expect(none.status).toBe(409);
		expect(none.body.error).toBe("nothing_to_reply_to");
		await recordInboundMessage(h.deps, {
			channel: "sms",
			provider: "sim",
			provider_message_id: "stop-9",
			from: "+14165550102",
			body: "STOP",
		});
		const stopped = await h.post(`/inbox/${OTHER}/reply`, { body: "Hi" });
		expect(stopped.status).toBe(409);
		expect(stopped.body.error).toBe("opted_out");
	});
});
