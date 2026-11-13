import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	appointments,
	calls,
	contacts,
	negotiationPolicies,
	outboundMessages,
	productRequests,
	products,
	tasks,
} from "../../../src/db/schema.js";
import { bookAppointment } from "../../../src/services/booking.js";
import { saveConfirmedCallerDetails } from "../../../src/services/contacts.js";
import { parseMajorUnitsToCents } from "../../../src/tools/public/money_input.js";
import { SCHEDULING_CONFIG } from "../services/support.js";
import { CallHarness } from "./harness.js";

let h: CallHarness;
const closed = new WeakSet<CallHarness>();
afterEach(async () => {
	// Some tests reopen h with another config; each harness is closed once.
	if (h !== undefined && !closed.has(h)) {
		closed.add(h);
		await h.deps.close();
	}
});

const SLOT = "2030-01-08T15:00:00.000Z";

describe("get_business_info", () => {
	test("approved answer or unknown, never a guess", async () => {
		h = await CallHarness.open({
			config: { topics: { hours: { answer: "Weekdays 8 to 5." } } },
		});
		expect(await h.tool("get_business_info", { topic: "hours" })).toMatchObject(
			{ status: "ok", speak: "Weekdays 8 to 5." },
		);
		expect(
			await h.tool("get_business_info", { topic: "warranty" }),
		).toMatchObject({ status: "unknown", code: "not_configured" });
	});
});

describe("save_caller_details + confirm_action (R-05, R-06)", () => {
	test("commit without a new caller turn is refused; after one it saves", async () => {
		h = await CallHarness.open({
			config: { locale: { default_country: "CA" } },
		});
		const proposed = await h.tool("save_caller_details", {
			full_name: "ana lima",
			phone: "416 555 0101",
			email: "ana at example dot com",
		});
		expect(proposed.status).toBe("needs_confirmation");
		expect(proposed.speak).toContain("Ana Lima");
		expect(proposed.speak).toContain("Is that right?");
		const id = proposed.data?.confirmation_id;
		expect(
			await h.tool("confirm_action", { confirmation_id: id }),
		).toMatchObject({
			status: "refused",
			code: "no_caller_turn_since_read_back",
		});
		expect(await h.deps.db.select().from(contacts)).toHaveLength(0);
		await h.callerSays("yes");
		expect(
			await h.tool("confirm_action", { confirmation_id: id }),
		).toMatchObject({ status: "ok" });
		const [contact] = await h.deps.db.select().from(contacts);
		expect(contact).toMatchObject({
			fullName: "Ana Lima",
			phoneE164: "+14165550101",
			email: "ana@example.com",
		});
		expect(
			await h.tool("confirm_action", { confirmation_id: id }),
		).toMatchObject({ status: "refused", code: "already_resolved" });
	});

	test("invalid fields are named; caller-ID phone is used on request", async () => {
		h = await CallHarness.open();
		expect(
			await h.tool("save_caller_details", {
				email: "not an email",
				full_name: "Bo",
			}),
		).toMatchObject({
			status: "needs_correction",
			data: { fields: ["email"] },
		});
		const proposed = await h.tool("save_caller_details", {
			use_caller_id_as_phone: true,
		});
		expect(proposed.speak).toContain("4 1 6, 5 5 5, 0 1 0 1");
	});

	test("country-unknown digits matching the caller ID become the caller's E.164", async () => {
		h = await CallHarness.open();
		const result = await h.proposeAndConfirm("save_caller_details", {
			full_name: "Bo",
			phone: "416 555 0101",
		});
		expect(result.status).toBe("ok");
		const [contact] = await h.deps.db.select().from(contacts);
		expect(contact?.phoneE164).toBe("+14165550101");
	});

	test("low confidence forces keypad: the model cannot confirm, 1 confirms, 2 declines", async () => {
		h = await CallHarness.open();
		await h.callerSays("my name is Ana", 0.3);
		const proposed = await h.tool("save_caller_details", { full_name: "Ana" });
		expect(proposed.speak).toContain("press 1");
		expect(proposed.data?.confirmation_mode).toBe("keypad");
		await h.callerSays("yes", 0.3);
		expect(
			await h.tool("confirm_action", {
				confirmation_id: proposed.data?.confirmation_id,
			}),
		).toMatchObject({ status: "refused", code: "dtmf_required" });
		expect(await h.dtmf("1")).toMatchObject({ status: "ok" });
		expect((await h.deps.db.select().from(contacts))[0]?.fullName).toBe("Ana");

		await h.callerSays("change my email", 0.2);
		const second = await h.tool("save_caller_details", {
			email: "ana@example.com",
		});
		expect(second.data?.confirmation_mode).toBe("keypad");
		expect(await h.dtmf("2")).toMatchObject({
			status: "refused",
			code: "dtmf_declined",
		});
		expect((await h.deps.db.select().from(contacts))[0]?.email).toBeNull();
		expect(await h.dtmf("1")).toMatchObject({
			status: "refused",
			code: "no_pending_action",
		});
	});

	test("an invalid keypad digit changes nothing", async () => {
		h = await CallHarness.open();
		await h.callerSays("Ana", 0.1);
		await h.tool("save_caller_details", { full_name: "Ana" });
		expect(await h.dtmf("7")).toMatchObject({
			status: "refused",
			code: "dtmf_invalid",
		});
		expect(await h.dtmf("1")).toMatchObject({ status: "ok" });
	});
});

