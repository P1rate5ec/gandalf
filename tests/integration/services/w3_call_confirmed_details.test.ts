// Wave 3 task 4 (S6; K-08; design 5.5): "confirmed on this call" replaces "verified" for
// callers. What a call may book, hold or have sent is decided ONLY by the `save_caller_details`
// actions this call itself confirmed: never by a mark an earlier call left on the linked
// contact, never by the contact's stored values, never by caller ID.
//
// Each test names, in one comment, the wrong implementation it must kill ("Kills: ...").
// Where a test checks tools and the read, the tools come first, so that before the task it fails
// on behaviour (an earlier call's mark still gives authority) and not only on the missing read.
// The rule's edges on hand-made rows are in w3_call_confirmed_rule.test.ts; what the refusal
// tells the model is in w3_call_confirmed_guidance.test.ts.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { contacts, pendingActions } from "../../../src/db/schema.js";
import { bookAppointment } from "../../../src/services/booking.js";
import { requestHold } from "../../../src/services/catalog.js";
import {
	type CallConfirmedDetails,
	getConfirmedDetailsForCall,
	saveConfirmedCallerDetails,
} from "../../../src/services/contacts.js";
import { CallHarness } from "../tools/harness.js";
import {
	ALL_ON,
	confirmDetails,
	contactOfCall,
	insertAction,
	LINE,
	linkedMarkedContact,
	SLOT,
	STORED_EMAIL,
	seedMarkedContact,
	written,
} from "./w3_call_confirmed_support.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

const NEEDS = { status: "refused", code: "needs_contact_details" };
const BOOK_ARGS = { starts_at: SLOT, purpose: "estimate" };
const HOLD_ARGS = { sku: "TILE-01", quantity: 1 };

const read = (call: CallHarness = h) =>
	getConfirmedDetailsForCall(call.deps, call.callId);

