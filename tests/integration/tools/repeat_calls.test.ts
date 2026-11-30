// P6b-1: the model repeats a side-effecting request with a NEW tool_call_id on the same call (a
// regenerated turn). Layer L1 (the (call_id, tool_call_id) claim) does not see that repeat; each
// test below states what the tool itself must do instead (docs/audits/2026-11-30-idempotency-audit.md,
// sections 0 and 4). Fictional data only: 555-01xx numbers, example skus.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	negotiationEvents,
	negotiationPolicies,
	outboundMessages,
	ownerAlerts,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import type { ToolResult } from "../../../src/tools/registry.js";
import { SCHEDULING_CONFIG } from "../services/support.js";
import { CallHarness } from "./harness.js";

const SLOT = "2030-01-08T15:00:00.000Z";
const NEW_SLOT = "2030-01-09T16:00:00.000Z";
const TRANSFER_TARGET = "+14165550177";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

async function open(config: unknown = {}): Promise<CallHarness> {
	h = await CallHarness.open({ config });
	return h;
}

const count = (actions: string[], action: string) =>
	actions.filter((a) => a === action).length;

const kinds = (result: ToolResult) =>
	(result.effects ?? []).map((effect) => effect.type);

describe("transfer_to_human repeated on the call", () => {
	test("a second transfer while one is under way makes no second transfer effect or record, and says one is in progress", async () => {
		const c = await open({
			handoff: { transfer_target_e164: TRANSFER_TARGET },
		});
		const first = await c.tool(
			"transfer_to_human",
			{ reason: "caller_request" },
			"tc-transfer-1",
		);
		expect(first).toMatchObject({ status: "ok", code: "transferring" });
		expect(kinds(first)).toContain("transfer");
		const tasksBefore = (await c.tasks()).length;

		const again = await c.tool(
			"transfer_to_human",
			{ reason: "caller_request" },
			"tc-transfer-2",
		);
		// No second dial-out: the carrier layer acts on a `transfer` effect.
		expect(kinds(again)).not.toContain("transfer");
		// There is no handoff table: the transfer's records are its audit row (and no task).
		expect(count(await c.auditActions(), "transfer_requested")).toBe(1);
		expect(await c.tasks()).toHaveLength(tasksBefore);
		expect(again.code).toBe("transfer_in_progress");
		expect(again.speak).toBeDefined();
	});
});

describe("book_appointment repeated on the call", () => {
	test("a second confirmed booking for the same caller, slot and type returns the existing booking and adds no row", async () => {
		const c = await open(SCHEDULING_CONFIG);
		await c.saveContact();
		const args = { starts_at: SLOT, purpose: "deck estimate" };
		const first = await c.proposeAndConfirm("book_appointment", args);
		expect(first.status).toBe("ok");
		const booked = first.data?.appointment_id;
		expect(typeof booked).toBe("string");

		// A regenerated turn: the same request under a fresh tool_call_id, agreed to again.
		const again = await c.proposeAndConfirm("book_appointment", args);
		expect(await c.appointmentsForCall(c.callId)).toHaveLength(1);
		expect(again).toMatchObject({
			status: "ok",
			data: { appointment_id: booked },
		});
		expect(again.code).not.toBe("slot_taken");
	});
});

describe("cancel and reschedule repeated on the call", () => {
	test("cancelling the visit this call already cancelled changes nothing and says it is already cancelled", async () => {
		const c = await open(SCHEDULING_CONFIG);
		await c.saveContact();
		await c.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "deck estimate",
		});
		const cancelled = await c.proposeAndConfirm("cancel_appointment", {});
		expect(cancelled.status).toBe("ok");

		const again = await c.proposeAndConfirm("cancel_appointment", {});
		const rows = await c.appointmentsForCall(c.callId);
		expect(rows.map((r) => r.status)).toEqual(["cancelled"]);
		expect(
			(await c.tasks()).filter((t) => t.kind === "appointment_change_notice"),
		).toHaveLength(1);
		expect(count(await c.auditActions(), "appointment_cancelled")).toBe(1);
		expect(again).toMatchObject({ status: "ok", code: "already_cancelled" });
	});

	test("moving the visit again to the slot this call already moved it to makes no second move and says it is already there", async () => {
		const c = await open(SCHEDULING_CONFIG);
		await c.saveContact();
		await c.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "deck estimate",
		});
		const moved = await c.proposeAndConfirm("reschedule_appointment", {
			new_starts_at: NEW_SLOT,
		});
		expect(moved.status).toBe("ok");

		const again = await c.proposeAndConfirm("reschedule_appointment", {
			new_starts_at: NEW_SLOT,
		});
		const rows = await c.appointmentsForCall(c.callId);
		// The original (cancelled) and the one move (booked): no third row.
		expect(rows).toHaveLength(2);
		expect(
			rows
				.filter((r) => r.status === "booked")
				.map((r) => r.startsAt.toISOString()),
		).toEqual([NEW_SLOT]);
		expect(
			(await c.tasks()).filter((t) => t.kind === "appointment_change_notice"),
		).toHaveLength(1);
		expect(count(await c.auditActions(), "appointment_rescheduled")).toBe(1);
		expect(again).toMatchObject({ status: "ok", code: "already_rescheduled" });
	});
});

