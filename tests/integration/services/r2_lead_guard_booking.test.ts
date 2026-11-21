// r2-money-leads $6 (CORE-7), booking and direct paths: no lead status is written that skips a
// guard. A construction lead with no location or timing cannot become `qualified` as a side
// effect of a booking. The booking itself still commits; the lead keeps the last status whose
// guard passed; the refused transition is recorded as an audit event and as a note on the
// owner's task for the call naming the missing lead details.
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	appointments,
	auditEvents,
	leads,
	tasks,
} from "../../../src/db/schema.js";
import { bookAppointment } from "../../../src/services/booking.js";
import { startCall } from "../../../src/services/calls.js";
import {
	advanceLead,
	type LeadInput,
	upsertLeadForCall,
} from "../../../src/services/intake.js";
import {
	confirmDetailsOnCall,
	contactIdOfCall,
} from "../../support/confirmed_details.js";
import { CallHarness } from "../tools/harness.js";
import { createTestDeps, SCHEDULING_CONFIG, type TestDeps } from "./support.js";

/** Tuesday 2030-01-08 10:00 Toronto: bookable under SCHEDULING_CONFIG. */
const SLOT = new Date("2030-01-08T15:00:00.000Z");

let deps: TestDeps;
afterEach(async () => {
	await deps.close();
});

async function caller(lead: LeadInput) {
	deps = await createTestDeps(SCHEDULING_CONFIG);
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: "book-1",
		from_e164: "+14165550101",
		to_e164: null,
		is_simulated: true,
	});
	// Wave 3 task 4 (K-08): details are confirmed on the call, as a call does; a direct
	// confirmed save no longer lets a call book or hold.
	await confirmDetailsOnCall(deps, call.id, {
		full_name: "Ana Lima",
		phone_e164: "+14165550101",
	});
	const saved = { contact_id: await contactIdOfCall(deps, call.id) };
	const created = await upsertLeadForCall(deps, call.id, lead);
	if (!created.ok) throw new Error("lead fixture refused");
	return {
		call_id: call.id,
		contact_id: saved.contact_id,
		lead_id: created.value.lead_id,
	};
}

async function book(c: Awaited<ReturnType<typeof caller>>) {
	return bookAppointment(deps, {
		call_id: c.call_id,
		contact_id: c.contact_id,
		starts_at: SLOT,
		purpose: "deck estimate",
		lead_id: c.lead_id,
	});
}

async function leadStatus(db: TestDeps["db"], lead_id: string) {
	const [row] = await db.select().from(leads).where(eq(leads.id, lead_id));
	return row?.status;
}

async function refusalData(db: TestDeps["db"], lead_id: string) {
	const rows = await db
		.select()
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.action, "lead_transition_refused"),
				eq(auditEvents.entityId, lead_id),
			),
		);
	return rows.map((row) => row.data);
}

async function leadTaskBodies(
	db: TestDeps["db"],
	call_id: string,
	lead_id: string,
): Promise<string[]> {
	const rows = await db
		.select()
		.from(tasks)
		.where(and(eq(tasks.callId, call_id), eq(tasks.leadId, lead_id)));
	return rows.map((row) => row.body ?? "");
}

const UNQUALIFIED = { kind: "construction", job_type: "deck" } as const;
const LOCATION_ONLY = { ...UNQUALIFIED, location_text: "Etobicoke" };

describe("$6 bookAppointment: the booking commits, the lead skips no guard", () => {
	test("an unqualified lead: the appointment is booked", async () => {
		const c = await caller(UNQUALIFIED);
		const booked = await book(c);
		expect(booked.ok).toBe(true);
		expect(await deps.db.select().from(appointments)).toHaveLength(1);
	});

	test("an unqualified lead stays new and the booking reports the refused transition", async () => {
		const c = await caller(UNQUALIFIED);
		const booked = await book(c);
		expect(await leadStatus(deps.db, c.lead_id)).toBe("new");
		expect(booked).toMatchObject({
			ok: true,
			value: { lead_transition: { ok: false } },
		});
	});

	test("an unqualified lead: the refusal is audited with the missing details", async () => {
		const c = await caller(UNQUALIFIED);
		await book(c);
		expect(await refusalData(deps.db, c.lead_id)).toEqual([
			expect.objectContaining({ missing: ["location", "timing"] }),
		]);
	});

	test("an unqualified lead: the owner's task for the call says which details are missing", async () => {
		const c = await caller(UNQUALIFIED);
		await book(c);
		const bodies = await leadTaskBodies(deps.db, c.call_id, c.lead_id);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]).toMatch(/location/i);
		expect(bodies[0]).toMatch(/timing/i);
	});

	test("a lead with location but no timing stays new; the refusal names timing only", async () => {
		const c = await caller(LOCATION_ONLY);
		await book(c);
		expect(await leadStatus(deps.db, c.lead_id)).toBe("new");
		expect(await refusalData(deps.db, c.lead_id)).toEqual([
			expect.objectContaining({ missing: ["timing"] }),
		]);
		expect(await leadTaskBodies(deps.db, c.call_id, c.lead_id)).toEqual([
			expect.stringMatching(/timing/i),
		]);
	});

	test("guard: a qualified lead becomes estimate_scheduled and nothing is refused", async () => {
		const c = await caller({ ...LOCATION_ONLY, timing_text: "spring" });
		const booked = await book(c);
		expect(booked).toMatchObject({
			ok: true,
			value: { lead_transition: { ok: true } },
		});
		expect(await leadStatus(deps.db, c.lead_id)).toBe("estimate_scheduled");
		expect(await refusalData(deps.db, c.lead_id)).toEqual([]);
	});
});

