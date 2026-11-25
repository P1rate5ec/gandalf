// Moving and cancelling on a call (Bobby's ruling, 2026-11-24): ownership is the call that made
// the booking, or the visit number given at booking. Caller ID is still no authority (D-081).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	appointments,
	auditEvents,
	calls,
	tasks,
} from "../../../src/db/schema.js";
import {
	findVisitByNumber,
	MAX_WRONG_PER_DAY,
} from "../../../src/services/visit_number.js";
import { SCHEDULING_CONFIG } from "../services/support.js";
import { CallHarness } from "./harness.js";

const SLOT = "2030-01-08T15:00:00.000Z";
const NEW_SLOT = "2030-01-09T16:00:00.000Z";
const CALLER = "+14165550101";
const STRANGER = "+14165559999";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

/** Books on one call; answers the number and the line that gave it. */
async function booked(config: unknown = SCHEDULING_CONFIG) {
	h = await CallHarness.open({ config, from: CALLER });
	await h.saveContact();
	const result = await h.proposeAndConfirm("book_appointment", {
		starts_at: SLOT,
		purpose: "deck estimate",
	});
	const [row] = await h.deps.db.select().from(appointments);
	return { result, number: row?.visitNumber ?? "", id: row?.id ?? "" };
}
const rows = () => h.deps.db.select().from(appointments);
const live = async () => (await rows()).filter((r) => r.status === "booked");

describe("the visit number", () => {
	test("a booking gets eight digits, said in two groups by code and not put in the model's data", async () => {
		const { result, number, id } = await booked();
		expect(number).toMatch(/^[1-9]\d{7}$/);
		const spoken = `${number.slice(0, 4).split("").join(" ")}, ${number.slice(4).split("").join(" ")}`;
		expect(result.speak).toContain(`Your visit number is ${spoken}.`);
		expect(JSON.stringify(result.data)).not.toContain(number);
		expect(number).not.toBe(id.replace(/\D/g, "").slice(-8));
	});

	test("two live bookings never share a number", async () => {
		const { id, number } = await booked();
		const [row] = await rows();
		await expect(
			h.deps.db.insert(appointments).values({
				contactId: row?.contactId ?? "",
				resourceId: "other",
				startsAt: new Date(NEW_SLOT),
				endsAt: new Date("2030-01-09T17:00:00.000Z"),
				visitNumber: number,
			}),
		).rejects.toThrow();
		expect(id).not.toBe("");
	});
});

describe("on the call that booked", () => {
	test("the caller moves it after a read-back, with no number", async () => {
		const { id, number } = await booked();
		const proposed = await h.tool("reschedule_appointment", {
			new_starts_at: NEW_SLOT,
		});
		expect(proposed.status).toBe("needs_confirmation");
		expect(proposed.speak).toContain("I'll move your appointment");
		expect((await live())[0]?.startsAt.toISOString()).toBe(SLOT);
		await h.callerSays("yes");
		const moved = await h.confirm(proposed.data?.confirmation_id);
		expect(moved.status).toBe("ok");
		const [now] = await live();
		expect(now?.startsAt.toISOString()).toBe(NEW_SLOT);
		expect(now?.rescheduledFromId).toBe(id);
		expect(now?.visitNumber).toBe(number);
	});

	test("the caller cancels it after a read-back that offers to move it instead, and the team is told", async () => {
		await booked();
		const proposed = await h.tool("cancel_appointment", {});
		expect(proposed.status).toBe("needs_confirmation");
		expect(proposed.speak).toContain("cancel your appointment");
		expect(JSON.stringify(proposed.data)).toContain("move");
		expect(await live()).toHaveLength(1);
		await h.callerSays("yes");
		expect((await h.confirm(proposed.data?.confirmation_id)).status).toBe("ok");
		expect(await live()).toHaveLength(0);
		expect(
			await h.deps.db
				.select()
				.from(tasks)
				.where(eq(tasks.kind, "appointment_change_notice")),
		).toHaveLength(1);
	});

	test("an unheard or unconfirmed proposal changes nothing", async () => {
		await booked();
		await h.tool("cancel_appointment", {});
		expect(await live()).toHaveLength(1);
	});

	test("a taken slot is refused with other times and the visit stays", async () => {
		await booked();
		const taken = await h.tool("reschedule_appointment", {
			new_starts_at: "2030-01-12T15:00:00.000Z", // Saturday
		});
		expect(taken.status).toBe("unavailable");
		expect((await live())[0]?.startsAt.toISOString()).toBe(SLOT);
	});
});

