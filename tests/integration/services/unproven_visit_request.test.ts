// Invariant 7 (never lose the lead) for the visit number (Bobby's ruling, 2026-11-24): a caller
// who wants to move, cancel or ask about a visit and cannot prove it (no visit number, a wrong
// one, or a visit gone before the yes) leaves exactly one task for the team when the call ends,
// also when the call left some other record. No task when the request was settled on the call.
// Driven through the registry and `closeUnfinishedActions`, the service every end path runs.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { appointments } from "../../../src/db/schema.js";
import { closeUnfinishedActions } from "../../../src/services/action_settle.js";
import { CallHarness } from "../tools/harness.js";
import { SCHEDULING_CONFIG } from "./support.js";

const SLOT = "2030-01-08T15:00:00.000Z";
const NEW_SLOT = "2030-01-09T16:00:00.000Z";
const CALLER = "+14165550101";
const CANCEL = "Caller asked to cancel an appointment";
const MOVE = "Caller asked to move an appointment";
const ASKED = "Caller asked about their appointments";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

/** One call books a visit; a later call on the same line is `later`. */
async function bookedThenLater() {
	h = await CallHarness.open({ config: SCHEDULING_CONFIG, from: CALLER });
	await h.saveContact();
	const booked = await h.proposeAndConfirm("book_appointment", {
		starts_at: SLOT,
		purpose: "deck estimate",
	});
	if (booked.status !== "ok") throw new Error(JSON.stringify(booked));
	const [row] = await h.deps.db.select().from(appointments);
	const later = await h.otherCall("call-2", CALLER);
	return { later, number: row?.visitNumber ?? "", id: row?.id ?? "" };
}

/** The tasks about a visit this call left, after the end's settle ran (twice: idempotent). */
async function tasksAtEnd(call: CallHarness): Promise<string[]> {
	await closeUnfinishedActions(call.deps, call.callId);
	await closeUnfinishedActions(call.deps, call.callId);
	const rows = await call.tasks();
	for (const row of rows) {
		const text = `${row.title} ${row.body}`;
		expect(text).not.toMatch(/Ana|Lima|deck|2030|January|\d{4}/);
	}
	return rows
		.filter((t) => t.kind === "appointment_change_notice")
		.map((t) => t.title);
}

describe("the caller has no visit number and hangs up", () => {
	test.each([
		["cancel_appointment", {}, CANCEL],
		["reschedule_appointment", { new_starts_at: NEW_SLOT }, MOVE],
		["get_my_appointments", {}, ASKED],
	] as const)(
		"%s: one task for the team, nothing changed",
		async (tool, args, title) => {
			const { later, id } = await bookedThenLater();
			expect(await later.tool(tool, args)).toMatchObject({
				code: "needs_visit_number",
			});
			expect(await tasksAtEnd(later)).toEqual([title]);
			const [task] = (await later.tasks()).filter((t) => t.title === title);
			expect(task?.body).toContain("visit number");
			const [row] = await later.deps.db
				.select()
				.from(appointments)
				.where(eq(appointments.id, id));
			expect(row?.status).toBe("booked");
			expect(row?.startsAt.toISOString()).toBe(SLOT);
		},
	);

	test("also when the call left another record (a callback), and only one task", async () => {
		const { later } = await bookedThenLater();
		await later.proposeAndConfirm("request_callback", { reason: "a question" });
		await later.tool("cancel_appointment", {});
		await later.tool("cancel_appointment", {});
		expect(await tasksAtEnd(later)).toEqual([CANCEL]);
	});

	test("looking a visit up with its number does not settle a cancellation asked for without it", async () => {
		const { later, number } = await bookedThenLater();
		await later.tool("cancel_appointment", {});
		expect(
			(await later.tool("get_my_appointments", { visit_number: number }))
				.status,
		).toBe("ok");
		expect(await tasksAtEnd(later)).toEqual([CANCEL]);
	});

	test("a slot problem on a later move does not settle it either", async () => {
		const { later, number } = await bookedThenLater();
		await later.tool("cancel_appointment", {});
		expect(
			(
				await later.tool("reschedule_appointment", {
					visit_number: number,
					new_starts_at: "2030-01-12T15:00:00.000Z", // Saturday
				})
			).status,
		).toBe("unavailable");
		expect(await tasksAtEnd(later)).toEqual([CANCEL]);
	});
});

