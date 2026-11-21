// Wave 3 task 4 (S6; K-08): the edges of the rule behind getConfirmedDetailsForCall, and the
// consumers acting on what THIS call confirmed. Companion of w3_call_confirmed_details.test.ts
// (the plan's named cases). The rule (plan, task 4, "Interfaces"): the call's
// `save_caller_details` actions with status `confirmed`, oldest `resolved_at` first, ties by
// `id`; each payload parsed with the details schema, an unparsable one skipped; later fields
// replace earlier ones; `confirmed_at` is the latest `resolved_at`.
//
// Each test names, in one comment, the wrong implementation it must kill ("Kills: ...").
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { pendingActions } from "../../../src/db/schema.js";
import { bookAppointment } from "../../../src/services/booking.js";
import { requestHold } from "../../../src/services/catalog.js";
import { getConfirmedDetailsForCall } from "../../../src/services/contacts.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { CallHarness } from "../tools/harness.js";
import {
	ALL_ON,
	confirmDetails,
	contactOfCall,
	insertAction,
	LINE,
	linkedMarkedContact,
	OTHER_NUMBER,
	SLOT,
	seedMarkedContact,
	written,
} from "./w3_call_confirmed_support.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

const NEEDS = { status: "refused", code: "needs_contact_details" };
const QUEUED = { status: "ok", code: "queued_for_approval" };

const read = (call: CallHarness = h) =>
	getConfirmedDetailsForCall(call.deps, call.callId);
const sms = (call: CallHarness = h) =>
	call.tool("request_confirmation_message", { channel: "sms" });
const email = (call: CallHarness = h) =>
	call.tool("request_confirmation_message", { channel: "email" });

describe("caller ID and the stored record are never a fallback (K-08)", () => {
	// Kills: falls back to caller ID, or to the contact's stored verified phone, when the call
	// confirmed an email but no number (the mirror of W3P-6).
	test("a spoofed caller ID that confirms only an email gets no text to the line's number", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		const contact_id = await seedMarkedContact(h);
		await confirmDetails(h, {
			full_name: "Mal Vane",
			email: "mal@example.com",
		});
		const at = h.deps.clock.now();
		expect(await contactOfCall(h)).toBe(contact_id);
		expect(await sms()).toMatchObject(NEEDS);
		expect((await written(h)).messages).toHaveLength(0);
		expect(await read()).toEqual({
			contact_id,
			name: "Mal Vane",
			email: "mal@example.com",
			confirmed_at: at,
		});
		// The address confirmed on this call is usable.
		expect(await email()).toMatchObject(QUEUED);
		const { messages } = await written(h);
		expect(
			messages.map((m) => [m.callId, m.channel, m.toAddress, m.status]),
		).toEqual([[h.callId, "email", "mal@example.com", "pending_approval"]]);
	});

	// Kills: sends to the contact's stored phone (the line's own, verified by an earlier call)
	// instead of the number agreed on this call (design 5.5: "the recap text goes to the number
	// confirmed on the call").
	test("a text goes to the number confirmed on this call, not to the stored one", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await seedMarkedContact(h);
		await confirmDetails(h, {
			full_name: "Ana Lima",
			phone: "+1 416 555 0303",
		});
		expect(await sms()).toMatchObject(QUEUED);
		const { messages } = await written(h);
		expect(messages.map((m) => [m.callId, m.channel, m.toAddress])).toEqual([
			[h.callId, "sms", OTHER_NUMBER],
		]);
		expect((await read())?.phone_e164).toBe(OTHER_NUMBER);
	});

	// Kills: requires a caller ID (or a caller-ID match) before the call's own confirmation counts.
	test("a withheld caller ID: the number agreed on the call is the one used", async () => {
		h = await CallHarness.open({ config: ALL_ON, from: null });
		expect(await sms()).toMatchObject(NEEDS);
		await h.saveContact("Ana Lima", "+1 416 555 0101");
		expect(await read()).toMatchObject({
			name: "Ana Lima",
			phone_e164: "+14165550101",
		});
		expect(await sms()).toMatchObject(QUEUED);
		expect((await written(h)).messages.map((m) => m.toAddress)).toEqual([
			"+14165550101",
		]);
	});

	// Kills: booking.ts or catalog.ts stops comparing `contact_id` with the call-confirmed one
	// (a call that confirmed its own details books or holds for another customer's record).
	test("a booking and a hold are only for the contact of the call that confirmed", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await h.saveContact();
		const own = await contactOfCall(h);
		const other = await seedMarkedContact(h, "+14165550202");
		const book = (contact_id: string) =>
			bookAppointment(h.deps, {
				call_id: h.callId,
				contact_id,
				starts_at: new Date(SLOT),
				purpose: "estimate",
			});
		expect(await book(other)).toEqual({
			ok: false,
			error: { code: "contact_not_confirmed" },
		});
		expect(
			await requestHold(h.deps, {
				call_id: h.callId,
				contact_id: other,
				sku: "TILE-01",
				quantity: 1,
			}),
		).toEqual({ ok: false, error: { code: "contact_not_confirmed" } });
		expect(await written(h)).toMatchObject({ appointments: 0, holds: 0 });
		expect((await book(own ?? "")).ok).toBe(true);
	});
});

