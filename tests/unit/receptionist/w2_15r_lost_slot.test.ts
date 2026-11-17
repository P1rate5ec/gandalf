// Task 15 rebuild (D-027 narrowing D-038), EC-5 / W2-2: an agreed booking that failed for a reason
// the caller could still have fixed (its slot was taken between the read-back and the "yes") is
// unfinished business when the call ends, unless a later booking of the same call was confirmed.
// At call end the owner gets exactly one task naming that booking: what (a booking), when (the
// slot, as an ISO instant or its spoken label) and for whom (the task is linked to the call's
// confirmed contact; existing proofs keep caller names and booking purposes out of task bodies,
// see `close_unfinished_requests.test.ts` and `nothing_left_hanging.test.ts`). Today the failed
// action is skipped at the end ("failed" is not settleable) and no task is written.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { namesTime } from "../../support/w2_15r_task_truth.js";
import { reply } from "./confirmation_flow_support.js";
import type { Harness } from "./support.js";
import { played } from "./support.js";
import {
	actionOf,
	actionsOf,
	book,
	bookedAppointments,
	bookingHeard,
	callRowOf,
	contradictionsOf,
	SLOT,
	SLOT2,
	TIMEZONE,
	takeSlot,
	tasksOfCall,
} from "./w2_15r_support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** The owner tasks whose text names `iso` (the booking's slot). */
async function tasksNaming(harness: Harness, iso: string) {
	return (await tasksOfCall(harness)).filter((t) =>
		namesTime(`${t.title} ${t.body ?? ""}`, iso, TIMEZONE),
	);
}

/** The booking was agreed and its commit lost the slot: the action is failed, nothing booked. */
async function expectLostAtCommit(harness: Harness, bookingId: string) {
	const row = (await actionsOf(harness, "book_appointment")).find(
		(a) => a.id === bookingId,
	);
	expect(row?.status).toBe("failed");
	expect(row?.result).toMatchObject({
		status: "unavailable",
		code: "slot_taken",
	});
	expect(await bookedAppointments(harness)).toEqual([]);
}

describe("EC-5 (W2-2): an agreed booking whose slot was lost at commit", () => {
	test("EC-5a: the caller hangs up without choosing another time: at call end exactly one task names the booking (what, when, for whom)", async () => {
		const call = await bookingHeard([
			{ events: say("Would one of those times work for you?") },
		]);
		h = call.h;
		await takeSlot(h, SLOT);
		await played(h, await reply(h, "Yes."));
		await expectLostAtCommit(h, call.bookingId);
		await h.session.end("caller_hangup");
		const naming = await tasksNaming(h, SLOT);
		expect(
			naming.map((t) => [t.kind, t.title, t.body]),
			"exactly one owner task names the lost slot",
		).toHaveLength(1);
		const task = naming[0];
		// What: the task is about the booking.
		expect(`${task?.title} ${task?.body}`).toMatch(
			/book_appointment|\bbooking\b|\bappointment\b/i,
		);
		// For whom: the task is linked to the call's confirmed contact.
		const contactId = (await callRowOf(h)).contactId;
		expect(contactId).not.toBeNull();
		expect(task?.contactId).toBe(contactId);
		expect(await contradictionsOf(h)).toEqual([]);
	});

	test("EC-5b: a later booking of a different slot is declined: the lost slot still gets its one task (the latest action alone does not decide)", async () => {
		const call = await bookingHeard([
			book("b2", SLOT2),
			{ events: say("What would you like to change?") },
		]);
		h = call.h;
		await takeSlot(h, SLOT);
		await played(h, await reply(h, "Yes."));
		await expectLostAtCommit(h, call.bookingId);
		const second = await actionOf(h, "book_appointment");
		expect(second.id).not.toBe(call.bookingId); // setup guard: proposed again
		expect(second.readBackSpokenAt).not.toBeNull(); // and heard
		await reply(h, "No, that's not right.");
		expect((await actionOf(h, "book_appointment")).status).toBe("declined");
		await h.session.end("caller_hangup");
		expect(await tasksNaming(h, SLOT)).toHaveLength(1);
		expect(await contradictionsOf(h)).toEqual([]);
	});

	test("EC-5c (regression pin): the caller picks another slot and that booking commits: no task names the lost slot and no follow-up names the booking", async () => {
		const call = await bookingHeard([
			book("b2", SLOT2),
			{ events: say("Great.") },
		]);
		h = call.h;
		await takeSlot(h, SLOT);
		await played(h, await reply(h, "Yes."));
		await expectLostAtCommit(h, call.bookingId);
		await reply(h, "Yes.");
		expect((await actionOf(h, "book_appointment")).status).toBe("confirmed");
		expect(
			(await bookedAppointments(h)).map((a) => a.startsAt.toISOString()),
		).toEqual([SLOT2]);
		await h.session.end("caller_hangup");
		expect(await tasksNaming(h, SLOT)).toEqual([]);
		const all = await tasksOfCall(h);
		expect(
			all.filter((t) =>
				/book_appointment|\bbooking\b/i.test(`${t.title} ${t.body}`),
			),
		).toEqual([]);
		expect(await contradictionsOf(h)).toEqual([]);
	});
});
