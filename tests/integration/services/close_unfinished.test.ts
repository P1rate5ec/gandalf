// Wave 2 task 13 (review focus 4, amendment "nothing is left hanging"), at the service level.
// closeUnfinishedActions closes every `proposed` action of a call (`expired` by the system,
// audited `action_expired_at_call_end`), then settles the latest action of each group: a
// follow-up task for a request the caller did not finish confirming; details stored unverified
// (exactly once) with the review task, or, when the caller rejected them, nothing stored and the
// rejected-details task. closeOrphanedActions does the same for open calls with no live session.
// Rows are written through the services; the clock is a ManualClock.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { calls } from "../../../src/db/schema.js";
import { endCall } from "../../../src/services/calls.js";
import {
	actionRow,
	auditsOf,
	BOOKING,
	BOOKING_VALUES,
	CA,
	close,
	closeByCaller,
	confirmAs,
	contactCount,
	expectNoValueStored,
	expectTasksFreeOf,
	expireBySystem,
	FOLLOW_UP_TITLE,
	openCall,
	PROPOSED_BODY,
	proposeAs,
	REJECTED_BODY,
	REJECTED_TITLE,
	REVIEW_TITLE,
	statusesOf,
	storesOf,
	tasksOf,
	unverifiedContactsOf,
	ZED,
	ZED_VALUES,
} from "./close_unfinished_support.js";
import { createTestDeps, type TestDeps } from "./support.js";

let deps: TestDeps;
let callId: string;
beforeEach(async () => {
	deps = await createTestDeps(CA);
	callId = await openCall(deps);
});
afterEach(async () => {
	await deps.close();
});

/** "No path commits at call end": no action_committed, and only `proposed` rows changed (to expired). */
async function expectNothingCommitted(
	before: Awaited<ReturnType<typeof statusesOf>>,
): Promise<void> {
	const after = await statusesOf(deps, callId);
	expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
	for (const [i, row] of before.entries())
		expect(after[i]?.status).toBe(
			row.status === "proposed" ? "expired" : row.status,
		);
	expect((await auditsOf(deps, callId)).map((a) => a.action)).not.toContain(
		"action_committed",
	);
}

describe("closeUnfinishedActions: requests other than details (task 13)", () => {
	test("a heard booking left pending at call end is expired and raises one follow-up task", async () => {
		const { closeUnfinishedActions } = close;
		const id = await proposeAs(deps, callId, "book_appointment", BOOKING);
		const before = await statusesOf(deps, callId);
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 1,
			task: true,
		});
		expect((await actionRow(deps, id)).status).toBe("expired");
		expect(await tasksOf(deps, callId)).toEqual([
			expect.objectContaining({ kind: "follow_up", title: FOLLOW_UP_TITLE }),
		]);
		expect((await tasksOf(deps, callId))[0]?.body).toContain(
			"book_appointment",
		);
		await expectTasksFreeOf(deps, callId, BOOKING_VALUES);
		await expectNothingCommitted(before);
		// J.4: audited with the action as the entity; tool name and heard are the only data.
		const audits = await auditsOf(deps, callId, "action_expired_at_call_end");
		expect(
			audits.map((a) => [a.entityType, a.entityId, a.data, a.actorType]),
		).toEqual([
			[
				"pending_action",
				id,
				{ tool_name: "book_appointment", heard: true },
				expect.any(String),
			],
		]);
	});

	test("a declined booking as the last action raises the follow-up task", async () => {
		const { closeUnfinishedActions } = close;
		const id = await proposeAs(deps, callId, "book_appointment", BOOKING);
		await closeByCaller(deps, callId, id, "declined");
		const before = await statusesOf(deps, callId);
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: true,
		});
		expect((await actionRow(deps, id)).status).toBe("declined");
		expect(await tasksOf(deps, callId)).toEqual([
			expect.objectContaining({ kind: "follow_up", title: FOLLOW_UP_TITLE }),
		]);
		expect((await tasksOf(deps, callId))[0]?.body).toContain(
			"book_appointment",
		);
		await expectTasksFreeOf(deps, callId, BOOKING_VALUES);
		await expectNothingCommitted(before);
	});

	test("a later confirmed action means no task", async () => {
		const { closeUnfinishedActions } = close;
		const declined = await proposeAs(deps, callId, "book_appointment", BOOKING);
		await closeByCaller(deps, callId, declined, "declined");
		const booked = await proposeAs(deps, callId, "book_appointment", {
			...BOOKING,
			starts_at: "2030-01-08T16:00:00.000Z",
		});
		await confirmAs(deps, callId, booked, "ok");
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: false,
		});
		expect(await tasksOf(deps, callId)).toEqual([]);
		// Control: the same call without the later confirmation raises the task (proof above).
		expect((await actionRow(deps, booked)).status).toBe("confirmed");
	});
});

