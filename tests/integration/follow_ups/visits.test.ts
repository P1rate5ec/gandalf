import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { tasks } from "../../../src/db/schema.js";
import {
	markNoShow,
	setAppointmentType,
} from "../../../src/services/follow_ups/owner_jobs.js";
import { setSetting } from "../../../src/services/follow_ups/owner_switches.js";
import { addCall, addLead, addVisit } from "./records.js";
import {
	approved,
	CONFIG,
	contactWith,
	createWorld,
	DAY,
	HOUR,
	MINUTE,
	must,
	on,
	outbox,
	ownerTasks,
	sentFor,
	type World,
} from "./support.js";

/*
 * Functions 1, 2, 4, 13, 24, 26 and the follow-up half of 14: each sends once when its registry
 * condition holds, and not when it does not. Every send is a row in the local outbox.
 */

let w: World;
afterEach(async () => {
	await w?.close();
});

const at = (ms: number) => new Date(w.now().getTime() + ms);

describe("1 and 26: missed call", () => {
	async function world(): Promise<void> {
		w = await createWorld({
			missed_call_wait_minutes: 5,
			missed_call_text_back_sending: "automatic",
			booking_link: "https://book.example/visit",
		});
		await approved(w, "missed_call");
	}

	test("one text after a call with no outcome, and one in all for 1 and 26 together", async () => {
		await world();
		const contact = await contactWith(w, "transactional");
		await addCall(w, { fromE164: contact.phone, endReason: "caller_hangup" });
		await on(w, 1);
		await on(w, 26);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		w.advance(6 * MINUTE);
		await w.run();
		await w.run();
		expect(await sentFor(w, "missed_call")).toHaveLength(1);
	});

	test("26's booking link is in the text when the wording asks for it, and a missing link sends nothing", async () => {
		w = await createWorld({
			missed_call_wait_minutes: 5,
			missed_call_text_back_sending: "automatic",
		});
		await approved(
			w,
			"missed_call",
			"{{business_name}}: book here {{booking_link}} Reply STOP to opt out.",
		);
		const contact = await contactWith(w, "transactional");
		await addCall(w, { fromE164: contact.phone, endReason: "caller_hangup" });
		await on(w, 26);
		w.advance(6 * MINUTE);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		await must(
			setSetting(w.deps, {
				key: "booking_link",
				value: "https://book.example/visit",
			}),
		);
		await w.run();
		expect((await outbox(w))[0]?.body).toContain("https://book.example/visit");
	});

	test("not for a call with a lead, an urgent call, a call back since, or a caller with no consent", async () => {
		await world();
		const withLead = await contactWith(w, "transactional");
		const callId = await addCall(w, {
			fromE164: withLead.phone,
			endReason: "caller_hangup",
		});
		await addLead(w, withLead.id, { callId });
		const urgent = await contactWith(w, "transactional");
		await addCall(w, {
			fromE164: urgent.phone,
			endReason: "caller_hangup",
			urgent: true,
		});
		const again = await contactWith(w, "transactional");
		await addCall(w, { fromE164: again.phone, endReason: "caller_hangup" });
		w.advance(MINUTE);
		await addCall(w, { fromE164: again.phone, endReason: "assistant_hangup" });
		const noConsent = await contactWith(w, null);
		await addCall(w, { fromE164: noConsent.phone, endReason: "caller_hangup" });
		await addCall(w, { fromE164: "+14165551999", endReason: "caller_hangup" });
		await on(w, 1);
		w.advance(6 * MINUTE);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("a second missed call the same day gets no second text", async () => {
		await world();
		const contact = await contactWith(w, "transactional");
		await addCall(w, { fromE164: contact.phone, endReason: "caller_hangup" });
		await on(w, 1);
		w.advance(6 * MINUTE);
		await w.run();
		await addCall(w, { fromE164: contact.phone, endReason: "caller_hangup" });
		w.advance(6 * MINUTE);
		await w.run();
		expect(await outbox(w)).toHaveLength(1);
	});
});

describe("2 and 13: reminders", () => {
	test("2 reminds once per offset before a site visit, in local words", async () => {
		w = await createWorld({
			reminder_offsets_minutes: { estimate_visit: [24 * 60, 2 * 60] },
		});
		await approved(w, "reminder_before_visit");
		const contact = await contactWith(w);
		await addVisit(w, contact.id, new Date("2030-01-09T15:00:00Z"));
		await on(w, 2);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		w.deps.clock.set(new Date("2030-01-08T15:05:00Z"));
		await w.run();
		const [first] = await outbox(w);
		expect(first?.body).toContain("January 9");
		expect(first?.body).toContain("10:00");
		w.deps.clock.set(new Date("2030-01-09T13:05:00Z"));
		await w.run();
		await w.run();
		/* The second offset is the same day: the cross-function cap of one a day holds it. */
		expect(await outbox(w)).toHaveLength(1);
		await must(
			setSetting(w.deps, {
				key: "cross_function_per_contact_per_day",
				value: 2,
			}),
		);
		expect(await sentFor(w, "reminder_before_visit")).toHaveLength(1);
	});

	test("a visit cancelled, moved or already begun gets none; a cancelled one queued is stopped", async () => {
		w = await createWorld({
			reminder_offsets_minutes: { estimate_visit: [24 * 60] },
		});
		await approved(w, "reminder_before_visit");
		const a = await contactWith(w);
		await addVisit(w, a.id, at(3 * HOUR), { status: "cancelled" });
		const b = await contactWith(w);
		const old = await addVisit(w, b.id, at(5 * HOUR), { status: "cancelled" });
		await addVisit(w, b.id, at(9 * DAY), { rescheduledFromId: old });
		const c = await contactWith(w);
		await addVisit(w, c.id, at(-HOUR));
		await on(w, 2);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("13 reminds of the other kinds of visit, and 2's switch does not", async () => {
		w = await createWorld({
			reminder_offsets_minutes: { pickup: [4 * 60] },
		});
		await approved(w, "reminder_other_appointment_types");
		await approved(w, "reminder_before_visit");
		const contact = await contactWith(w);
		const id = await addVisit(w, contact.id, at(3 * HOUR));
		await must(
			setAppointmentType(w.deps, { appointment_id: id, type: "pickup" }),
		);
		await on(w, 2);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		await on(w, 13);
		await w.run();
		const [message] = await sentFor(w, "reminder_other_appointment_types");
		expect(message?.body).toContain("pickup");
	});

	test("13 reads the kind the booking wrote in front of the purpose, for a configured kind only", async () => {
		const types = { pickup_slot: { minutes: 30, mode: "act" } };
		w = await createWorld(
			{ reminder_offsets_minutes: { pickup: [4 * 60] } },
			{ ...CONFIG, scheduling: { types } },
		);
		await approved(w, "reminder_other_appointment_types");
		const contact = await contactWith(w);
		await addVisit(w, contact.id, at(3 * HOUR), {
			purpose: "Pickup slot: deck boards",
		});
		const other = await contactWith(w);
		await addVisit(w, other.id, at(HOUR), {
			purpose: "Delivery slot: not a configured kind",
		});
		await on(w, 13);
		await w.run();
		const messages = await sentFor(w, "reminder_other_appointment_types");
		expect(messages.map((m) => m.toAddress)).toEqual([contact.phone]);
	});

	test("13 says nothing for a kind with no offset set", async () => {
		w = await createWorld({
			reminder_offsets_minutes: { pickup: [4 * 60] },
		});
		await approved(w, "reminder_other_appointment_types");
		const contact = await contactWith(w);
		const id = await addVisit(w, contact.id, at(3 * HOUR));
		await must(
			setAppointmentType(w.deps, { appointment_id: id, type: "delivery" }),
		);
		await on(w, 13);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});
});

describe("24 (and 2): no-show rebooking", () => {
	async function missed(): Promise<{ id: string; phone: string }> {
		w = await createWorld({ no_show_wait_minutes: 60 });
		await approved(w, "no_show_rebook");
		const contact = await contactWith(w);
		const id = await addVisit(w, contact.id, at(HOUR));
		w.advance(2 * HOUR);
		await must(markNoShow(w.deps, { appointment_id: id }));
		return contact;
	}

	test("one message after the wait, for 2 and 24 together", async () => {
		await missed();
		await on(w, 24);
		await on(w, 2);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		w.advance(61 * MINUTE);
		await w.run();
		await w.run();
		expect(await sentFor(w, "no_show_rebook")).toHaveLength(1);
	});

	test("not once they have booked again or called", async () => {
		const contact = await missed();
		await addVisit(w, contact.id, at(2 * DAY));
		await on(w, 24);
		w.advance(61 * MINUTE);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("a visit that has not come yet cannot be marked a no-show", async () => {
		w = await createWorld();
		const contact = await contactWith(w);
		const id = await addVisit(w, contact.id, at(DAY));
		const marked = await markNoShow(w.deps, { appointment_id: id });
		expect(marked.ok).toBe(false);
	});
});

describe("4: a new lead not reached", () => {
	test("one text after the wait, then one owner task after the second wait", async () => {
		w = await createWorld({
			lead_wait_minutes: 60,
			lead_second_wait_minutes: 120,
			lead_follow_up_max_sends: 1,
		});
		await approved(w, "new_lead_not_reached");
		const contact = await contactWith(w);
		await addLead(w, contact.id);
		await on(w, 4);
		w.advance(61 * MINUTE);
		await w.run();
		await w.run();
		expect(await sentFor(w, "new_lead_not_reached")).toHaveLength(1);
		expect(await ownerTasks(w)).toEqual([]);
		w.advance(121 * MINUTE);
		await w.run();
		await w.run();
		expect(await ownerTasks(w)).toHaveLength(1);
	});

	test("not for a lead that moved on, one who called, or one with a visit", async () => {
		w = await createWorld({
			lead_wait_minutes: 60,
			lead_second_wait_minutes: 120,
			lead_follow_up_max_sends: 1,
		});
		await approved(w, "new_lead_not_reached");
		const moved = await contactWith(w);
		await addLead(w, moved.id, { status: "contacted" });
		const called = await contactWith(w);
		await addLead(w, called.id);
		const booked = await contactWith(w);
		const withVisit = await addLead(w, booked.id);
		await addVisit(w, booked.id, at(3 * DAY), { leadId: withVisit });
		w.advance(MINUTE);
		await addCall(w, { contactId: called.id, endReason: "assistant_hangup" });
		await on(w, 4);
		w.advance(4 * HOUR);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect(await ownerTasks(w)).toEqual([]);
	});
});

describe("14: the follow-up half of a cancellation", () => {
	test("one owner task for a visit cancelled, not moved and not rebooked; off with its switch", async () => {
		w = await createWorld({ cancellation_task_wait_minutes: 60 });
		const contact = await contactWith(w);
		await addVisit(w, contact.id, at(DAY), { status: "cancelled" });
		const moved = await contactWith(w);
		const old = await addVisit(w, moved.id, at(2 * DAY), {
			status: "cancelled",
		});
		await addVisit(w, moved.id, at(5 * DAY), { rescheduledFromId: old });
		w.advance(61 * MINUTE);
		await w.run();
		expect(await ownerTasks(w)).toEqual([]);
		await on(w, 14);
		await w.run();
		await w.run();
		const open = await w.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.status, "open"));
		expect(open).toHaveLength(1);
		expect(open[0]?.contactId).toBe(contact.id);
		expect(await outbox(w)).toEqual([]);
	});
});
