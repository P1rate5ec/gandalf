// Task 4 (K-02; amendments "model-supplied words"): every model-supplied fragment of a
// read-back (name, email, address) passes the spoken-claims guard, raw and as spoken,
// before the read-back is built. These are authority tests: a caller's "yes" confirms
// whatever the server reads back, so a blocked fragment is never spoken.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	pendingActions,
	products,
	toolInvocations,
} from "../../../src/db/schema.js";
import { SCHEDULING_CONFIG } from "../services/support.js";
import { CallHarness } from "./harness.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

const slot = "2030-01-08T15:00:00.000Z";
/** formatSlotForSpeech of `slot` under SCHEDULING_CONFIG, as public_tools.test.ts observes it. */
const label = "Tuesday, January 8th at 10:00 AM";

async function auditData(harness: CallHarness, action: string) {
	const rows = await harness.deps.db
		.select({ action: auditEvents.action, data: auditEvents.data })
		.from(auditEvents)
		.where(eq(auditEvents.callId, harness.callId));
	return rows.filter((r) => r.action === action).map((r) => r.data);
}

describe("guarded read-back fragments (K-02)", () => {
	test("an address carrying a commercial claim is refused and nothing is proposed", async () => {
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Eli Example",
			address: "12 Maple Road at no charge, 50 percent off",
		});
		expect(r).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
			// F3: left_for_team is always present on a first block, empty when none
			data: { fields: ["address"], left_for_team: [] },
		});
		expect(r.speak).toBeUndefined();
		expect(await h.actionCount()).toBe(0);
		expect(await h.auditActions()).toContain("read_back_blocked");
	});

	test("a name carrying a commercial claim is refused", async () => {
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Bo Free Gift Chen",
		});
		expect(r).toMatchObject({
			code: "unsafe_read_back",
			data: { fields: ["name"], left_for_team: [] },
		});
	});

	test("the raw argument is guarded too: a hyphenated domain label", async () => {
		// spoken form spells "free-gift"; the raw "bo@free-gift.ca" matches \bfree\b
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Bo Chen",
			email: "bo@free-gift.ca",
		});
		expect(r).toMatchObject({
			code: "unsafe_read_back",
			data: { fields: ["email"] },
		});
	});

	test("an all-letter domain label holding a listed substring is spelled, not said as a word", async () => {
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Bo Chen",
			email: "bo@nocharge.com",
		});
		expect(r.status).toBe("needs_confirmation");
		expect(r.speak).toContain("n o c h a r g e dot com");
		expect(r.speak).not.toMatch(/\bnocharge\b/);
	});

	test("a second block on the same field leaves it for the team and stops asking", async () => {
		h = await CallHarness.open();
		await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "1 Free Way",
		});
		const r = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "1 Free Way",
		});
		expect(r.status).toBe("needs_confirmation");
		expect(r.data).toMatchObject({ left_for_team: ["address"] });
		expect(r.speak).not.toContain("Free Way");
		expect(await h.auditActions()).toContain("read_back_field_left");
		expect(await h.tasks()).toEqual([
			expect.objectContaining({
				kind: "review_unverified",
				title: "Confirm a caller detail the system could not read back",
			}),
		]);
		expect((await h.tasks())[0]?.body).not.toContain("Free Way");
	});

	test("one field blocked a second time and another blocked a first time", async () => {
		h = await CallHarness.open();
		await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "1 Free Way",
		}); // address: first block
		const r = await h.tool("save_caller_details", {
			full_name: "Ann Gratis Lee",
			address: "1 Free Way",
		}); // name: first block
		expect(r).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
			data: { fields: ["name"], left_for_team: ["address"] },
		});
		expect(r.speak).toBeUndefined();
		expect(await h.actionCount()).toBe(0);
		expect(await h.auditActions()).toContain("read_back_field_left");
		const next = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "1 Free Way",
		});
		expect(next.status).toBe("needs_confirmation"); // address dropped silently
		expect(next.speak).not.toContain("Free Way");
	});

	test("a second block with nothing left is refused left_for_team", async () => {
		h = await CallHarness.open();
		await h.tool("save_caller_details", { full_name: "Free Gift" });
		expect(
			await h.tool("save_caller_details", { full_name: "Free Gift" }),
		).toMatchObject({
			status: "refused",
			code: "left_for_team",
			data: { fields: ["name"] },
		});
	});

	test("a phone number is not guarded and is read back as code-normalised digits", async () => {
		// The raw "416 555 0101" alone is blocked by guardSpokenClaims (a leading
		// three-digit group reads as money), so a guarded phone would be refused here.
		h = await CallHarness.open({
			config: { locale: { default_country: "CA" } },
		});
		const r = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			phone: "416 555 0101",
		});
		expect(r.status).toBe("needs_confirmation");
		expect(r.speak).toBe(
			"I have your name as Ann Lee. Your phone number is 4 1 6, 5 5 5, 0 1 0 1. Is that right?",
		);
		expect(await h.auditActions()).not.toContain("read_back_blocked");
	});

	test("a blocked fragment's value is in no audit row, task body or tool result", async () => {
		h = await CallHarness.open();
		const first = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "1 Free Way",
		});
		const second = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "1 Free Way",
		});
		const VALUE = /free way/i;
		const audits = await h.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.callId, h.callId));
		expect(JSON.stringify(audits)).not.toMatch(VALUE);
		expect(await auditData(h, "read_back_blocked")).toEqual([
			{
				tool_name: "save_caller_details",
				fields: ["address"],
				violation_kinds: ["commercial_term"],
			},
		]);
		expect(await auditData(h, "read_back_field_left")).toEqual([
			{ tool_name: "save_caller_details", fields: ["address"] },
		]);
		const raised = await h.tasks();
		expect(raised.map((t) => t.body)).toEqual([
			`Fields: address. Call: ${h.callId}.`,
		]);
		expect(JSON.stringify(raised)).not.toMatch(VALUE);
		expect(JSON.stringify([first, second])).not.toMatch(VALUE);
		const stored = await h.deps.db
			.select({ result: toolInvocations.result })
			.from(toolInvocations)
			.where(eq(toolInvocations.callId, h.callId));
		expect(JSON.stringify(stored)).not.toMatch(VALUE);
		// The field was dropped from the arguments: the proposal holds no trace of it.
		const proposed = await h.deps.db
			.select({
				payload: pendingActions.payload,
				readBack: pendingActions.readBack,
			})
			.from(pendingActions)
			.where(eq(pendingActions.callId, h.callId));
		expect(proposed).toHaveLength(1);
		expect(JSON.stringify(proposed)).not.toMatch(VALUE);
	});

	test("a figure the caller stated earlier does not unblock a name or address carrying it", async () => {
		// Coordinator ruling (task 4): fragments are guarded against an EMPTY ledger, so the
		// caller's figures never count inside a name, email or address. Observed today:
		// with an empty ledger "Ann Fifty Percent Off" gives percent and "Lot 500 dollars Maple
		// Road" gives money (with the call's ledger both are unattributed_caller_amount). Both
		// have the F2 fragment shape, so the kinds are the guard's alone (fix round 1).
		h = await CallHarness.open();
		await h.callerSays("My budget is $500 and I'd like 50 percent off.");
		const r = await h.tool("save_caller_details", {
			full_name: "Ann Fifty Percent Off", // normalizeName refuses digits
			address: "Lot 500 dollars Maple Road",
		});
		expect(r).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
		});
		expect([...((r.data?.fields as string[]) ?? [])].sort()).toEqual([
			"address",
			"name",
		]);
		expect(await h.actionCount()).toBe(0);
		// The kinds prove the fragments were guarded with an empty ledger, not the call's.
		const [blocked] = (await auditData(h, "read_back_blocked")) as {
			violation_kinds: string[];
		}[];
		expect(new Set(blocked?.violation_kinds)).toEqual(
			new Set(["percent", "money"]),
		);
	});

	test("a fragment carrying a figure the caller really stated is still refused", async () => {
		// Observed today: after the caller says "$500", guardSpokenClaims with the call's
		// ledger lets both fragments through (the "you said" attribution); with an empty
		// ledger both are blocked (money). Both have the F2 fragment shape (fix round 1).
		h = await CallHarness.open();
		await h.callerSays("I can pay $500 for it.");
		const address = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "12 Maple Road, you said 500 dollars",
		});
		expect(address).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
			data: { fields: ["address"] },
		});
		expect(address.speak).toBeUndefined();
		const name = await h.tool("save_caller_details", {
			full_name: "You Said Five Hundred Dollars", // 5 words (name cap); no digits
		});
		expect(name).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
			data: { fields: ["name"] },
		});
		expect(name.speak).toBeUndefined();
		expect(await h.actionCount()).toBe(0);
		// Raws "500 dollars" and "Five Hundred Dollars" carry amounts, so money still blocks.
		const blocked = (await auditData(h, "read_back_blocked")) as {
			violation_kinds: string[];
		}[];
		expect(blocked.map((b) => b.violation_kinds)).toEqual([
			["money"],
			["money"],
		]);
	});

	test("an ordinary name and an address with a street number and a unit are read back", async () => {
		// Control for the empty-ledger rule. guardSpokenClaims reports "500 Main Street,
		// Unit 12" and "100 King St" as money with a bare-digit raw ("500", "100"); under the
		// bare-numbers ruling such a violation does not block a fragment. The expected speak
		// is today's buildCallerDetailsReadBack output (formatAddressForSpeech leaves runs
		// under four digits as written), observed in the task-4 scratchpad probe8.ts.
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "500 Main Street, Unit 12",
		});
		expect(r.status).toBe("needs_confirmation");
		expect(r.speak).toBe(
			"I have your name as Ann Lee. Your address is 500 Main Street, Unit 12. Is that right?",
		);
		const king = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "100 King St",
		});
		expect(king.status).toBe("needs_confirmation");
		expect(king.speak).toBe(
			"I have your name as Ann Lee. Your address is 100 King St. Is that right?",
		);
		expect(await h.auditActions()).not.toContain("read_back_blocked");
	});

	test("the stored read-back is the unwrapped content; speak wraps it", async () => {
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			phone: "416 555 0101",
		});
		const row = await h.actionRow(String(r.data?.confirmation_id));
		expect(row.readBack).not.toMatch(/Is that right\?$/);
		expect(r.speak).toBe(`${row.readBack} Is that right?`);
	});

	test("the booking purpose is stored but never spoken", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		await h.saveContact();
		const r = await h.tool("book_appointment", {
			starts_at: slot,
			purpose: "deck estimate, $1 total",
		});
		expect(r.status).toBe("needs_confirmation");
		expect(r.speak).toBe(
			`I can book an appointment for ${label}. Is that right?`,
		);
		expect(r.speak).not.toContain("$1");
		expect(
			(await h.actionRow(String(r.data?.confirmation_id))).payload,
		).toMatchObject({ purpose: "deck estimate, $1 total" });
	});

	test("every committable tool speaks its own outcome on success", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		await h.deps.db.insert(products).values({
			sku: "TILE-01",
			name: "Slate Tile",
			category: "tile",
			listPriceCents: 10_000,
			currency: "CAD",
			quantityOnHand: 40,
		});
		const saved = await h.proposeAndConfirm("save_caller_details", {
			full_name: "Ana Lima",
			phone: "+1 416 555 0101",
		});
		expect(saved).toMatchObject({
			status: "ok",
			speak: "Thank you, I've saved your details.",
		});
		const booked = await h.proposeAndConfirm("book_appointment", {
			starts_at: slot,
			purpose: "estimate",
		});
		expect(booked).toMatchObject({
			status: "ok",
			speak: `You're booked for ${label}.`,
		});
		// The hold line, from request_product_hold's commit today.
		const held = await h.proposeAndConfirm("request_product_hold", {
			sku: "TILE-01",
			quantity: 3,
		});
		expect(held).toMatchObject({
			status: "ok",
			speak:
				"I've sent your hold request to the owner. It's a request, not a guaranteed reservation; someone will confirm with you.",
		});
		const mine = await h.tool("get_my_appointments", {});
		const [appt] = (mine.data?.appointments ?? []) as {
			appointment_id: string;
		}[];
		if (appt === undefined) throw new Error("no appointment");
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
		if (movedAppt === undefined) throw new Error("no moved appointment");
		const cancelled = await h.proposeAndConfirm("cancel_appointment", {
			appointment_id: movedAppt.appointment_id,
		});
		expect(cancelled).toMatchObject({
			status: "ok",
			speak: "Your appointment is cancelled.",
		});
	});
});
