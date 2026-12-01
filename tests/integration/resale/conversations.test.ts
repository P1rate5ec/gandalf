import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	calls,
	contacts,
	negotiationEvents,
	negotiationPolicies,
	outboundMessages,
	productRequests,
	resaleMessages,
	resaleOfferEvents,
} from "../../../src/db/schema.js";
import { evaluateOffer } from "../../../src/services/negotiation.js";
import {
	closeConversation,
	conversationRecord,
	type InquiryInput,
	recordInquiry,
} from "../../../src/services/resale/conversations.js";
import { changeStock } from "../../../src/services/resale/stock.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { TEST_CARD } from "../services/support.js";
import {
	createResaleWorld,
	must,
	type ResaleWorld,
	stocked,
} from "./support.js";

let w: ResaleWorld;
let sku: string;
let product_id: string;
let item_id: string;
beforeEach(async () => {
	w = await createResaleWorld();
	({ sku, product_id, item_id } = await stocked(w, { quantity: 3 }));
});
afterEach(() => w.close());

/** List 120.00, target 108.00 (10%), minimum 95.00, three rounds. */
async function policy(over: Record<string, unknown> = {}) {
	await w.deps.db.insert(negotiationPolicies).values({
		version: 1,
		status: "active",
		approvedBy: "owner",
		approvedAt: w.deps.clock.now(),
		rules: {
			version: 1,
			currency: "CAD",
			category_rules: {
				furniture: { target_discount_bps: 1000, minimum_price_cents: 9500 },
			},
			escalation: {},
			required_terms: { validity_days: 3 },
			max_counter_rounds: 3,
			approval: "owner_required",
			...over,
		},
	});
}

function write(
	text: string,
	offer_minor: number | null = null,
	over: Partial<InquiryInput> & {
		quantity?: number;
		per?: "each" | "total";
	} = {},
) {
	const { quantity = 1, per = "each", ...rest } = over;
	return recordInquiry(w.deps, {
		conversation_id: null,
		sku,
		channel: "email",
		from: "buyer@example.test",
		contact_id: null,
		text,
		offer:
			offer_minor === null
				? null
				: {
						amount_minor: offer_minor,
						for: per,
						quantity,
						claimed_conditions: [],
						bundle_skus: [],
					},
		...rest,
	});
}
const events = () =>
	w.deps.db.select().from(resaleOfferEvents).orderBy(asc(resaleOfferEvents.id));

describe("a buyer who writes", () => {
	test("a question is answered from the record, as a draft in the outbox; nothing is sent", async () => {
		const out = must(await write(`is it there? card ${TEST_CARD}`));
		expect(out).toMatchObject({ decision: null, product_request_id: null });
		expect(out.reply).toContain("$120.00 CAD");
		const [message] = await w.deps.db.select().from(outboundMessages);
		expect(message).toMatchObject({
			id: out.outbound_message_id,
			status: "pending_approval",
			channel: "email",
			toAddress: "buyer@example.test",
			template: "resale_reply",
			sentAt: null,
		});
		expect(
			JSON.stringify(await w.deps.db.select().from(resaleMessages)),
		).not.toContain("4111");
		expect(
			JSON.stringify(await w.deps.db.select().from(auditEvents)),
		).not.toMatch(/buyer@|is it there/);
	});

	test("without an active policy an offer is not judged: the owner answers", async () => {
		const out = must(await write("would you take $100?", 10000));
		expect(out).toMatchObject({ decision: "disabled" });
		expect(out.reply).not.toMatch(/\d/);
	});

	test("an offer must be in the buyer's own words, in the product's currency", async () => {
		await policy();
		expect(await write("would you take less?", 10000)).toMatchObject({
			error: { code: "offer_not_in_text" },
		});
		expect(await events()).toEqual([]);
		const usd = must(await write("110 USD?", 11000));
		expect(usd).toMatchObject({
			decision: "escalate",
			reasons: ["other_currency"],
		});
		expect(usd.reply).not.toMatch(/\d/);
	});

	test("an accepted offer is a proposed agreement the owner has to approve", async () => {
		await policy();
		const out = must(
			await write("I offer $220 for two", 22000, { quantity: 2, per: "total" }),
		);
		expect(out.decision).toBe("accept");
		expect(out.reply).toMatch(/not final until the owner confirms/);
		const [request] = await w.deps.db.select().from(productRequests);
		expect(request).toMatchObject({
			id: out.product_request_id,
			kind: "proposed_agreement",
			status: "pending_owner_approval",
			unitPriceCents: 11000,
			quantity: 2,
			policyVersion: 1,
		});
	});

	test("a thing that is not for sale is neither priced nor judged", async () => {
		await policy();
		must(
			await changeStock(w.deps, { item_id, change: "write_off", quantity: 3 }),
		);
		const out = must(await write("$110?", 11000));
		expect(out).toMatchObject({ decision: null });
		expect(out.reply).toMatch(/not available/);
	});

	test("bad addresses, another product's conversation and a closed one are refused", async () => {
		expect(await write("hi", null, { from: "not an email" })).toMatchObject({
			error: { code: "bad_address" },
		});
		expect(
			await write("hi", null, { channel: "sms", from: "12" }),
		).toMatchObject({ error: { code: "bad_address" } });
		const { conversation_id } = must(await write("hi"));
		const other = await stocked(w, { title: "Lamp" });
		expect(
			await write("hi", null, { conversation_id, sku: other.sku }),
		).toMatchObject({ error: { code: "not_found" } });
		must(await closeConversation(w.deps, { conversation_id }));
		expect(await write("hi", null, { conversation_id })).toMatchObject({
			error: { code: "closed" },
		});
		expect(await write("hi", null, { sku: "NOPE" })).toMatchObject({
			error: { code: "unknown_product" },
		});
	});
});