describe("getConfirmedDetailsForCall: order, replays and payloads", () => {
	// Kills: a refused replay of an older confirmation moves it to "latest" (re-stamps
	// `resolved_at`) or counts twice.
	test("a replayed confirmation changes nothing", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		const first = await h.tool("save_caller_details", {
			full_name: "Ana Lima",
			phone: "+1 416 555 0101",
		});
		await h.callerSays("yes");
		expect(await h.confirm(first.data?.confirmation_id)).toMatchObject({
			status: "ok",
		});
		h.deps.clock.advance(60_000);
		await confirmDetails(h, { phone: "+1 416 555 0303" });
		const expected = {
			contact_id: await contactOfCall(h),
			name: "Ana Lima",
			phone_e164: OTHER_NUMBER,
			confirmed_at: h.deps.clock.now(),
		};
		expect(await read()).toEqual(expected);
		h.deps.clock.advance(60_000);
		await h.callerSays("yes, yes");
		expect(await h.confirm(first.data?.confirmation_id)).toMatchObject({
			status: "refused",
			code: "already_resolved",
		});
		expect((await h.dtmf("1")).kind).toBe("nothing");
		const rows = await h.deps.db.select().from(pendingActions);
		expect(rows.map((r) => r.status)).toEqual(["confirmed", "confirmed"]);
		expect(await read()).toEqual(expected);
	});

	// Kills: orders by creation time, by id alone or by insertion order instead of by
	// `resolved_at` (the plan's rule; a call cannot reach this state today, the rows are hand-made).
	test("the later confirmation wins, whatever was created or inserted first", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		const contact_id = await linkedMarkedContact(h);
		const t0 = h.deps.clock.now();
		const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);
		await insertAction(h, {
			id: "00000000-0000-4000-8000-00000000a001",
			status: "confirmed",
			createdAt: at(0),
			resolvedAt: at(120),
			payload: { phone_e164: OTHER_NUMBER },
		});
		await insertAction(h, {
			id: "00000000-0000-4000-8000-00000000a002",
			status: "confirmed",
			createdAt: at(60),
			resolvedAt: at(90),
			payload: { full_name: "Ana Lima", phone_e164: LINE },
		});
		expect(await read()).toEqual({
			contact_id,
			name: "Ana Lima",
			phone_e164: OTHER_NUMBER,
			confirmed_at: at(120),
		});
	});

	// Kills: leaves the order of two confirmations at one instant to the database (no tie-break),
	// or breaks the tie by id descending. Plan: "oldest resolved_at first (tie-break id)".
	test("two confirmations at the same instant: the greater id is the later one", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		const contact_id = await linkedMarkedContact(h);
		const now = h.deps.clock.now();
		// Inserted in the reverse of id order, so insertion order cannot pass for the rule.
		await insertAction(h, {
			id: "00000000-0000-4000-8000-00000000b002",
			status: "confirmed",
			payload: { phone_e164: LINE },
		});
		await insertAction(h, {
			id: "00000000-0000-4000-8000-00000000b001",
			status: "confirmed",
			payload: { phone_e164: OTHER_NUMBER, email: "tie@example.com" },
		});
		expect(await read()).toEqual({
			contact_id,
			phone_e164: LINE,
			email: "tie@example.com",
			confirmed_at: now,
		});
	});

	// Kills: reads every confirmed action of the call, whatever its tool.
	test("a confirmed action of another tool is not the caller's details", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await linkedMarkedContact(h);
		await insertAction(h, {
			toolName: "book_appointment",
			status: "confirmed",
			payload: { full_name: "Ana Lima", phone_e164: LINE },
		});
		expect(await read()).toBeUndefined();
	});

	// Kills: throws on a payload it cannot parse (a tool then fails instead of asking for the
	// details), or takes fields out of a payload the details schema refuses.
	test.each([
		["emptied by retention", {}],
		["a string", "erased"],
		["a list", []],
		["a number where the phone should be", { phone_e164: 14165550303 }],
		["a key the schema does not know", { email: "x@example.com", role: "x" }],
	])(
		"an unusable payload (%s) is skipped and gives nothing",
		async (_name, payload) => {
			h = await CallHarness.open({ config: ALL_ON });
			await linkedMarkedContact(h);
			await insertAction(h, { status: "confirmed", payload });
			expect(await read()).toBeUndefined();
			expect(
				await h.tool("book_appointment", {
					starts_at: SLOT,
					purpose: "estimate",
				}),
			).toMatchObject(NEEDS);
		},
	);

	// Kills: one unparsable payload voids the whole call (the caller is asked again for details
	// they agreed), or its parsable-looking fields are merged anyway.
	test("an unparsable payload is skipped; the call's other confirmations stand", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		const contact_id = await linkedMarkedContact(h);
		const t0 = h.deps.clock.now();
		await insertAction(h, {
			status: "confirmed",
			resolvedAt: t0,
			payload: { full_name: "Ana Lima", phone_e164: LINE },
		});
		await insertAction(h, {
			status: "confirmed",
			resolvedAt: new Date(t0.getTime() + 60_000),
			payload: { phone_e164: 14165550303, email: "x@example.com" },
		});
		const details = await read();
		expect(details).toMatchObject({
			contact_id,
			name: "Ana Lima",
			phone_e164: LINE,
		});
		expect(details?.email).toBeUndefined();
	});

	// Kills: acts for a caller who was erased after confirming (security review, task 4 step 5).
	test("a contact erased after the confirmation gives undefined", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await h.saveContact();
		const contact_id = (await contactOfCall(h)) ?? "";
		expect((await deleteContactData(h.deps, contact_id, "owner")).ok).toBe(
			true,
		);
		const [action] = await h.deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, h.callId));
		expect(action?.status).toBe("confirmed");
		expect(await sms()).toMatchObject(NEEDS);
		expect(await read()).toBeUndefined();
	});
});