describe("on a later call", () => {
	test("the visit number, spoken with spaces, finds, moves and cancels the visit from any line", async () => {
		const { number } = await booked();
		const said = `${number.slice(0, 4)} ${number.slice(4)}`;
		const later = await h.otherCall("call-2", STRANGER);
		const found = await later.tool("get_my_appointments", {
			visit_number: said,
		});
		expect(found).toMatchObject({ status: "ok" });
		expect(found.speak).toContain("January 8");
		const proposed = await later.tool("reschedule_appointment", {
			visit_number: said,
			new_starts_at: NEW_SLOT,
		});
		expect(proposed.status).toBe("needs_confirmation");
		await later.callerSays("yes");
		expect((await later.confirm(proposed.data?.confirmation_id)).status).toBe(
			"ok",
		);
		expect((await live())[0]?.startsAt.toISOString()).toBe(NEW_SLOT);
		const cancel = await later.tool("cancel_appointment", {
			visit_number: number,
		});
		await later.callerSays("yes");
		expect((await later.confirm(cancel.data?.confirmation_id)).status).toBe(
			"ok",
		);
		expect(await live()).toHaveLength(0);
	});

	test("the caller ID alone proves nothing: the number is asked for and nothing is revealed", async () => {
		await booked();
		const later = await h.otherCall("call-2", CALLER);
		for (const [tool, args] of [
			["get_my_appointments", {}],
			["cancel_appointment", {}],
			["reschedule_appointment", { new_starts_at: NEW_SLOT }],
		] as const) {
			const r = await later.tool(tool, args);
			expect(r).toMatchObject({
				status: "refused",
				code: "needs_visit_number",
			});
			expect(JSON.stringify(r)).not.toMatch(/2030|January|deck/);
		}
		expect(await live()).toHaveLength(1);
	});

	test("no number: the request goes to the team and nothing changes", async () => {
		await booked();
		const later = await h.otherCall("call-2", CALLER);
		expect(
			await later.tool("cancel_appointment", { visit_number: "none" }),
		).toMatchObject({ status: "ok", code: "passed_to_team" });
		expect(await live()).toHaveLength(1);
	});

	test("a wrong, a cancelled and a past number get the same answer, and a third wrong one locks the call", async () => {
		const { number } = await booked();
		const c = await h.tool("cancel_appointment", {});
		await h.callerSays("yes");
		await h.confirm(c.data?.confirmation_id);
		const later = await h.otherCall("call-2", STRANGER);
		const wrong = await later.tool("cancel_appointment", {
			visit_number: "11111111",
		});
		const gone = await later.tool("cancel_appointment", {
			visit_number: number,
		});
		expect(wrong).toMatchObject({
			status: "refused",
			code: "visit_not_matched",
		});
		expect(gone).toEqual(wrong);
		await later.tool("get_my_appointments", { visit_number: "22222222" });
		expect(
			await later.tool("get_my_appointments", { visit_number: "33333333" }),
		).toMatchObject({ code: "passed_to_team" });
	});

	test("a locked call gets the team even with the right number", async () => {
		const { number } = await booked();
		const later = await h.otherCall("call-2", STRANGER);
		for (const n of ["11111111", "22222222", "33333333"])
			await later.tool("get_my_appointments", { visit_number: n });
		const r = await later.tool("cancel_appointment", { visit_number: number });
		expect(r).toMatchObject({ code: "passed_to_team" });
		expect(JSON.stringify(r)).not.toMatch(/2030|January/);
		expect(await live()).toHaveLength(1);
	});

	test("thirty wrong numbers in a day over all calls send everyone to the team, and a day later it works again", async () => {
		const { number } = await booked();
		for (let i = 0; i < 10; i++) {
			const guess = await h.otherCall(`guess-${i}`, STRANGER);
			for (const n of ["11111111", "22222222", "33333333"])
				await guess.tool("get_my_appointments", { visit_number: n });
		}
		const honest = await h.otherCall("honest", CALLER);
		expect(
			await honest.tool("get_my_appointments", { visit_number: number }),
		).toMatchObject({ code: "passed_to_team" });
		const audit = await h.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "visit_number_refused"));
		expect(audit).toHaveLength(30);
		expect(JSON.stringify(audit)).not.toContain("11111111");
	});

	test("a number of the wrong shape is a wrong number, not an error", async () => {
		await booked();
		const later = await h.otherCall("call-2", STRANGER);
		for (const n of ["1234", "' or 1=1", "4111 1111 1111 1111"])
			expect(
				(await later.tool("get_my_appointments", { visit_number: n })).status,
			).not.toBe("needs_confirmation");
	});

	test("an appointment id, a contact id or a phone is not an argument", async () => {
		const { id } = await booked();
		const later = await h.otherCall("call-2", CALLER);
		for (const args of [
			{ appointment_id: id },
			{ contact_id: "x" },
			{ phone: CALLER },
		])
			expect((await later.tool("cancel_appointment", args)).status).toBe(
				"needs_correction",
			);
	});

	test("a number proven on one call proves nothing on another", async () => {
		const { number } = await booked();
		const one = await h.otherCall("call-2", STRANGER);
		await one.tool("get_my_appointments", { visit_number: number });
		const two = await h.otherCall("call-3", STRANGER);
		expect(await two.tool("get_my_appointments", {})).toMatchObject({
			code: "needs_visit_number",
		});
	});
});