describe("the minimum never leaks", () => {
	test("offers above and below the minimum get the same answers, word for word", async () => {
		await policy();
		const above = [
			must(await write("$96?", 9600)),
			must(await write("$97?", 9700)),
		];
		const below = [
			must(await write("$20?", 2000, { from: "b@example.test" })),
			must(await write("$21?", 2100, { from: "b@example.test" })),
		];
		expect(below.map((o) => [o.reply, o.decision, o.reasons])).toEqual(
			above.map((o) => [o.reply, o.decision, o.reasons]),
		);
		for (const o of [...above, ...below])
			expect(JSON.stringify(o)).not.toMatch(/95(\.00)?\b|9500|minimum|floor/i);
	});

	test("asking again with the same or a lower offer buys nothing, and the cap ends it", async () => {
		await policy();
		const first = must(await write("$90?", 9000));
		const again = must(await write("90?", 9000));
		const lower = must(await write("$80?", 8000));
		expect([again.reply, lower.reply]).toEqual([first.reply, first.reply]);
		const better = must(await write("$95?", 9500));
		expect(better.reply).not.toBe(first.reply);
		must(await write("$96?", 9600));
		const end = must(await write("$97?", 9700));
		expect(end).toMatchObject({ decision: "stopped" });
		expect(end.reply).not.toMatch(/\d/);
	});

	test("the same person in a new conversation, at a tied address, or after a call gets no new start", async () => {
		await policy();
		// R9 / D-145 (2026-11-30, test-day F-7): under owner_required the call no longer
		// counters (its event is an owner_decides escalation), so it no longer advances the
		// written ladder: was counter_round_2, counter_round_3. Written counters stay drafts the
		// owner approves before anything is sent.
		const [contact] = await w.deps.db
			.insert(contacts)
			.values({ fullName: "Pat" })
			.returning();
		const id = contact?.id ?? "";
		const [call] = await w.deps.db
			.insert(calls)
			.values({
				direction: "inbound",
				provider: "t",
				providerCallId: "c",
				contactId: id,
				startedAt: w.deps.clock.now(),
			})
			.returning();
		must(
			await evaluateOffer(w.deps, {
				call_id: call?.id ?? "",
				sku,
				quantity: 1,
				offered_unit_price_cents: 9000,
				claimed_conditions: [],
				bundle_skus: [],
			}),
		);
		const one = must(await write("$91?", 9100, { contact_id: id }));
		const two = must(
			await write("$92?", 9200, { contact_id: id, from: "other@example.test" }),
		);
		expect([one, two].map((o) => o.reasons[0])).toEqual([
			"counter_round_1",
			"counter_round_2",
		]);
		expect(await w.deps.db.select().from(negotiationEvents)).toHaveLength(1);
		const drafts = await w.deps.db.select().from(outboundMessages);
		for (const o of [one, two])
			expect(drafts.find((m) => m.id === o.outbound_message_id)).toMatchObject({
				status: "pending_approval",
				sentAt: null,
			});
	});

	test("a call that countered under auto_within_policy still advances the written ladder", async () => {
		await policy({ approval: "auto_within_policy" });
		const [contact] = await w.deps.db
			.insert(contacts)
			.values({ fullName: "Pat" })
			.returning();
		const id = contact?.id ?? "";
		const [call] = await w.deps.db
			.insert(calls)
			.values({
				direction: "inbound",
				provider: "t",
				providerCallId: "c",
				contactId: id,
				startedAt: w.deps.clock.now(),
			})
			.returning();
		const spoken = must(
			await evaluateOffer(w.deps, {
				call_id: call?.id ?? "",
				sku,
				quantity: 1,
				offered_unit_price_cents: 9000,
				claimed_conditions: [],
				bundle_skus: [],
			}),
		);
		expect(spoken.decision.kind).toBe("counter");
		const one = must(await write("$91?", 9100, { contact_id: id }));
		const two = must(
			await write("$92?", 9200, { contact_id: id, from: "other@example.test" }),
		);
		expect([one, two].map((o) => o.reasons[0])).toEqual([
			"counter_round_2",
			"counter_round_3",
		]);
	});

	test("many invented people together reach the product's own cap and learn no more", async () => {
		await w.close();
		w = await createResaleWorld();
		({ sku, product_id, item_id } = await stocked(w));
		await policy();
		const answers = [];
		for (let i = 0; i < w.deps.config.resale.offer_cap_per_product + 3; i++)
			answers.push(
				must(
					await write(`$${80 + i}?`, (80 + i) * 100, {
						from: `p${i}@example.test`,
					}),
				),
			);
		const stopped = answers.slice(w.deps.config.resale.offer_cap_per_product);
		expect(stopped.map((o) => [o.decision, o.reasons])).toEqual(
			stopped.map(() => ["stopped", ["product_offer_cap"]]),
		);
		expect(new Set(answers.slice(0, 12).map((o) => o.reply)).size).toBe(1);
		expect(
			await w.deps.db
				.select()
				.from(resaleOfferEvents)
				.where(eq(resaleOfferEvents.productId, product_id)),
		).toHaveLength(15);
		w.deps.clock.advance(8 * 86_400_000);
		expect(
			must(await write("$81?", 8100, { from: "late@example.test" })).decision,
		).toBe("counter");
	});

	test("what the owner's page may see (below the minimum) is in no reply and no result", async () => {
		await policy();
		const out = must(await write("$20?", 2000));
		const record = await conversationRecord(w.deps, out.conversation_id);
		expect(record?.offers[0]?.result).toMatchObject({ below_minimum: true });
		expect(JSON.stringify(out)).not.toContain("below");
	});
});

test("erasing a contact takes their words and address out of every conversation and draft", async () => {
	const [contact] = await w.deps.db
		.insert(contacts)
		.values({ fullName: "Pat", email: "pat@example.test" })
		.returning();
	must(
		await write("my private words", null, {
			contact_id: contact?.id ?? "",
			from: "pat@example.test",
		}),
	);
	must(await write("other private words", null, { from: "Pat@example.test" }));
	await deleteContactData(w.deps, contact?.id ?? "", "owner");
	const all = JSON.stringify([
		await w.deps.db.select().from(resaleMessages),
		await w.deps.db.select().from(outboundMessages),
		await w.deps.db.select().from(productRequests),
	]);
	expect(all).not.toMatch(/private words|pat@example/i);
	expect(
		(await w.deps.db.select().from(outboundMessages)).map((m) => m.status),
	).toEqual(["cancelled", "cancelled"]);
});