describe("closeUnfinishedActions: caller details (R2-W2-B1, R3-W2-C1)", () => {
	test("pending save_caller_details is stored unverified with today's review task, and no follow-up", async () => {
		const { closeUnfinishedActions } = close;
		const id = await proposeAs(deps, callId, "save_caller_details", ZED, {
			heard: false,
		});
		const before = await statusesOf(deps, callId);
		expect(await closeUnfinishedActions(deps, callId)).toMatchObject({
			closed: 1,
			task: true,
		});
		expect(await unverifiedContactsOf(deps, callId)).toHaveLength(1);
		expect((await unverifiedContactsOf(deps, callId))[0]?.fullName).toBe(
			ZED.full_name,
		);
		expect(await tasksOf(deps, callId)).toEqual([
			expect.objectContaining({
				kind: "review_unverified",
				title: REVIEW_TITLE,
				body: PROPOSED_BODY,
			}),
		]);
		await expectTasksFreeOf(deps, callId, ZED_VALUES);
		await expectNothingCommitted(before);
		expect(
			(await auditsOf(deps, callId, "action_expired_at_call_end")).map((a) => [
				a.entityId,
				a.data,
			]),
		).toEqual([[id, { tool_name: "save_caller_details", heard: false }]]);
	});

	test("declined details store no values; the review task says the caller rejected them", async () => {
		const { closeUnfinishedActions } = close;
		// details read back, caller "No." (closeAction declined, by voice), call ends
		const id = await proposeAs(deps, callId, "save_caller_details", ZED);
		await closeByCaller(deps, callId, id, "declined");
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: true,
		});
		expect(await contactCount(deps)).toBe(0);
		expect(await tasksOf(deps, callId)).toEqual([
			expect.objectContaining({
				kind: "review_unverified",
				title: REJECTED_TITLE,
				body: REJECTED_BODY,
			}),
		]);
		await expectNoValueStored(deps, ZED_VALUES);
		expect(await storesOf(deps, callId)).toBe(0);
	});

	test("details corrected by the caller (changed) store no values", async () => {
		const { closeUnfinishedActions } = close;
		const id = await proposeAs(deps, callId, "save_caller_details", ZED);
		await closeByCaller(deps, callId, id, "superseded");
		expect((await actionRow(deps, id)).result).toMatchObject({
			closed_by: "caller",
		});
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: true,
		});
		expect(await tasksOf(deps, callId)).toEqual([
			expect.objectContaining({
				kind: "review_unverified",
				title: REJECTED_TITLE,
				body: REJECTED_BODY,
			}),
		]);
		await expectNoValueStored(deps, ZED_VALUES);
	});

	test("details replaced by another tool's proposal are stored unverified", async () => {
		const { closeUnfinishedActions } = close;
		const details = await proposeAs(deps, callId, "save_caller_details", ZED);
		const cancel = await proposeAs(deps, callId, "cancel_appointment", {
			appointment_id: "00000000-0000-4000-8000-0000000000a1",
		});
		expect((await actionRow(deps, details)).status).toBe("superseded");
		expect((await actionRow(deps, details)).result).toBeNull();
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 1,
			task: true,
		});
		expect((await actionRow(deps, cancel)).status).toBe("expired");
		expect(await unverifiedContactsOf(deps, callId)).toHaveLength(1);
		const all = await tasksOf(deps, callId);
		expect(all.map((t) => [t.kind, t.title]).sort()).toEqual(
			[
				["follow_up", FOLLOW_UP_TITLE],
				["review_unverified", REVIEW_TITLE],
			].sort(),
		);
		expect(all.find((t) => t.kind === "follow_up")?.body).toContain(
			"cancel_appointment",
		);
		await expectTasksFreeOf(deps, callId, ZED_VALUES);
	});

	test("details superseded by another tool's proposal, settled twice: one unverified contact, only the unconfirmed-details task", async () => {
		const { closeUnfinishedActions } = close;
		// details proposed, then a cancel proposal supersedes them (result null)
		const details = await proposeAs(deps, callId, "save_caller_details", ZED);
		await proposeAs(deps, callId, "cancel_appointment", {
			appointment_id: "00000000-0000-4000-8000-0000000000a1",
		});
		await closeUnfinishedActions(deps, callId); // e.g. endWithoutSession or the orphan sweep
		expect((await actionRow(deps, details)).result).toEqual({
			stored_unverified: true,
		});
		expect(await storesOf(deps, callId)).toBe(1);
		const tasksAfterFirst = (await tasksOf(deps, callId)).length;
		await closeUnfinishedActions(deps, callId); // e.g. a later /end or finalize
		expect(await unverifiedContactsOf(deps, callId)).toHaveLength(1);
		expect(await storesOf(deps, callId)).toBe(1);
		const titles = (await tasksOf(deps, callId))
			.filter((t) => t.kind === "review_unverified")
			.map((t) => t.title);
		expect(titles).toEqual([REVIEW_TITLE]);
		expect((await tasksOf(deps, callId)).length).toBe(tasksAfterFirst);
	});

	test("expired details, settled twice, keep closed_by and store once", async () => {
		const { closeUnfinishedActions } = close;
		const details = await proposeAs(deps, callId, "save_caller_details", ZED);
		await closeUnfinishedActions(deps, callId);
		expect(await storesOf(deps, callId)).toBe(1);
		await closeUnfinishedActions(deps, callId);
		expect((await actionRow(deps, details)).result).toEqual({
			closed_by: "system",
			verdict: "expired",
			stored_unverified: true,
		});
		expect(await unverifiedContactsOf(deps, callId)).toHaveLength(1);
		expect(await storesOf(deps, callId)).toBe(1);
		expect(
			(await tasksOf(deps, callId)).filter((t) => t.title === REVIEW_TITLE),
		).toHaveLength(1);
	});

	test("two settles at once store the details once", async () => {
		const { settleUnfinishedAction } = close;
		const details = await proposeAs(deps, callId, "save_caller_details", ZED);
		await expireBySystem(deps, callId, details);
		const row = await actionRow(deps, details);
		await Promise.all([
			settleUnfinishedAction(deps, callId, row),
			settleUnfinishedAction(deps, callId, row),
		]);
		expect(await storesOf(deps, callId)).toBe(1);
		expect(await unverifiedContactsOf(deps, callId)).toHaveLength(1);
		expect((await actionRow(deps, details)).result).toEqual({
			closed_by: "system",
			verdict: "expired",
			stored_unverified: true,
		});
		expect(
			(await tasksOf(deps, callId)).filter((t) => t.title === REVIEW_TITLE),
		).toHaveLength(1);
	});

	test("settleUnfinishedAction leaves a proposed or confirmed row alone", async () => {
		const { settleUnfinishedAction } = close;
		const open = await proposeAs(deps, callId, "book_appointment", BOOKING);
		expect(
			await settleUnfinishedAction(deps, callId, await actionRow(deps, open)),
		).toEqual({ task: false });
		await confirmAs(deps, callId, open, "ok");
		expect(
			await settleUnfinishedAction(deps, callId, await actionRow(deps, open)),
		).toEqual({ task: false });
		expect(await tasksOf(deps, callId)).toEqual([]);
		// It re-reads the row: a stale `proposed` copy of a now-declined row is settled.
		const later = await proposeAs(deps, callId, "book_appointment", BOOKING);
		const stale = await actionRow(deps, later);
		await closeByCaller(deps, callId, later, "declined");
		expect(await settleUnfinishedAction(deps, callId, stale)).toEqual({
			task: true,
		});
		expect((await tasksOf(deps, callId)).map((t) => t.title)).toEqual([
			FOLLOW_UP_TITLE,
		]);
	});
});