describe("the caller's number does not match and they hang up", () => {
	test.each([1, 2])("%i wrong number(s): one task", async (wrong) => {
		const { later } = await bookedThenLater();
		for (const n of ["11111111", "22222222"].slice(0, wrong))
			expect(
				await later.tool("cancel_appointment", { visit_number: n }),
			).toMatchObject({ code: "visit_not_matched" });
		expect(await tasksAtEnd(later)).toEqual([CANCEL]);
	});

	test("the third wrong one passes it to the team itself: still one task", async () => {
		const { later } = await bookedThenLater();
		for (const n of ["11111111", "22222222", "33333333"])
			await later.tool("cancel_appointment", { visit_number: n });
		expect(await tasksAtEnd(later)).toEqual([CANCEL]);
	});

	test("the visit went away between the read-back and the yes: the caller was told nothing changed, and the team is told", async () => {
		const { later, number, id } = await bookedThenLater();
		const proposed = await later.tool("cancel_appointment", {
			visit_number: number,
		});
		await later.deps.db
			.update(appointments)
			.set({ status: "cancelled" })
			.where(eq(appointments.id, id));
		await later.callerSays("yes");
		expect(await later.confirm(proposed.data?.confirmation_id)).toMatchObject({
			code: "visit_not_matched",
		});
		expect(await tasksAtEnd(later)).toEqual([CANCEL]);
	});
});

describe("settled on the call: no task of this kind is added", () => {
	test("the number is given afterwards and the visit is cancelled: only the change's own notice", async () => {
		const { later, number } = await bookedThenLater();
		await later.tool("cancel_appointment", {});
		expect(
			(
				await later.proposeAndConfirm("cancel_appointment", {
					visit_number: number,
				})
			).status,
		).toBe("ok");
		expect(await tasksAtEnd(later)).toEqual([
			"Appointment cancelled by caller",
		]);
	});

	test("asked to cancel, then moved it instead: only the move's notice", async () => {
		const { later, number } = await bookedThenLater();
		await later.tool("cancel_appointment", {});
		expect(
			(
				await later.proposeAndConfirm("reschedule_appointment", {
					visit_number: number,
					new_starts_at: NEW_SLOT,
				})
			).status,
		).toBe("ok");
		expect(await tasksAtEnd(later)).toEqual([
			"Appointment rescheduled by caller",
		]);
	});

	test("passed to the team with none: the one task the tool filed", async () => {
		const { later } = await bookedThenLater();
		await later.tool("cancel_appointment", {});
		await later.tool("cancel_appointment", { visit_number: "none" });
		expect(await tasksAtEnd(later)).toEqual([CANCEL]);
	});

	test("proven but left unconfirmed: the follow-up task names it, no second task", async () => {
		const { later, number } = await bookedThenLater();
		await later.tool("cancel_appointment", {});
		await later.tool("cancel_appointment", { visit_number: number });
		expect(await tasksAtEnd(later)).toEqual([]);
		expect((await later.tasks()).map((t) => [t.kind, t.title])).toEqual([
			["follow_up", "Caller did not finish confirming a request"],
		]);
	});

	test("a look-up that succeeds after a refused one: no task", async () => {
		const { later, number } = await bookedThenLater();
		await later.tool("get_my_appointments", {});
		await later.tool("get_my_appointments", { visit_number: number });
		expect(await tasksAtEnd(later)).toEqual([]);
	});
});
