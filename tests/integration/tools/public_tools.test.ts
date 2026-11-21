import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { appointments, auditEvents, contacts } from "../../../src/db/schema.js";
import { bookAppointment } from "../../../src/services/booking.js";
import {
	confirmDetailsOnCall,
	contactIdOfCall,
} from "../../support/confirmed_details.js";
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
		expect(await h.confirm(id)).toMatchObject({
			status: "refused",
			code: "no_caller_turn_since_read_back",
		});
		expect(await h.deps.db.select().from(contacts)).toHaveLength(0);
		await h.callerSays("yes");
		expect(await h.confirm(id)).toMatchObject({ status: "ok" });
		const [contact] = await h.deps.db.select().from(contacts);
		expect(contact).toMatchObject({
			fullName: "Ana Lima",
			phoneE164: "+14165550101",
			email: "ana@example.com",
		});
		expect(await h.confirm(id)).toMatchObject({
			status: "refused",
			code: "already_resolved",
		});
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

	// Task 10: confidence no longer decides the read-back's mode at proposal time (the reply
	// check judges the reply). Task 12: the keypad decides only the heard read-back: 1 commits
	// through confirmAndCommit (source dtmf), 2 closes it declined by dtmf (harness.dtmf).
	test("keypad 1 commits, 2 declines", async () => {
		h = await CallHarness.open();
		await h.callerSays("my name is Ana", 0.3);
		const proposed = await h.tool("save_caller_details", { full_name: "Ana" });
		expect(proposed.speak).toContain("Is that right?");
		expect(proposed.speak).not.toContain("press 1");
		expect(proposed.data).toEqual({
			confirmation_id: proposed.data?.confirmation_id,
		});
		const first = String(proposed.data?.confirmation_id);
		expect(await h.dtmf("1")).toMatchObject({
			kind: "committed",
			result: { status: "ok" },
		});
		expect((await h.actionRow(first)).status).toBe("confirmed");
		expect((await h.deps.db.select().from(contacts))[0]?.fullName).toBe("Ana");
		// Task 12: a refusal is the bare code (CONFIRM_GUIDANCE and its guidance are gone).
		expect(
			await h.registry.confirmAndCommit(await h.ctx(), {
				action_id: first,
				source: "dtmf",
				dtmf_digits: "1",
			}),
		).toEqual({ status: "refused", code: "already_resolved" });

		await h.callerSays("change my email", 0.2);
		const second = await h.tool("save_caller_details", {
			email: "ana@example.com",
		});
		expect(second.status).toBe("needs_confirmation");
		const secondId = String(second.data?.confirmation_id);
		expect(await h.dtmf("2")).toEqual({ kind: "declined", closed: true });
		const declined = await h.actionRow(secondId);
		expect(declined.status).toBe("declined");
		expect(declined.result).toEqual({
			closed_by: "caller",
			verdict: "declined",
		});
		expect(await h.auditActions()).toContain("action_declined");
		expect((await h.deps.db.select().from(contacts))[0]?.email).toBeNull();
		// Nothing heard is pending any more: a key changes nothing.
		expect(await h.dtmf("1")).toEqual({ kind: "nothing" });
		// The only refusal in the call is the direct second confirm above (already_resolved);
		// keypad 2 and the last key left none.
		const refused = await h.deps.db
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.callId, h.callId),
					eq(auditEvents.action, "action_refused"),
				),
			);
		expect(refused.map((a) => a.data)).toEqual([
			{ code: "already_resolved", source: "dtmf" },
		]);
	});

	test("an invalid keypad digit changes nothing", async () => {
		h = await CallHarness.open();
		await h.callerSays("Ana", 0.1);
		const proposed = await h.tool("save_caller_details", { full_name: "Ana" });
		const id = String(proposed.data?.confirmation_id);
		expect(await h.dtmf("7")).toEqual({ kind: "nothing" });
		const row = await h.actionRow(id);
		expect(row.status).toBe("proposed");
		expect(row.readBackSpokenAt).not.toBeNull();
		expect(await h.auditActions()).not.toContain("action_refused");
		expect(await h.dtmf("1")).toMatchObject({
			kind: "committed",
			result: { status: "ok" },
		});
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
		// D-026 (r2-money-leads $5): a follow-up that omits job_type is accepted when the stored
		// lead has one, and still never blocks on contact details.
		expect(await h.tool("create_lead", { kind: "construction" })).toMatchObject(
			{
				status: "ok",
				data: { updated: true, contact_details_confirmed: false },
			},
		);
	});

	test("a first construction inquiry with no job type is sent back for correction", async () => {
		h = await CallHarness.open();
		expect(await h.tool("create_lead", { kind: "construction" })).toMatchObject(
			{ status: "needs_correction", code: "invalid_inquiry" },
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
		expect(await h.confirm(proposed.data?.confirmation_id)).toMatchObject({
			status: "refused",
			code: "no_caller_turn_since_read_back",
		});
		await h.callerSays("yes please");
		expect(await h.confirm(proposed.data?.confirmation_id)).toMatchObject({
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
		// Wave 3 task 4 (K-08): details are confirmed on the call, as a call does; a direct
		// confirmed save no longer lets a call book or hold.
		await confirmDetailsOnCall(h.deps, other.callId, {
			full_name: "Ben",
			phone_e164: "+14165550202",
		});
		const saved = { contact_id: await contactIdOfCall(h.deps, other.callId) };
		await bookAppointment(h.deps, {
			call_id: other.callId,
			contact_id: saved.contact_id,
			starts_at: new Date(SLOT),
			purpose: "x",
		});
		await h.callerSays("yes");
		const result = await h.confirm(proposed.data?.confirmation_id);
		expect(result).toMatchObject({ status: "unavailable", code: "slot_taken" });
		expect(
			((result.data?.alternatives ?? []) as unknown[]).length,
		).toBeGreaterThan(0);
		expect(result.speak).toContain("no longer available");
	});

	// W3 3a (K-01, K-08; supersedes R-08 and T-05 for a call): the caller's own appointment is
	// neither listed, moved nor cancelled on the call. Each request is an owner task.
	test("get_my_appointments, reschedule and cancel for the caller's own appointment are owner tasks; the appointment is untouched", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		await h.saveContact();
		await h.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "estimate",
		});
		const [booked] = await h.appointmentsForCall(h.callId);
		if (!booked) throw new Error("no appointment");
		const tasksBefore = (await h.tasks()).length;
		for (const name of [
			"get_my_appointments",
			"reschedule_appointment",
			"cancel_appointment",
		]) {
			const result = await h.tool(name, {});
			expect(result).toMatchObject({ status: "ok", code: "owner_task" });
			expect(Object.keys(result.data ?? {})).toEqual(["task_id"]);
			expect(JSON.stringify(result)).not.toContain(booked.id);
			expect(JSON.stringify(result)).not.toContain("2030-01-08");
		}
		expect(await h.appointmentsForCall(h.callId)).toEqual([booked]);
		expect((await h.tasks()).length).toBe(tasksBefore + 3);
		expect(await h.auditActions()).not.toContain("appointment_cancelled");
		expect(await h.auditActions()).not.toContain("appointment_rescheduled");
	});

	// W3 3a: with no caller ID the request still reaches the owner; the line asks for a number.
	test("no caller ID: get_my_appointments is an owner task and the caller is asked for a number", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG, from: null });
		const result = await h.tool("get_my_appointments", {});
		expect(result).toEqual({
			status: "ok",
			code: "owner_task",
			data: { task_id: (await h.tasks())[0]?.id },
			speak:
				"I'll pass that to the team. What's the best number for them to reach you on?",
		});
		expect(await h.tasks()).toHaveLength(1);
	});
});
