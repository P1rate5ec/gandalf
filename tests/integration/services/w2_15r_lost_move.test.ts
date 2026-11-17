// Task 15 rebuild (D-027), EC-5d (coordinator's ruling C): the lost-slot rule of EC-5 (W2-2) for
// `reschedule_appointment`. An agreed move whose new slot was taken between the read-back and the
// caller's "yes" is unfinished business when the call ends, unless a later action of that tool on
// the call was confirmed. At the end of the call the owner gets exactly one task naming the move:
// what (the appointment move), when (the new slot, an ISO instant or its spoken label: the
// business's own slot may appear in a task, ruling B) and for whom (the task is linked to the
// call's contact). Caller names stay out of the task text, as the existing proofs require.
//
// Driven through the tool registry (the session's path for a model tool call and the caller's
// agreement) and `closeUnfinishedActions`, the service the end of every call runs (the session's
// end path, the start-up pass and the idle sweep). Today a `failed` action is not settleable and
// no task is written.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { appointments, calls, contacts } from "../../../src/db/schema.js";
import { closeUnfinishedActions } from "../../../src/services/action_settle.js";
import { namesTime } from "../../support/w2_15r_task_truth.js";
import { CallHarness } from "../tools/harness.js";
import { SCHEDULING_CONFIG } from "./support.js";

const TIMEZONE = "America/Toronto";
/** Business-hours slots under SCHEDULING_CONFIG (Tuesday 2030-01-08, Toronto 10:00, 11:00, 12:00). */
const BOOKED = "2030-01-08T15:00:00.000Z";
const MOVE_TO = "2030-01-08T16:00:00.000Z";
const MOVE_TO_2 = "2030-01-08T17:00:00.000Z";
const RESCHEDULE = "reschedule_appointment";

let opened: CallHarness[] = [];
afterEach(async () => {
	for (const harness of opened) await harness.deps.close();
	opened = [];
});

/** A caller with confirmed details and one booked appointment; returns its id. */
async function callerWithBooking() {
	const h = await CallHarness.open({ config: SCHEDULING_CONFIG });
	opened.push(h);
	await h.saveContact();
	const booked = await h.proposeAndConfirm("book_appointment", {
		starts_at: BOOKED,
		purpose: "deck estimate",
	});
	if (booked.status !== "ok") throw new Error(JSON.stringify(booked));
	return { h, appointmentId: booked.data?.appointment_id as string };
}

/** The move is proposed and its read-back heard; returns the action id. */
async function proposeMove(
	h: CallHarness,
	appointment_id: string,
	new_starts_at: string,
): Promise<string> {
	const proposed = await h.tool(RESCHEDULE, { appointment_id, new_starts_at });
	if (proposed.status !== "needs_confirmation")
		throw new Error(`not proposed: ${JSON.stringify(proposed)}`);
	return proposed.data?.confirmation_id as string;
}

/** Another caller takes `starts_at` on the estimator (no call of this harness). */
async function takeSlot(h: CallHarness, starts_at: string): Promise<void> {
	const contactId = "00000000-0000-4000-8000-0000000f0101";
	await h.deps.db
		.insert(contacts)
		.values({ id: contactId, fullName: "Other Caller" });
	const start = new Date(starts_at);
	await h.deps.db.insert(appointments).values({
		id: "00000000-0000-4000-8000-0000000f0102",
		contactId,
		resourceId: "estimator",
		startsAt: start,
		endsAt: new Date(start.getTime() + 60 * 60_000),
		status: "booked",
		purpose: "other visit",
	});
}

/** The caller agrees and the commit loses the slot: the action is failed with slot_taken. */
async function agreeAndLose(h: CallHarness, action_id: string) {
	await h.callerSays("yes, that's right");
	const result = await h.confirm(action_id);
	expect(result).toMatchObject({ status: "unavailable", code: "slot_taken" });
	expect((await h.actionRow(action_id)).status).toBe("failed");
}

async function tasksNaming(h: CallHarness, iso: string) {
	return (await h.tasks()).filter((t) =>
		namesTime(`${t.title} ${t.body ?? ""}`, iso, TIMEZONE),
	);
}

async function callContact(h: CallHarness) {
	const [row] = await h.deps.db
		.select()
		.from(calls)
		.where(eq(calls.id, h.callId));
	return row?.contactId ?? null;
}

describe("EC-5d: an agreed move whose new slot was lost at commit", () => {
	test("EC-5d: no later move confirmed: at the end of the call exactly one task names the move (what, when, for whom)", async () => {
		const { h, appointmentId } = await callerWithBooking();
		const move = await proposeMove(h, appointmentId, MOVE_TO);
		await takeSlot(h, MOVE_TO);
		await agreeAndLose(h, move);
		await closeUnfinishedActions(h.deps, h.callId);
		const naming = await tasksNaming(h, MOVE_TO);
		expect(
			naming.map((t) => [t.kind, t.title, t.body]),
			"exactly one owner task names the lost new slot",
		).toHaveLength(1);
		const task = naming[0];
		expect(`${task?.title} ${task?.body}`).toMatch(
			/reschedule_appointment|\bmove|\breschedul|\bappointment\b/i,
		);
		const contactId = await callContact(h);
		expect(contactId).not.toBeNull();
		expect(task?.contactId).toBe(contactId);
		expect(`${task?.title} ${task?.body}`).not.toContain("Ana Lima");
	});

	test("EC-5d (regression pin): a later move to another slot is confirmed: no task names the lost slot and no follow-up names the move", async () => {
		const { h, appointmentId } = await callerWithBooking();
		const move = await proposeMove(h, appointmentId, MOVE_TO);
		await takeSlot(h, MOVE_TO);
		await agreeAndLose(h, move);
		const second = await proposeMove(h, appointmentId, MOVE_TO_2);
		await h.callerSays("yes, that's right");
		expect((await h.confirm(second)).status).toBe("ok");
		await closeUnfinishedActions(h.deps, h.callId);
		expect(await tasksNaming(h, MOVE_TO)).toEqual([]);
		// The confirmed move's own notice ("Appointment rescheduled by caller") is true and stays;
		// no other task (no follow-up) names the move.
		expect(
			(await h.tasks()).filter(
				(t) =>
					t.kind !== "appointment_change_notice" &&
					/reschedule_appointment|\bmove|\breschedul/i.test(
						`${t.title} ${t.body}`,
					),
			),
		).toEqual([]);
	});
});