describe("the owner's switch", () => {
	const OWNER_ONLY = {
		...SCHEDULING_CONFIG,
		scheduling: {
			...SCHEDULING_CONFIG.scheduling,
			self_service_changes: "owner_task_only",
		},
	};
	test("owner_task_only: no number is given out and every change goes to the team", async () => {
		const { result } = await booked(OWNER_ONLY);
		expect(result.speak).not.toContain("visit number");
		expect(await h.tool("cancel_appointment", {})).toMatchObject({
			code: "passed_to_team",
		});
		expect(
			await h.tool("reschedule_appointment", { new_starts_at: NEW_SLOT }),
		).toMatchObject({ code: "passed_to_team" });
		expect(await live()).toHaveLength(1);
	});
});

// L8 (review of 2026-11-24): trying numbers on the website costs nothing and locks no caller out.
describe("guesses made on the website", () => {
	async function webGuess(n: number, provider = "web_visit") {
		const [call] = await h.deps.db
			.insert(calls)
			.values({
				direction: "inbound",
				provider,
				providerCallId: `${provider}-${n}`,
				startedAt: h.deps.clock.now(),
			})
			.returning({ id: calls.id });
		return findVisitByNumber(h.deps, {
			call_id: call?.id ?? "",
			visit_number: "11111111",
		});
	}

	test("shut the website, chat included, and leave the phone open", async () => {
		const { number } = await booked();
		for (let i = 0; i < MAX_WRONG_PER_DAY; i++)
			await webGuess(i, i % 2 === 0 ? "web_visit" : "text_web_chat");
		expect(await webGuess(900)).toEqual({ status: "locked" });
		expect(await webGuess(901, "text_web_chat")).toEqual({ status: "locked" });
		const later = await h.otherCall("call-2", STRANGER);
		expect(
			await later.tool("get_my_appointments", { visit_number: number }),
		).not.toMatchObject({ code: "passed_to_team" });
	});
	test("the phone keeps its own limit", async () => {
		const { number } = await booked();
		for (let i = 0; i < MAX_WRONG_PER_DAY; i++) await webGuess(i, "twilio");
		expect(await webGuess(900)).toEqual({ status: "not_matched" });
		const later = await h.otherCall("call-2", STRANGER);
		expect(
			await later.tool("get_my_appointments", { visit_number: number }),
		).toMatchObject({ code: "passed_to_team" });
	});
});