describe("getConfirmedDetailsForCall (K-08): only what this call confirmed", () => {
	// Kills: returns the linked contact when nothing was confirmed; counts a proposed action.
	test("undefined before anything is confirmed on the call", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		expect(await read()).toBeUndefined();
		// Read back and heard, but the caller has not answered: still nothing.
		const proposed = await h.tool("save_caller_details", {
			full_name: "Ana Lima",
			phone: "+1 416 555 0101",
		});
		expect(proposed.status).toBe("needs_confirmation");
		expect(await read()).toBeUndefined();
	});

	// Kills: reads the contact row instead of the action (extra keys, the stored email); takes
	// `confirmed_at` from the proposal's creation instead of the confirmation.
	test("details agreed on this call are returned", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		const proposed = await h.tool("save_caller_details", {
			full_name: "Ana Lima",
			phone: "+1 416 555 0101",
		});
		h.deps.clock.advance(7_000);
		await h.callerSays("yes, that's right");
		expect(await h.confirm(proposed.data?.confirmation_id)).toMatchObject({
			status: "ok",
		});
		const confirmedAt = h.deps.clock.now();
		h.deps.clock.advance(60_000);
		const contact_id = await contactOfCall(h);
		expect(contact_id).not.toBeNull();
		// The pinned interface (index, "src/services/contacts.ts (wave 3)"): optional strings, never
		// null. These two lines are checked by the compiler.
		const details: CallConfirmedDetails | undefined = await read();
		const reachable: (string | undefined)[] = [
			details?.phone_e164,
			details?.email,
		];
		expect(reachable).toEqual(["+14165550101", undefined]);
		expect(details).toEqual({
			contact_id,
			name: "Ana Lima",
			phone_e164: "+14165550101",
			confirmed_at: confirmedAt,
		});
	});

	// Kills: keeps only the first or only the last confirmed action; a later action that omits a
	// field erases it; `confirmed_at` stays at the first confirmation.
	test("a later confirmed action adds and replaces fields", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await confirmDetails(h, {
			full_name: "Ana Lima",
			phone: "+1 416 555 0101",
		});
		h.deps.clock.advance(60_000);
		await confirmDetails(h, {
			full_name: "Ana Maria Lima",
			email: "ana@example.com",
		});
		const second = h.deps.clock.now();
		const contact_id = await contactOfCall(h);
		expect(await read()).toEqual({
			contact_id,
			name: "Ana Maria Lima",
			phone_e164: "+14165550101",
			email: "ana@example.com",
			confirmed_at: second,
		});
		h.deps.clock.advance(60_000);
		await confirmDetails(h, { phone: "+1 416 555 0303" });
		expect(await read()).toEqual({
			contact_id: await contactOfCall(h),
			name: "Ana Maria Lima",
			phone_e164: "+14165550303",
			email: "ana@example.com",
			confirmed_at: h.deps.clock.now(),
		});
	});

	// Kills: accepts a `failed` action (a commit that did not end ok), or any other status than
	// `confirmed`. The same row, once confirmed, counts: the row itself is well formed.
	test.each([
		"declined",
		"superseded",
		"expired",
		"failed",
		"proposed",
	] as const)("a %s action counts for nothing", async (status) => {
		h = await CallHarness.open({ config: ALL_ON });
		const contact_id = await linkedMarkedContact(h);
		const id = await insertAction(h, {
			status,
			payload: { full_name: "Ana Lima", phone_e164: LINE },
		});
		expect(await h.tool("book_appointment", BOOK_ARGS)).toMatchObject(NEEDS);
		expect(await read()).toBeUndefined();
		await h.deps.db
			.update(pendingActions)
			.set({ status: "confirmed", resolvedAt: h.deps.clock.now() })
			.where(eq(pendingActions.id, id));
		expect(await read()).toMatchObject({ contact_id, phone_e164: LINE });
	});

	// Kills: returns `phone_raw` as the phone; treats a number with no country as reachable.
	test("a raw-only phone number is not a way to reach the caller", async () => {
		// No default country and digits that are not the caller ID's: the tool keeps them raw.
		h = await CallHarness.open({ config: { messaging: { enabled: true } } });
		await confirmDetails(h, { full_name: "Bo Reyes", phone: "555 0199" });
		const [action] = await h.deps.db.select().from(pendingActions);
		expect(action?.status).toBe("confirmed");
		expect(action?.payload).toEqual({
			full_name: "Bo Reyes",
			phone_raw: "5550199",
		});
		expect(
			await h.tool("request_confirmation_message", { channel: "sms" }),
		).toMatchObject(NEEDS);
		expect((await written(h)).messages).toHaveLength(0);
		expect(await read()).toBeUndefined();
	});

	// Kills: falls back to caller ID (or the contact's phone) when only a name was confirmed.
	test("a name only is not enough", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await seedMarkedContact(h);
		await confirmDetails(h, { full_name: "Ana Lima" });
		// The save linked the call to the contact that holds the line; it gives the call nothing.
		expect(await contactOfCall(h)).not.toBeNull();
		expect(await h.tool("book_appointment", BOOK_ARGS)).toMatchObject(NEEDS);
		expect(
			await h.tool("request_confirmation_message", { channel: "sms" }),
		).toMatchObject(NEEDS);
		expect(await written(h)).toEqual({
			appointments: 0,
			holds: 0,
			messages: [],
		});
		expect(await read()).toBeUndefined();
	});

	// Kills: never looks at `contacts.deleted_at` (acts for an erased contact).
	test("a deleted contact gives undefined", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await h.saveContact();
		const contact_id = await contactOfCall(h);
		expect(await read()).toMatchObject({ contact_id });
		await h.deps.db
			.update(contacts)
			.set({ deletedAt: h.deps.clock.now() })
			.where(eq(contacts.id, contact_id ?? ""));
		expect(await h.tool("book_appointment", BOOK_ARGS)).toMatchObject(NEEDS);
		expect(await read()).toBeUndefined();
	});
});