describe("create_lead", () => {
	test("never blocks on missing contact details and reports what to ask next", async () => {
		h = await CallHarness.open();
		const result = await h.tool("create_lead", {
			kind: "construction",
			job_type: "deck",
			wants_estimate: true,
		});
		expect(result).toMatchObject({
			status: "ok",
			data: {
				missing: ["location", "timing"],
				contact_details_confirmed: false,
				estimate_requested: true,
			},
		});
		expect(await h.tool("create_lead", { kind: "construction" })).toMatchObject(
			{ status: "needs_correction" },
		);
	});
});

describe("appointments", () => {
	test("find_appointment_slots is unavailable when scheduling is not configured", async () => {
		h = await CallHarness.open();
		expect(await h.tool("find_appointment_slots", {})).toEqual({
			status: "unavailable",
			code: "scheduling_not_configured",
		});
	});

	test("find, then book with read-back and confirmation", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		const slots = await h.tool("find_appointment_slots", {
			from_date: "2030-01-08",
			to_date: "2030-01-08",
		});
		const list = slots.data?.slots as { starts_at: string; label: string }[];
		expect(list).toHaveLength(5);
		expect(list[0]?.starts_at).toBe("2030-01-08T14:00:00.000Z");
		expect(list[1]?.starts_at).toBe(SLOT);
		expect(slots.speak).toContain("Tuesday, January 8th at 9:00 AM");
		expect(
			await h.tool("book_appointment", {
				starts_at: SLOT,
				purpose: "deck estimate",
			}),
		).toMatchObject({ status: "refused", code: "needs_contact_details" });
		await h.saveContact();
		const proposed = await h.tool("book_appointment", {
			starts_at: SLOT,
			purpose: "deck estimate",
		});
		expect(proposed.speak).toContain("Tuesday, January 8th at 10:00 AM");
		// Same caller turn: refused.
		expect(
			await h.tool("confirm_action", {
				confirmation_id: proposed.data?.confirmation_id,
			}),
		).toMatchObject({
			status: "refused",
			code: "no_caller_turn_since_read_back",
		});
		await h.callerSays("yes please");
		expect(
			await h.tool("confirm_action", {
				confirmation_id: proposed.data?.confirmation_id,
			}),
		).toMatchObject({
			status: "ok",
			speak: "You're booked for Tuesday, January 8th at 10:00 AM.",
		});
		expect(await h.deps.db.select().from(appointments)).toHaveLength(1);
	});

	test("slot taken between read-back and confirmation: unavailable with fresh alternatives", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		await h.saveContact();
		const proposed = await h.tool("book_appointment", {
			starts_at: SLOT,
			purpose: "estimate",
		});
		const other = await h.otherCall("call-2", "+14165550202");
		const saved = await saveConfirmedCallerDetails(h.deps, other.callId, {
			full_name: "Ben",
			phone_e164: "+14165550202",
		});
		await bookAppointment(h.deps, {
			call_id: other.callId,
			contact_id: saved.contact_id,
			starts_at: new Date(SLOT),
			purpose: "x",
		});
		await h.callerSays("yes");
		const result = await h.tool("confirm_action", {
			confirmation_id: proposed.data?.confirmation_id,
		});
		expect(result).toMatchObject({ status: "unavailable", code: "slot_taken" });
		expect(
			((result.data?.alternatives ?? []) as unknown[]).length,
		).toBeGreaterThan(0);
		expect(result.speak).toContain("no longer available");
	});

	test("get_my_appointments, reschedule and cancel for the caller's own appointment", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		await h.saveContact();
		await h.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "estimate",
		});
		const mine = await h.tool("get_my_appointments", {});
		const [appt] = (mine.data?.appointments ?? []) as {
			appointment_id: string;
		}[];
		if (!appt) throw new Error("no appointment");
		const moved = await h.proposeAndConfirm("reschedule_appointment", {
			appointment_id: appt.appointment_id,
			new_starts_at: "2030-01-08T16:00:00.000Z",
		});
		expect(moved).toMatchObject({
			status: "ok",
			speak: "Done. Your appointment is now Tuesday, January 8th at 11:00 AM.",
		});
		const after = await h.tool("get_my_appointments", {});
		const [movedAppt] = (after.data?.appointments ?? []) as {
			appointment_id: string;
		}[];
		if (!movedAppt) throw new Error("moved");
		expect(
			await h.proposeAndConfirm("cancel_appointment", {
				appointment_id: movedAppt.appointment_id,
			}),
		).toMatchObject({ status: "ok", code: "cancelled" });
		expect(
			(await h.tool("get_my_appointments", {})).data?.appointments,
		).toEqual([]);
	});

	test("no caller ID: get_my_appointments is unavailable", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG, from: null });
		expect(await h.tool("get_my_appointments", {})).toEqual({
			status: "unavailable",
			code: "no_caller_id",
		});
	});
});

