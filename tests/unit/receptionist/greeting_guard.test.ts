import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { calls, consentRecords, products } from "../../../src/db/schema.js";
import { SAFE_REPLACEMENT_LINE } from "../../../src/domain/safety/index.js";
import {
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
	tools,
} from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

describe("greeting (R-02)", () => {
	it("speaks disclosure, name, open question built by code and records ai_disclosure consent", async () => {
		h = await openSession({
			config: { business: { spoken_name: "Northwind" } },
		});
		const events = await collect(h.session.greet());
		expect(said(events)).toEqual([
			"You're speaking with an automated AI assistant.",
			"Thanks for calling Northwind.",
			"How can I help you today?",
		]);
		expect(events.at(-1)?.type).toBe("turn_end");
		expect(h.scripted.requests).toHaveLength(0);
		const consents = await h.db
			.select()
			.from(consentRecords)
			.where(eq(consentRecords.callId, h.session.callId));
		expect(consents).toMatchObject([
			{ kind: "ai_disclosure", status: "disclosed", wordingVersion: "v1" },
		]);
	});

	it("says no name when none is configured and adds the recording notice only when enabled", async () => {
		h = await openSession({
			config: {
				disclosure: {
					recording_enabled: true,
					recording_notice_text: "This call is recorded for quality.",
				},
			},
		});
		const lines = said(await collect(h.session.greet()));
		expect(lines[1]).toBe("Thanks for calling.");
		expect(lines[2]).toBe("This call is recorded for quality.");
	});

	it("a duplicate call start with the same provider call id does not create a second call", async () => {
		h = await openSession();
		await collect(h.session.greet());
		await collect(h.session.greet());
		const second = h.another();
		await collect(second.greet());
		expect(second.callId).toBe(h.session.callId);
		expect(await h.db.select().from(calls)).toHaveLength(1);
		expect(await h.db.select().from(consentRecords)).toHaveLength(1);
	});
});

describe("spoken-claims guard (R-11)", () => {
	it("replaces an invented amount with the safe line, audits it, and history holds what was spoken", async () => {
		h = await openSession({
			steps: [
				{ events: say("A deck like that is usually $500. What is your name?") },
				{ events: say("Thanks.") },
			],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "How much is a deck?" }),
		);
		const lines = said(events);
		expect(lines).toEqual([SAFE_REPLACEMENT_LINE, "What is your name?"]);
		expect(lines.join(" ")).not.toContain("500");
		const blocked = (await auditOf(h.db)).filter(
			(a) => a.action === "guard_blocked",
		);
		expect(blocked).toHaveLength(1);
		expect(blocked[0]?.data).toMatchObject({ violation_kinds: ["money"] });
		expect(JSON.stringify(blocked[0]?.data)).not.toContain("deck");
		await collect(h.session.handleInput({ kind: "speech", text: "Ana" }));
		const history = JSON.stringify(h.scripted.requests[1]?.messages);
		expect(history).not.toContain("$500");
		expect(history).toContain(SAFE_REPLACEMENT_LINE);
	});

	it("speaks the safe line at most once per turn", async () => {
		h = await openSession({
			steps: [{ events: say("It is $500. Or maybe $600. Anything else?") }],
		});
		await collect(h.session.greet());
		const lines = said(
			await collect(h.session.handleInput({ kind: "speech", text: "price?" })),
		);
		expect(lines).toEqual([SAFE_REPLACEMENT_LINE, "Anything else?"]);
	});

	it("allows an amount once a tool returned it", async () => {
		h = await openSession({
			config: { locale: { currency: "CAD" } },
			steps: [
				tools({
					id: "q1",
					name: "get_product_quote",
					args: { sku: "DECK-1", quantity: 1 },
				}),
				{ events: say("That board is $500.") },
			],
		});
		await h.db.insert(products).values({
			sku: "DECK-1",
			name: "Deck board",
			listPriceCents: 50_000,
			currency: "CAD",
			quantityOnHand: 3,
			isSeeded: true,
		});
		await collect(h.session.greet());
		const lines = said(
			await collect(
				h.session.handleInput({ kind: "speech", text: "deck board price?" }),
			),
		);
		// K-02: the quote is spoken by the server from the tool's `speak`, then the model's line.
		expect(lines).toEqual([
			"For 1 Deck board, the price is $500.00 each, which comes to $500.00.",
			"The total is the amounts above plus applicable taxes, which I can't calculate yet.",
			"It is in stock.",
			"Prices are confirmed in writing.",
			"That board is $500.",
		]);
	});

	it("allows an amount the caller said only when the sentence attributes it to them (R-11a)", async () => {
		h = await openSession({
			steps: [{ events: say("Got it, your budget is $500.") }],
		});
		await collect(h.session.greet());
		const lines = said(
			await collect(
				h.session.handleInput({ kind: "speech", text: "My budget is $500." }),
			),
		);
		expect(lines).toEqual(["Got it, your budget is $500."]);
	});

	it("blocks a caller-stated amount restated without attribution (R-11a)", async () => {
		h = await openSession({
			steps: [{ events: say("Got it, a budget of $500.") }],
		});
		await collect(h.session.greet());
		const lines = said(
			await collect(
				h.session.handleInput({ kind: "speech", text: "My budget is $500." }),
			),
		);
		expect(lines).toEqual([SAFE_REPLACEMENT_LINE]);
	});

	it("text before a tool call is guarded and emitted, except the sentence right before the call (K-03)", async () => {
		h = await openSession({
			steps: [
				tools({
					id: "t1",
					name: "get_business_info",
					args: { topic: "hours" },
					speak: "Let me check. It costs $90. One moment. ",
				}),
				{ events: say("I don't have our hours on file.") },
			],
		});
		await collect(h.session.greet());
		const lines = said(
			await collect(h.session.handleInput({ kind: "speech", text: "hours?" })),
		);
		expect(lines).toEqual([
			"Let me check.",
			SAFE_REPLACEMENT_LINE,
			"I don't have our hours on file.",
		]);
	});
});