describe("report_urgent_situation repeated on the call (characterization)", () => {
	test("two reports under two tool_call_ids queue one owner alert and one urgent task", async () => {
		const c = await open({
			emergency: { script_text: "Hang up and call 911 now." },
		});
		const first = await c.tool(
			"report_urgent_situation",
			{ summary: "Smells gas in the basement." },
			"tc-urgent-1",
		);
		const again = await c.tool(
			"report_urgent_situation",
			{ summary: "Smells gas in the basement." },
			"tc-urgent-2",
		);
		expect(first).toMatchObject({ status: "ok", code: "urgent_flagged" });
		expect(again).toMatchObject({ status: "ok", code: "urgent_flagged" });
		expect(
			await c.deps.db
				.select()
				.from(ownerAlerts)
				.where(eq(ownerAlerts.callId, c.callId)),
		).toHaveLength(1);
		expect(count(await c.auditActions(), "owner_alert_queued")).toBe(1);
		expect((await c.tasks()).filter((t) => t.kind === "urgent")).toHaveLength(
			1,
		);
	});
});

describe("request_confirmation_message repeated on the call (characterization)", () => {
	test("two requests under two tool_call_ids queue one message", async () => {
		const c = await open({ messaging: { enabled: true } });
		await c.saveContact();
		const first = await c.tool(
			"request_confirmation_message",
			{ channel: "sms" },
			"tc-message-1",
		);
		const again = await c.tool(
			"request_confirmation_message",
			{ channel: "sms" },
			"tc-message-2",
		);
		expect(first).toMatchObject({ status: "ok", code: "queued_for_approval" });
		expect(again).toMatchObject({ status: "ok", code: "queued_for_approval" });
		const queued = await c.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.callId, c.callId));
		expect(queued).toHaveLength(1);
		expect(queued[0]).toMatchObject({
			status: "pending_approval",
			sentAt: null,
		});
	});
});

const TILE = {
	sku: "TILE-01",
	name: "Slate Tile",
	category: "tile",
	listPriceCents: 10_000,
	currency: "CAD",
	quantityOnHand: 40,
};

describe("request_product_hold repeated on the call", () => {
	test("a second confirmed hold for the same product and quantity adds no product request and returns the existing hold", async () => {
		const c = await open();
		await c.deps.db.insert(products).values(TILE);
		await c.saveContact();
		const args = { sku: "TILE-01", quantity: 5 };
		const first = await c.proposeAndConfirm("request_product_hold", args);
		expect(first).toMatchObject({ status: "ok", code: "hold_requested" });

		const again = await c.proposeAndConfirm("request_product_hold", args);
		const holds = await c.deps.db
			.select()
			.from(productRequests)
			.where(eq(productRequests.callId, c.callId));
		expect(holds).toHaveLength(1);
		expect(count(await c.auditActions(), "hold_requested")).toBe(1);
		expect(
			(await c.tasks()).filter((t) => t.kind === "follow_up"),
		).toHaveLength(1);
		expect(again.status).toBe("ok");
		expect(["hold_requested", "hold_already_requested"]).toContain(again.code);
	});
});

/** The owner-approved policy of catalog_negotiation.test.ts (two counter rounds). */
const POLICY = {
	version: 3,
	currency: "CAD",
	category_rules: {
		tile: { minimum_price_cents: 8_100, max_discount_bps: 1_900 },
	},
	escalation: { quantity_above: 100 },
	required_terms: { validity_days: 7, deposit_bps: 2_500 },
	approval: "owner_required",
	max_counter_rounds: 2,
};

async function negotiating(): Promise<CallHarness> {
	const c = await open();
	await c.deps.db.insert(products).values(TILE);
	await c.deps.db.insert(negotiationPolicies).values({
		version: 3,
		status: "active",
		rules: POLICY,
		approvedBy: "owner",
		approvedAt: c.deps.clock.now(),
	});
	return c;
}

const offer = (price: string) => ({
	sku: "TILE-01",
	quantity: 2,
	offered_unit_price: price,
});

describe("evaluate_offer repeated on the call (owner-approved policy active)", () => {
	test("the same offer repeated in a regenerated turn uses no counter round", async () => {
		const c = await negotiating();
		await c.callerSays("would you take fifty each");
		const first = await c.tool("evaluate_offer", offer("50"), "tc-offer-1");
		expect(first).toMatchObject({ status: "ok", code: "counter" });
		// The model regenerates its turn: same offer, new tool_call_id, no new caller words.
		const again = await c.tool("evaluate_offer", offer("50"), "tc-offer-2");
		expect(again).toMatchObject({ status: "ok", code: "counter" });
		expect(again.data).toEqual(first.data);

		// Round two is still the caller's: a new, different offer gets the second counter,
		// and only the one after it escalates (max_counter_rounds = 2).
		await c.callerSays("fifty-one then");
		const second = await c.tool("evaluate_offer", offer("51"), "tc-offer-3");
		await c.callerSays("fifty-two, last try");
		const third = await c.tool("evaluate_offer", offer("52"), "tc-offer-4");
		expect([second.code, third.code]).toEqual(["counter", "escalated"]);
	});

	test("an accepted offer repeated in a regenerated turn makes no second proposed agreement", async () => {
		const c = await negotiating();
		await c.callerSays("I'll pay the full hundred each");
		const first = await c.tool("evaluate_offer", offer("100"), "tc-offer-1");
		expect(first).toMatchObject({ status: "ok", code: "proposed_agreement" });
		const again = await c.tool("evaluate_offer", offer("100"), "tc-offer-2");
		const agreements = await c.deps.db
			.select()
			.from(productRequests)
			.where(eq(productRequests.kind, "proposed_agreement"));
		expect(agreements).toHaveLength(1);
		expect(
			(
				await c.deps.db
					.select()
					.from(negotiationEvents)
					.where(eq(negotiationEvents.callId, c.callId))
			).filter((e) => e.decision === "accept"),
		).toHaveLength(1);
		expect(
			(await c.tasks()).filter((t) => t.kind === "offer_review"),
		).toHaveLength(1);
		expect(again).toMatchObject({ status: "ok", code: "proposed_agreement" });
	});
});
