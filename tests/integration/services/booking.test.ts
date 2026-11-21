import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { appointments, leads, tasks } from "../../../src/db/schema.js";
import {
	cancelAppointment,
	rescheduleAppointment,
} from "../../../src/services/appointment_changes.js";
import {
	bookAppointment,
	findSlots,
	isSlotTakenError,
} from "../../../src/services/booking.js";
import { startCall } from "../../../src/services/calls.js";
import { upsertLeadForCall } from "../../../src/services/intake.js";
import {
	confirmDetailsOnCall,
	contactIdOfCall,
} from "../../support/confirmed_details.js";
import {
	auditActions,
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "./support.js";

let deps: TestDeps;
afterEach(async () => {
	await deps.close();
});

const A_PHONE = "+14165550101";
const B_PHONE = "+14165550202";
/** Tuesday 2030-01-08 10:00 Toronto. */
const SLOT_1 = new Date("2030-01-08T15:00:00.000Z");
const SLOT_2 = new Date("2030-01-08T16:00:00.000Z");
const SLOT_3 = new Date("2030-01-08T17:00:00.000Z");

async function setup(config: unknown = SCHEDULING_CONFIG) {
	deps = await createTestDeps(config);
	const caller = async (id: string, phone: string, name: string) => {
		const { call } = await startCall(deps, {
			provider: "sim",
			provider_call_id: id,
			from_e164: phone,
			to_e164: null,
			is_simulated: true,
		});
		// Wave 3 task 4 (K-08): details are confirmed on the call, as a call does; a direct
		// confirmed save no longer lets a call book or hold.
		await confirmDetailsOnCall(deps, call.id, {
			full_name: name,
			phone_e164: phone,
		});
		const saved = { contact_id: await contactIdOfCall(deps, call.id) };
		return { call_id: call.id, contact_id: saved.contact_id };
	};
	return {
		a: await caller("a", A_PHONE, "Ana"),
		b: await caller("b", B_PHONE, "Ben"),
	};
}

describe("findSlots (R-08)", () => {
	test("fails closed when scheduling is disabled or incomplete", async () => {
		deps = await createTestDeps();
		expect((await findSlots(deps, {})).status).toBe("disabled");
		await deps.close();
		deps = await createTestDeps({
			...SCHEDULING_CONFIG,
			scheduling: { ...SCHEDULING_CONFIG.scheduling, slot_minutes: undefined },
		});
		expect((await findSlots(deps, {})).status).toBe("disabled");
	});

	test("excludes booked intervals from the database", async () => {
		const { a } = await setup();
		const before = await findSlots(deps, { limit: 3 });
		expect(before.status).toBe("ok");
		if (before.status !== "ok") return;
		// Earliest: today 11:00 Toronto is 60 min lead after 10:00.
		expect(before.slots[0]?.starts_at.toISOString()).toBe(
			"2030-01-07T16:00:00.000Z",
		);
		await bookAppointment(deps, {
			call_id: a.call_id,
			contact_id: a.contact_id,
			starts_at: new Date("2030-01-07T16:00:00.000Z"),
			purpose: "estimate",
		});
		const after = await findSlots(deps, { limit: 1 });
		if (after.status !== "ok") throw new Error("disabled");
		expect(after.slots[0]?.starts_at.toISOString()).toBe(
			"2030-01-07T17:00:00.000Z",
		);
	});
});

describe("bookAppointment", () => {
	// D-026 (r2-money-leads $6): a lead without location and timing cannot become qualified as a
	// side effect of a booking; the booking still commits and the refused transition is reported.
	// The positive path (a lead with location and timing reaches estimate_scheduled) is proved in
	// r2_lead_guard_booking.test.ts, kept there because this file is already over 400 lines.
	test("books, computes ends_at, audits; an unqualified linked lead stays new and the refusal is reported", async () => {
		const { a } = await setup();
		const lead = await upsertLeadForCall(deps, a.call_id, {
			kind: "construction",
			job_type: "deck",
		});
		if (!lead.ok) throw new Error("lead");
		const booked = await bookAppointment(deps, {
			call_id: a.call_id,
			contact_id: a.contact_id,
			starts_at: SLOT_1,
			purpose: "estimate visit",
			lead_id: lead.value.lead_id,
		});
		expect(booked).toMatchObject({
			ok: true,
			value: { lead_transition: { ok: false } },
		});
		const [row] = await deps.db.select().from(appointments);
		expect(row?.endsAt.toISOString()).toBe("2030-01-08T16:00:00.000Z");
		expect(row?.resourceId).toBe("estimator");
		const [leadRow] = await deps.db.select().from(leads);
		expect(leadRow?.status).toBe("new");
		const actions = await auditActions(deps.db, a.call_id);
		expect(actions).toContain("appointment_booked");
		expect(actions).toContain("lead_transition_refused");
	});

	test("refuses a slot outside the rules and a contact that is not the call's own", async () => {
		const { a, b } = await setup();
		const outside = await bookAppointment(deps, {
			call_id: a.call_id,
			contact_id: a.contact_id,
			starts_at: new Date("2030-01-08T03:00:00.000Z"),
			purpose: "x",
		});
		expect(outside).toMatchObject({
			ok: false,
			error: { code: "not_bookable", reason: "outside_hours" },
		});
		const wrong = await bookAppointment(deps, {
			call_id: a.call_id,
			contact_id: b.contact_id,
			starts_at: SLOT_1,
			purpose: "x",
		});
		expect(wrong).toMatchObject({
			ok: false,
			error: { code: "contact_not_confirmed" },
		});
	});

	test("two concurrent bookings of the same slot: exactly one wins (T-07)", async () => {
		const { a, b } = await setup();
		const results = await Promise.all([
			bookAppointment(deps, {
				call_id: a.call_id,
				contact_id: a.contact_id,
				starts_at: SLOT_2,
				purpose: "x",
			}),
			bookAppointment(deps, {
				call_id: b.call_id,
				contact_id: b.contact_id,
				starts_at: SLOT_2,
				purpose: "y",
			}),
		]);
		expect(results.filter((r) => r.ok)).toHaveLength(1);
		const loser = results.find((r) => !r.ok);
		expect(loser).toMatchObject({ ok: false, error: { code: "slot_taken" } });
		const rows = await deps.db
			.select()
			.from(appointments)
			.where(eq(appointments.status, "booked"));
		expect(rows).toHaveLength(1);
	});

	test("the database exclusion violation (SQLSTATE 23P01) is recognised as slot_taken", async () => {
		const { a, b } = await setup();
		await deps.db.insert(appointments).values({
			contactId: a.contact_id,
			resourceId: "estimator",
			startsAt: SLOT_3,
			endsAt: new Date("2030-01-08T18:00:00.000Z"),
		});
		let caught: unknown;
		try {
			await deps.db.insert(appointments).values({
				contactId: b.contact_id,
				resourceId: "estimator",
				startsAt: SLOT_3,
				endsAt: new Date("2030-01-08T18:00:00.000Z"),
			});
		} catch (error) {
			caught = error;
		}
		expect(isSlotTakenError(caught)).toBe(true);
		expect(isSlotTakenError(new Error("other"))).toBe(false);
	});
});

describe("caller-ID ownership (R-08, T-05)", () => {
	// W3 3a (K-01, K-08; supersedes R-08 and T-05 for a call): `listUpcomingForCaller` is deleted
	// with its only caller (get_my_appointments lists nothing), and its case with it. The kept
	// change services below take the owner-task branch under every configuration: the setting is
	// always `owner_task_only` once parsed, so their direct-change branch is unreachable (Q-W3-18).
	test("reschedule and cancel refuse another contact's appointment exactly like a missing id", async () => {
		const { a, b } = await setup();
		const booked = await bookAppointment(deps, {
			call_id: b.call_id,
			contact_id: b.contact_id,
			starts_at: SLOT_1,
			purpose: "b",
		});
		if (!booked.ok) throw new Error("book");
		const theirs = await rescheduleAppointment(deps, {
			call_id: a.call_id,
			appointment_id: booked.value.appointment_id,
			from_e164: A_PHONE,
			new_starts_at: SLOT_2,
		});
		const missing = await rescheduleAppointment(deps, {
			call_id: a.call_id,
			appointment_id: "00000000-0000-4000-8000-00000000ffff",
			from_e164: A_PHONE,
			new_starts_at: SLOT_2,
		});
		const garbage = await rescheduleAppointment(deps, {
			call_id: a.call_id,
			appointment_id: "1 OR 1=1",
			from_e164: A_PHONE,
			new_starts_at: SLOT_2,
		});
		expect(theirs).toEqual(missing);
		expect(garbage).toEqual(missing);
		expect(theirs).toEqual({
			ok: false,
			error: { code: "not_your_appointment" },
		});
		const cancelTheirs = await cancelAppointment(deps, {
			call_id: a.call_id,
			appointment_id: booked.value.appointment_id,
			from_e164: A_PHONE,
		});
		expect(cancelTheirs).toEqual({
			ok: false,
			error: { code: "not_your_appointment" },
		});
		const noCallerId = await cancelAppointment(deps, {
			call_id: a.call_id,
			appointment_id: booked.value.appointment_id,
			from_e164: null,
		});
		expect(noCallerId).toEqual({
			ok: false,
			error: { code: "not_your_appointment" },
		});
		const [row] = await deps.db.select().from(appointments);
		expect(row?.status).toBe("booked");
	});

	test("reschedule by the owner of the number, default setting: an owner task, and nothing moves", async () => {
		const { a } = await setup();
		const booked = await bookAppointment(deps, {
			call_id: a.call_id,
			contact_id: a.contact_id,
			starts_at: SLOT_1,
			purpose: "a",
		});
		if (!booked.ok) throw new Error("book");
		const moved = await rescheduleAppointment(deps, {
			call_id: a.call_id,
			appointment_id: booked.value.appointment_id,
			from_e164: A_PHONE,
			new_starts_at: SLOT_2,
		});
		expect(moved).toEqual({ ok: true, value: { status: "owner_will_handle" } });
		const rows = await deps.db.select().from(appointments);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: booked.value.appointment_id,
			status: "booked",
			startsAt: SLOT_1,
			rescheduledFromId: null,
		});
		expect(
			await deps.db
				.select()
				.from(tasks)
				.where(eq(tasks.kind, "appointment_change_notice")),
		).toHaveLength(1);
		const actions = await auditActions(deps.db);
		expect(actions).toContain("appointment_change_requested");
		expect(actions).not.toContain("appointment_rescheduled");
	});

	test("a move to a slot that is taken is an owner task too: no slot is checked and both stay booked", async () => {
		const { a, b } = await setup();
		const mine = await bookAppointment(deps, {
			call_id: a.call_id,
			contact_id: a.contact_id,
			starts_at: SLOT_1,
			purpose: "a",
		});
		await bookAppointment(deps, {
			call_id: b.call_id,
			contact_id: b.contact_id,
			starts_at: SLOT_2,
			purpose: "b",
		});
		if (!mine.ok) throw new Error("book");
		const moved = await rescheduleAppointment(deps, {
			call_id: a.call_id,
			appointment_id: mine.value.appointment_id,
			from_e164: A_PHONE,
			new_starts_at: SLOT_2,
		});
		expect(moved).toEqual({ ok: true, value: { status: "owner_will_handle" } });
		const [row] = await deps.db
			.select()
			.from(appointments)
			.where(eq(appointments.id, mine.value.appointment_id));
		expect(row?.status).toBe("booked");
		expect(row?.startsAt).toEqual(SLOT_1);
		expect(
			await deps.db
				.select()
				.from(appointments)
				.where(eq(appointments.status, "booked")),
		).toHaveLength(2);
		expect(await auditActions(deps.db)).not.toContain("booking_slot_taken");
	});

	test("the old value caller_id_match in the document is coerced: cancel and reschedule are owner tasks and nothing changes", async () => {
		const { a } = await setup({
			...SCHEDULING_CONFIG,
			scheduling: {
				...SCHEDULING_CONFIG.scheduling,
				self_service_changes: "caller_id_match",
			},
		});
		expect(deps.config.scheduling.self_service_changes).toBe("owner_task_only");
		const booked = await bookAppointment(deps, {
			call_id: a.call_id,
			contact_id: a.contact_id,
			starts_at: SLOT_1,
			purpose: "a",
		});
		if (!booked.ok) throw new Error("book");
		const cancelled = await cancelAppointment(deps, {
			call_id: a.call_id,
			appointment_id: booked.value.appointment_id,
			from_e164: A_PHONE,
		});
		expect(cancelled).toEqual({
			ok: true,
			value: { status: "owner_will_handle" },
		});
		const moved = await rescheduleAppointment(deps, {
			call_id: a.call_id,
			appointment_id: booked.value.appointment_id,
			from_e164: A_PHONE,
			new_starts_at: SLOT_2,
		});
		expect(moved).toEqual({ ok: true, value: { status: "owner_will_handle" } });
		const rows = await deps.db.select().from(appointments);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.status).toBe("booked");
		const actions = await auditActions(deps.db);
		expect(actions).not.toContain("appointment_cancelled");
		expect(actions).not.toContain("appointment_rescheduled");
		expect(
			await deps.db
				.select()
				.from(tasks)
				.where(eq(tasks.kind, "appointment_change_notice")),
		).toHaveLength(2);
	});

	test("owner_task_only: changes become an owner task and nothing moves", async () => {
		const { a } = await setup({
			...SCHEDULING_CONFIG,
			scheduling: {
				...SCHEDULING_CONFIG.scheduling,
				self_service_changes: "owner_task_only",
			},
		});
		const booked = await bookAppointment(deps, {
			call_id: a.call_id,
			contact_id: a.contact_id,
			starts_at: SLOT_1,
			purpose: "a",
		});
		if (!booked.ok) throw new Error("book");
		const cancelled = await cancelAppointment(deps, {
			call_id: a.call_id,
			appointment_id: booked.value.appointment_id,
			from_e164: A_PHONE,
		});
		expect(cancelled).toEqual({
			ok: true,
			value: { status: "owner_will_handle" },
		});
		const moved = await rescheduleAppointment(deps, {
			call_id: a.call_id,
			appointment_id: booked.value.appointment_id,
			from_e164: A_PHONE,
			new_starts_at: SLOT_2,
		});
		expect(moved).toEqual({ ok: true, value: { status: "owner_will_handle" } });
		const [row] = await deps.db.select().from(appointments);
		expect(row?.status).toBe("booked");
		expect(
			(
				await deps.db
					.select()
					.from(tasks)
					.where(eq(tasks.kind, "appointment_change_notice"))
			).length,
		).toBeGreaterThan(0);
	});
});