describe("catalog tools", () => {
	async function seeded(config: unknown = {}) {
		h = await CallHarness.open({ config });
		await h.deps.db.insert(products).values([
			{
				sku: "TILE-01",
				name: "Slate Tile",
				category: "tile",
				listPriceCents: 10_000,
				currency: "CAD",
				quantityOnHand: 40,
			},
			{ sku: "TILE-02", name: "Marble Tile", category: "tile" },
		]);
	}

	test("search_products, then a quote with every cents field and the server's wording", async () => {
		await seeded({
			pricing: {
				fees: [
					{
						id: "delivery",
						label: "Delivery fee",
						amount_cents: 2500,
						applies_to: "order",
					},
				],
			},
		});
		const found = await h.tool("search_products", { query: "slate" });
		expect(found).toMatchObject({
			status: "ok",
			data: { products: [{ sku: "TILE-01", has_price: true }] },
		});
		expect(await h.tool("search_products", { query: "granite" })).toMatchObject(
			{ status: "unknown", code: "no_match" },
		);
		const quote = await h.tool("get_product_quote", {
			sku: "TILE-01",
			quantity: 2,
		});
		expect(quote).toMatchObject({
			status: "ok",
			data: {
				unit_price_cents: 10_000,
				subtotal_cents: 20_000,
				total_cents: null,
				currency: "CAD",
			},
		});
		expect(quote.speak).toContain("$100.00 each");
		expect(quote.speak).toContain("delivery fee of $25.00");
		expect(quote.speak).toMatch(
			/plus applicable taxes.* Prices are confirmed in writing\.$/,
		);
		expect(
			await h.tool("get_product_quote", { sku: "TILE-02", quantity: 1 }),
		).toMatchObject({ status: "unknown", code: "price_unknown" });
		expect(
			await h.tool("get_product_quote", { sku: "NONE", quantity: 1 }),
		).toMatchObject({ status: "unknown", code: "unknown_product" });
	});

	test("request_product_hold needs a confirmed contact and says it is only a request", async () => {
		await seeded();
		expect(
			await h.tool("request_product_hold", { sku: "TILE-01", quantity: 3 }),
		).toMatchObject({ code: "needs_contact_details" });
		await h.saveContact();
		const result = await h.proposeAndConfirm("request_product_hold", {
			sku: "TILE-01",
			quantity: 3,
		});
		expect(result.status).toBe("ok");
		expect(result.speak).toMatch(/not a guaranteed reservation/);
		expect(await h.deps.db.select().from(productRequests)).toHaveLength(1);
	});

	test("evaluate_offer: string parsing of the price, disabled wording, and stopped after a transfer request", async () => {
		await seeded();
		for (const bad of ["85.555", "-5", "abc", "1e3", 1e21, "0"]) {
			expect(
				await h.tool("evaluate_offer", {
					sku: "TILE-01",
					quantity: 1,
					offered_unit_price: bad,
				}),
			).toMatchObject({ status: "needs_correction", code: "invalid_amount" });
		}
		const disabled = await h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 1,
			offered_unit_price: "90",
		});
		expect(disabled).toMatchObject({
			status: "unavailable",
			code: "negotiation_disabled",
		});
		expect(disabled.speak).toMatch(/pass your offer to the owner/);

		await h.deps.db.insert(negotiationPolicies).values({
			version: 1,
			status: "active",
			approvedBy: "owner",
			approvedAt: h.deps.clock.now(),
			rules: {
				version: 1,
				currency: "CAD",
				category_rules: {
					tile: { minimum_price_cents: 8_100, max_discount_bps: 1_900 },
				},
				required_terms: { validity_days: 7 },
				approval: "owner_required",
			},
		});
		const counter = await h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 3,
			offered_unit_price: "80",
		});
		expect(counter).toMatchObject({
			status: "ok",
			code: "counter",
			data: { unit_price_cents: 10_000 },
		});
		expect(counter.speak).toBe(
			"The best I can offer is $100.00 each, which comes to $300.00 for 3. Prices are confirmed in writing.",
		);
		expect(JSON.stringify(counter)).not.toMatch(/8100|81\.00/);
		const accept = await h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 3,
			offered_unit_price: 100,
		});
		expect(accept).toMatchObject({ status: "ok", code: "proposed_agreement" });
		expect(accept.speak).toMatch(
			/owner needs to confirm it before it's final\. Prices are confirmed in writing\.$/,
		);
		await h.tool("transfer_to_human", { reason: "caller_request" });
		expect(
			await h.tool("evaluate_offer", {
				sku: "TILE-01",
				quantity: 3,
				offered_unit_price: 100,
			}),
		).toMatchObject({ status: "refused", code: "negotiation_stopped" });
	});

	test("parseMajorUnitsToCents does exact string conversion", () => {
		expect(parseMajorUnitsToCents("85")).toEqual({ ok: true, value: 8500 });
		expect(parseMajorUnitsToCents("85.5")).toEqual({ ok: true, value: 8550 });
		expect(parseMajorUnitsToCents(0.29)).toEqual({ ok: true, value: 29 });
		expect(parseMajorUnitsToCents("$1,249.99")).toEqual({
			ok: true,
			value: 124_999,
		});
		expect(parseMajorUnitsToCents(0.1 + 0.2).ok).toBe(false);
	});
});

