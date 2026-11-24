/**
 * Appointment types from configuration (`scheduling.types`). Each type has its own length and
 * says whether the receptionist books it (`act`) or only asks the team for it (`draft`). With
 * no types configured, finding and booking behave exactly as before.
 */
import { afterEach, describe, expect, test } from "vitest";
import {
	ConfigError,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import {
	bookAppointment,
	checkSlot,
	findSlots,
} from "../../../src/services/booking.js";
import { CallHarness } from "./harness.js";

const scheduling = (types?: unknown) => ({
	locale: { default_country: "CA", timezone: "America/Toronto" },
	scheduling: {
		enabled: true,
		resource_id: "estimator",
		weekly: [
			{ day: 1, open: "09:00", close: "17:00" },
			{ day: 2, open: "09:00", close: "17:00" },
			// Too short for an estimate visit, long enough for a call.
			...(types === undefined
				? []
				: [{ day: 3, open: "09:00", close: "09:30" }]),
		],
		slot_minutes: 60,
		max_days_ahead: 14,
		...(types === undefined ? {} : { types }),
	},
});
const TYPES = {
	estimate_visit: { minutes: 90, mode: "act" },
	owner_call: { minutes: 15, mode: "act" },
	delivery_slot: { minutes: 60, mode: "draft" },
};

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

async function slots(type?: string): Promise<{ starts_at: string }[]> {
	const found = await (h as CallHarness).tool("find_appointment_slots", {
		...(type === undefined ? {} : { appointment_type: type }),
	});
	expect(found.status).toBe("ok");
	return found.data?.slots as { starts_at: string }[];
}

describe("configuration", () => {
	test("types are closed, default to none, and refuse a bad length or mode", () => {
		expect(parseBusinessConfig({}).scheduling.types).toEqual({});
		expect(parseBusinessConfig(scheduling(TYPES)).scheduling.types).toEqual(
			TYPES,
		);
		for (const bad of [
			{ birthday_party: { minutes: 30, mode: "act" } },
			{ owner_call: { minutes: 0, mode: "act" } },
			{ owner_call: { minutes: 1441, mode: "act" } },
			{ owner_call: { minutes: 15, mode: "auto" } },
			{ owner_call: { minutes: 15 } },
		])
			expect(() => parseBusinessConfig(scheduling(bad))).toThrow(ConfigError);
	});
});

describe("no types configured", () => {
	test("find and book behave as before, whatever type the model names", async () => {
		h = await CallHarness.open({ config: scheduling() });
		await h.saveContact();
		const found = await h.tool("find_appointment_slots", {});
		expect(Object.keys(found.data ?? {})).toEqual(["slots"]);
		const typed = await h.tool("find_appointment_slots", {
			appointment_type: "owner_call",
		});
		expect(typed.data).toEqual(found.data);
		const [first] = await slots();
		const proposed = await h.tool("book_appointment", {
			starts_at: first?.starts_at,
			purpose: "porch",
			appointment_type: "delivery_slot",
		});
		expect(proposed.speak).toContain("I can book an appointment for ");
		const row = await h.actionRow(String(proposed.data?.confirmation_id));
		expect(row.payload).toEqual({
			starts_at: first?.starts_at,
			purpose: "porch",
		});
		await h.callerSays("yes please");
		const booked = await h.confirm(proposed.data?.confirmation_id);
		expect(booked.status).toBe("ok");
		const [appointment] = await h.appointmentsForCall(h.callId);
		expect(appointment?.purpose).toBe("porch");
		expect(Number(appointment?.endsAt) - Number(appointment?.startsAt)).toBe(
			3_600_000,
		);
	});
});

describe("types configured", () => {
	test("a missing type is asked for, an unconfigured one is not offered", async () => {
		h = await CallHarness.open({ config: scheduling(TYPES) });
		await h.saveContact();
		for (const name of ["find_appointment_slots", "book_appointment"]) {
			const base =
				name === "book_appointment"
					? { starts_at: "2030-01-07T16:00:00Z", purpose: "x" }
					: {};
			expect(await h.tool(name, base)).toMatchObject({
				status: "needs_correction",
				code: "appointment_type_required",
				data: { types: ["estimate_visit", "owner_call", "delivery_slot"] },
			});
			expect(
				await h.tool(name, { ...base, appointment_type: "pickup_slot" }),
			).toMatchObject({ status: "unavailable", code: "type_not_offered" });
		}
		expect(await h.appointmentsForCall(h.callId)).toEqual([]);
	});

	test("the only configured type needs no naming", async () => {
		h = await CallHarness.open({
			config: scheduling({ owner_call: { minutes: 15, mode: "act" } }),
		});
		const [a, b] = await slots();
		expect(
			Date.parse(b?.starts_at ?? "") - Date.parse(a?.starts_at ?? ""),
		).toBe(15 * 60_000);
	});

	test("an act type is read back by name and booked for its own length", async () => {
		h = await CallHarness.open({ config: scheduling(TYPES) });
		await h.saveContact();
		const [first] = await slots("estimate_visit");
		const proposed = await h.tool("book_appointment", {
			starts_at: first?.starts_at,
			purpose: "porch",
			appointment_type: "estimate_visit",
		});
		expect(proposed.speak).toContain("I can book an estimate visit for ");
		await h.callerSays("yes please");
		const booked = await h.confirm(proposed.data?.confirmation_id);
		expect(booked.speak).toContain("You're booked for ");
		const [row] = await h.appointmentsForCall(h.callId);
		expect(Number(row?.endsAt) - Number(row?.startsAt)).toBe(90 * 60_000);
		expect(row?.purpose).toBe("Estimate visit: porch");
	});

	test("a type never uses a window too short for it", async () => {
		h = await CallHarness.open({ config: scheduling(TYPES) });
		const wednesday = {
			from: new Date("2030-01-09T05:00:00Z"),
			to: new Date("2030-01-10T05:00:00Z"),
		};
		const call = await findSlots(h.deps, { ...wednesday, type: "owner_call" });
		const visit = await findSlots(h.deps, {
			...wednesday,
			type: "estimate_visit",
		});
		expect(call.status === "ok" && call.slots.length).toBe(2);
		expect(visit.status === "ok" && visit.slots.length).toBe(0);
	});

	test("types of different lengths never overlap on the one calendar", async () => {
		h = await CallHarness.open({ config: scheduling(TYPES) });
		await h.saveContact();
		const at = "2030-01-08T15:00:00.000Z"; // 10:00 to 11:30 Toronto
		const done = await h.proposeAndConfirm("book_appointment", {
			starts_at: "2030-01-08T15:30:00.000Z",
			purpose: "porch",
			appointment_type: "estimate_visit",
		});
		expect(done.status).toBe("ok");
		const inside = await checkSlot(
			h.deps,
			new Date("2030-01-08T16:00:00Z"),
			undefined,
			"owner_call",
		);
		expect(inside).toMatchObject({ ok: false, error: { code: "slot_taken" } });
		const before = await checkSlot(
			h.deps,
			new Date(at),
			undefined,
			"owner_call",
		);
		expect(before.ok).toBe(true);
	});

	test("a draft type becomes a request for the team and never a booking", async () => {
		h = await CallHarness.open({ config: scheduling(TYPES) });
		await h.saveContact();
		const found = await h.tool("find_appointment_slots", {
			appointment_type: "delivery_slot",
		});
		expect(found.data).toMatchObject({
			appointment_type: "delivery_slot",
			team_confirms: true,
		});
		expect(found.speak).toContain("The team confirms the time");
		const [first] = (found.data?.slots ?? []) as { starts_at: string }[];
		const proposed = await h.tool("book_appointment", {
			starts_at: first?.starts_at,
			purpose: "two pallets",
			appointment_type: "delivery_slot",
		});
		expect(proposed.status).toBe("needs_confirmation");
		expect(proposed.speak).toContain("I can ask the team for a delivery slot");
		await h.callerSays("yes please");
		const done = await h.confirm(proposed.data?.confirmation_id);
		expect(done).toMatchObject({
			status: "ok",
			code: "appointment_requested",
		});
		expect(done.speak).toContain("It's a request until they confirm it.");
		expect(done.speak).not.toMatch(/booked/i);
		expect(await h.appointmentsForCall(h.callId)).toEqual([]);
		const task = (await h.tasks()).find((t) =>
			t.title.startsWith("Appointment request: delivery slot"),
		);
		expect(task).toMatchObject({ kind: "follow_up", status: "open" });
		expect(task?.body).toContain("two pallets");
		expect(task?.body).toContain("Nothing was booked.");
		expect(task?.contactId).not.toBeNull();
		expect(await h.auditActions()).toContain("appointment_requested");
	});

	test("the booking service itself refuses a draft type and a missing type", async () => {
		h = await CallHarness.open({ config: scheduling(TYPES) });
		await h.saveContact();
		const contact = (await h.deps.db.query.contacts.findMany())[0];
		const base = {
			call_id: h.callId,
			contact_id: String(contact?.id),
			starts_at: new Date("2030-01-08T14:00:00Z"),
			purpose: "x",
		};
		for (const [input, reason] of [
			[base, "type_required"],
			[{ ...base, type: "delivery_slot" as const }, "type_is_draft"],
			[{ ...base, type: "pickup_slot" as const }, "type_not_offered"],
		] as const)
			expect(await bookAppointment(h.deps, input)).toMatchObject({
				ok: false,
				error: { code: "scheduling_disabled", reason },
			});
	});
});