describe("closeOrphanedActions (start-up and idle sweep)", () => {
	test("orphans: calls without a live session and without ended_at are closed; live ones are not", async () => {
		const { closeOrphanedActions } = close;
		const liveCallId = callId;
		const liveAction = await proposeAs(
			deps,
			liveCallId,
			"book_appointment",
			BOOKING,
		);
		const orphanCallId = await openCall(deps, "c2");
		const orphanAction = await proposeAs(
			deps,
			orphanCallId,
			"book_appointment",
			BOOKING,
		);
		// D-027 (EC-4): an ended call with a proposed row left on it is closed too, leaving exactly
		// one owner task naming the tool (this superseded "an ended call is never touched").
		const endedCallId = await openCall(deps, "c3");
		const endedAction = await proposeAs(
			deps,
			endedCallId,
			"book_appointment",
			BOOKING,
		);
		await endCall(deps, endedCallId, "caller_hangup");
		// An open call with nothing proposed is not counted.
		await openCall(deps, "c4");
		expect(await closeOrphanedActions(deps, [liveCallId])).toEqual({
			calls: 2,
			closed: 2,
		});
		expect((await actionRow(deps, liveAction)).status).toBe("proposed");
		expect((await actionRow(deps, orphanAction)).status).toBe("expired");
		expect((await actionRow(deps, endedAction)).status).toBe("expired");
		expect(await tasksOf(deps, liveCallId)).toEqual([]);
		expect(await tasksOf(deps, orphanCallId)).toEqual([
			expect.objectContaining({ kind: "follow_up", title: FOLLOW_UP_TITLE }),
		]);
		const endedTasks = await tasksOf(deps, endedCallId);
		expect(endedTasks).toEqual([
			expect.objectContaining({ kind: "follow_up", title: FOLLOW_UP_TITLE }),
		]);
		expect(endedTasks[0]?.body).toContain("book_appointment");
		// The call row stays open; /end still ends it.
		const [orphan] = await deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, orphanCallId));
		expect(orphan?.endedAt).toBeNull();
		// A second pass finds nothing left to close.
		expect(await closeOrphanedActions(deps, [liveCallId])).toEqual({
			calls: 0,
			closed: 0,
		});
		expect(await tasksOf(deps, orphanCallId)).toHaveLength(1);
		expect(await tasksOf(deps, endedCallId)).toHaveLength(1);
	});
});