describe("callback, messages, transfer, urgent, end", () => {
	test("request_callback is one task per call", async () => {
		h = await CallHarness.open();
		await h.tool("request_callback", { reason: "roof" });
		await h.tool("request_callback", {
			reason: "roof and gutters",
			preferred_time_text: "after 5",
		});
		const rows = await h.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "callback"));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.body).toContain("after 5");
	});

	test("request_confirmation_message: disabled by default; enabled queues for approval, never sends", async () => {
		h = await CallHarness.open();
		expect(
			await h.tool("request_confirmation_message", { channel: "sms" }),
		).toEqual({ status: "unavailable", code: "messaging_not_enabled" });
		closed.add(h);
		await h.deps.close();
		h = await CallHarness.open({ config: { messaging: { enabled: true } } });
		expect(
			await h.tool("request_confirmation_message", { channel: "sms" }),
		).toMatchObject({ code: "needs_contact_details" });
		await h.saveContact();
		const queued = await h.tool("request_confirmation_message", {
			channel: "sms",
		});
		expect(queued).toMatchObject({ status: "ok", code: "queued_for_approval" });
		expect(queued.speak).not.toMatch(/\bsent\b(?! to you once)/);
		const [message] = await h.deps.db.select().from(outboundMessages);
		expect(message).toMatchObject({
			status: "pending_approval",
			toAddress: "+14165550101",
			sentAt: null,
		});
	});

	test("transfer_to_human: no target means unavailable; the target comes only from config (T-18)", async () => {
		h = await CallHarness.open();
		expect(
			await h.tool("transfer_to_human", { reason: "caller_request" }),
		).toMatchObject({
			status: "unavailable",
			code: "no_transfer_target",
			effects: [{ type: "caller_asked_for_human" }],
		});
		closed.add(h);
		await h.deps.close();
		h = await CallHarness.open({
			config: { handoff: { transfer_target_e164: "+14165559999" } },
		});
		const result = await h.tool("transfer_to_human", { reason: "urgent" });
		expect(result.effects).toEqual([
			{ type: "caller_asked_for_human" },
			{ type: "transfer", target_e164: "+14165559999", reason: "urgent" },
		]);
		expect(
			await h.tool("transfer_to_human", {
				reason: "urgent",
				target_e164: "+19005550000",
			}),
		).toMatchObject({ status: "needs_correction" });
	});

	test("report_urgent_situation flags the call, raises a high-priority task and speaks the script", async () => {
		h = await CallHarness.open({
			config: { emergency: { script_text: "Hang up and call 911 now." } },
		});
		const result = await h.tool("report_urgent_situation", {
			summary: "smells gas",
		});
		expect(result.effects).toEqual([{ type: "mark_urgent" }]);
		expect(result.speak).toBe("Hang up and call 911 now.");
		const [call] = await h.deps.db.select().from(calls);
		expect(call?.urgent).toBe(true);
		const [task] = await h.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "urgent"));
		expect(task?.priority).toBe(2);
	});

	test("end_call returns the end effect", async () => {
		h = await CallHarness.open();
		expect(
			await h.tool("end_call", { reason: "conversation_complete" }),
		).toEqual({
			status: "ok",
			effects: [{ type: "end_call", reason: "conversation_complete" }],
		});
	});
});