describe("an earlier call's marks and stored values give this call nothing (K-08)", () => {
	// Kills: reads `phone_verified_at` / `email_verified_at` of the linked contact (the deleted
	// getConfirmedContactForCall); falls back to caller ID when nothing was confirmed.
	test("verified marks from an earlier call do not count", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await linkedMarkedContact(h);
		expect(await h.tool("book_appointment", BOOK_ARGS)).toMatchObject(NEEDS);
		expect(
			await h.tool("request_confirmation_message", { channel: "sms" }),
		).toMatchObject(NEEDS);
		expect(
			await h.tool("request_confirmation_message", { channel: "email" }),
		).toMatchObject(NEEDS);
		expect(await h.tool("request_product_hold", HOLD_ARGS)).toMatchObject(
			NEEDS,
		);
		expect(await h.actionCount()).toBe(0);
		expect(await written(h)).toEqual({
			appointments: 0,
			holds: 0,
			messages: [],
		});
		expect(await read()).toBeUndefined();
	});

	// Kills: reads any call's actions for this contact (no call filter); merges by contact.
	test("another call's confirmed details never count", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await h.saveContact("Ana Lima", "+1 416 555 0101");
		const firstAt = h.deps.clock.now();
		const contact_id = await contactOfCall(h);
		h.deps.clock.advance(3_600_000);
		// A second call from the same line: the same contact, nothing confirmed on it yet.
		const later = await h.otherCall("call-2", LINE);
		await confirmDetails(later, { email: "second@example.com" });
		const laterAt = later.deps.clock.now();
		expect(await contactOfCall(later)).toBe(contact_id);
		// The later call confirmed an email only: the number the first call confirmed is not its.
		expect(
			await later.tool("request_confirmation_message", { channel: "sms" }),
		).toMatchObject(NEEDS);
		// And the first call never confirmed an email.
		expect(
			await h.tool("request_confirmation_message", { channel: "email" }),
		).toMatchObject(NEEDS);
		expect((await written(h)).messages).toHaveLength(0);
		expect(await read(later)).toEqual({
			contact_id,
			email: "second@example.com",
			confirmed_at: laterAt,
		});
		expect(await read(h)).toEqual({
			contact_id,
			name: "Ana Lima",
			phone_e164: "+14165550101",
			confirmed_at: firstAt,
		});
	});

	// Kills: treats the contact's marks as the confirmation (the fallback's confirmed save,
	// src/receptionist/fallback_flow.ts:197-199, has no pending action and never books).
	test("a direct saveConfirmedCallerDetails without a confirmed action does not count", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		const saved = await saveConfirmedCallerDetails(h.deps, h.callId, {
			full_name: "Ana Lima",
			phone_e164: LINE,
			email: "ana@example.com",
		});
		expect(await contactOfCall(h)).toBe(saved.contact_id);
		expect(await h.tool("book_appointment", BOOK_ARGS)).toMatchObject(NEEDS);
		expect(await h.tool("request_product_hold", HOLD_ARGS)).toMatchObject(
			NEEDS,
		);
		expect(
			await h.tool("request_confirmation_message", { channel: "sms" }),
		).toMatchObject(NEEDS);
		// The services refuse on their own, whatever the tool checked first.
		expect(
			await bookAppointment(h.deps, {
				call_id: h.callId,
				contact_id: saved.contact_id,
				starts_at: new Date(SLOT),
				purpose: "estimate",
			}),
		).toEqual({ ok: false, error: { code: "contact_not_confirmed" } });
		expect(
			await requestHold(h.deps, {
				call_id: h.callId,
				contact_id: saved.contact_id,
				...HOLD_ARGS,
			}),
		).toEqual({ ok: false, error: { code: "contact_not_confirmed" } });
		expect(await written(h)).toEqual({
			appointments: 0,
			holds: 0,
			messages: [],
		});
		expect(await read()).toBeUndefined();
	});

	// Kills: create_lead keeps reading the contact's marks for `contact_details_confirmed`.
	test("create_lead reports contact_details_confirmed only for this call's own confirmation", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await linkedMarkedContact(h);
		const before = await h.tool("create_lead", {
			kind: "construction",
			job_type: "deck",
		});
		expect(before.status).toBe("ok");
		expect(before.data?.contact_details_confirmed).toBe(false);
		await h.saveContact("Ana Lima", "+1 416 555 0101");
		const after = await h.tool("create_lead", {
			kind: "construction",
			job_type: "deck",
			timing_text: "in the spring",
		});
		expect(after.status).toBe("ok");
		expect(after.data?.contact_details_confirmed).toBe(true);
	});

	// W3P-6. Kills: reads the contact's stored email (its `email_verified_at` is set, by an
	// earlier call). Before task 5c the confirmed save still writes this contact, so the call
	// confirms a name and a phone only: the stored email stays the earlier call's.
	test("a stored, verified email of the linked contact is not a way to message this caller", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		const contact_id = await seedMarkedContact(h);
		await h.saveContact("Ana Lima", "+1 416 555 0101");
		expect(await contactOfCall(h)).toBe(contact_id);
		const [stored] = await h.deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.id, contact_id));
		expect(stored?.email).toBe(STORED_EMAIL);
		expect(stored?.emailVerifiedAt).not.toBeNull();
		expect(
			await h.tool("request_confirmation_message", { channel: "email" }),
		).toMatchObject(NEEDS);
		expect((await written(h)).messages).toHaveLength(0);
		expect((await read())?.email).toBeUndefined();
	});
});