describe("$6 book_appointment commit (the caller agreed to the visit)", () => {
	test("an unqualified lead: the caller is booked, the lead stays new, the owner is told", async () => {
		const h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		deps = h.deps;
		await h.saveContact();
		const lead = await h.tool("create_lead", UNQUALIFIED);
		const lead_id = lead.data?.lead_id as string;
		const result = await h.proposeAndConfirm("book_appointment", {
			starts_at: SLOT.toISOString(),
			purpose: "deck estimate",
		});
		expect(result.status).toBe("ok");
		expect(result.speak).toMatch(/^You're booked for /);
		expect(await h.appointmentsForCall(h.callId)).toHaveLength(1);
		expect(await leadStatus(h.deps.db, lead_id)).toBe("new");
		expect(await refusalData(h.deps.db, lead_id)).toEqual([
			expect.objectContaining({ missing: ["location", "timing"] }),
		]);
		expect(await leadTaskBodies(h.deps.db, h.callId, lead_id)).toEqual([
			expect.stringMatching(/location.*timing|timing.*location/is),
		]);
	});
});

describe("$6 advanceLead directly", () => {
	test("new -> estimate_scheduled for an unqualified lead is refused at qualified, recorded and noted", async () => {
		const c = await caller(UNQUALIFIED);
		const moved = await advanceLead(
			deps,
			c.lead_id,
			"estimate_scheduled",
			"receptionist",
		);
		expect(moved.ok).toBe(false);
		expect(await leadStatus(deps.db, c.lead_id)).toBe("new");
		expect(await refusalData(deps.db, c.lead_id)).toEqual([
			expect.objectContaining({ missing: ["location", "timing"] }),
		]);
		expect(await leadTaskBodies(deps.db, c.call_id, c.lead_id)).toHaveLength(1);
	});

	test("new -> qualified directly for an unqualified lead is refused, not written", async () => {
		const c = await caller(LOCATION_ONLY);
		const moved = await advanceLead(deps, c.lead_id, "qualified", "owner");
		expect(moved.ok).toBe(false);
		expect(await leadStatus(deps.db, c.lead_id)).toBe("new");
		expect(await refusalData(deps.db, c.lead_id)).toEqual([
			expect.objectContaining({ missing: ["timing"] }),
		]);
	});
});

// RM-2 (ruling 4): only construction leads carry the location-and-timing rule. General and
// product leads with neither detail keep moving through the normal edges, unrefused.
const UNGUARDED = [
	["general", { kind: "general", details: "a question about the shop" }],
	["product", { kind: "product", details: "wants cedar posts" }],
] as const;

describe("RM-2 guard: general and product leads are not held by the construction rule", () => {
	test.each(UNGUARDED)(
		"a %s lead with no location or timing is booked and reaches estimate_scheduled, unrefused",
		async (_kind, lead) => {
			const c = await caller(lead);
			const booked = await book(c);
			expect(booked).toMatchObject({
				ok: true,
				value: { lead_transition: { ok: true } },
			});
			expect(await leadStatus(deps.db, c.lead_id)).toBe("estimate_scheduled");
			expect(await refusalData(deps.db, c.lead_id)).toEqual([]);
			expect(await leadTaskBodies(deps.db, c.call_id, c.lead_id)).toEqual([]);
		},
	);

	test.each(UNGUARDED)(
		"advanceLead on a %s lead with no location or timing is not refused",
		async (_kind, lead) => {
			const c = await caller(lead);
			const moved = await advanceLead(
				deps,
				c.lead_id,
				"qualified",
				"receptionist",
			);
			expect(moved).toMatchObject({ ok: true, value: { to: "qualified" } });
			expect(await leadStatus(deps.db, c.lead_id)).toBe("qualified");
			expect(await refusalData(deps.db, c.lead_id)).toEqual([]);
			expect(await leadTaskBodies(deps.db, c.call_id, c.lead_id)).toEqual([]);
		},
	);
});
