// Wave 2 task 13, fix round 1, ruling Q (review Important 2) at the end paths: closing a call's
// `proposed` actions and settling them is one unit. The settle's last step (raising the owner
// task) is made to fail once by a database trigger (fail_once_support.ts): afterwards nothing is
// half-done (the rows are still `proposed`; no expired row without its task; no stored details
// without the marker), and the next pass completes everything exactly once. (c) The reviewer's
// probe as a regression: no state "closed by the system, unsettled" is reachable this way.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	actionRow,
	auditsOf,
	BOOKING,
	CA,
	close,
	contactCount,
	FOLLOW_UP_TITLE,
	openCall,
	PROPOSED_BODY,
	proposeAs,
	REVIEW_TITLE,
	storesOf,
	tasksOf,
	ZED,
} from "./close_unfinished_support.js";
import { failNextTaskWrite } from "./fail_once_support.js";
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

/** (c) Every action the system closed has its settle: no expired row without a task. */
async function expectNoClosedUnsettled(): Promise<void> {
	const rows = await auditsOf(deps, callId, "action_expired_at_call_end");
	const tasks = await tasksOf(deps, callId);
	// An implication, asserted on every call: no closed row may lack a task.
	expect(
		{ closed: rows.length > 0, settled: tasks.length > 0 },
		"a closed action without its settle task",
	).not.toEqual({ closed: true, settled: false });
}

describe("Q: the end-path close and its settle are one unit", () => {
	test("a request: the settle fails once → still proposed, no task, no close audit; the next pass completes once", async () => {
		const { closeUnfinishedActions } = close;
		const id = await proposeAs(deps, callId, "book_appointment", BOOKING);
		await failNextTaskWrite(deps.db);
		await expect(closeUnfinishedActions(deps, callId)).rejects.toThrow();
		expect((await actionRow(deps, id)).status).toBe("proposed");
		expect(await tasksOf(deps, callId)).toEqual([]);
		expect(await auditsOf(deps, callId, "action_expired_at_call_end")).toEqual(
			[],
		);
		await expectNoClosedUnsettled();
		// The retry (next start-up or sweep) completes everything, once.
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 1,
			task: true,
		});
		expect((await actionRow(deps, id)).status).toBe("expired");
		expect((await tasksOf(deps, callId)).map((t) => t.title)).toEqual([
			FOLLOW_UP_TITLE,
		]);
		await closeUnfinishedActions(deps, callId);
		expect(await tasksOf(deps, callId)).toHaveLength(1);
		expect(
			await auditsOf(deps, callId, "action_expired_at_call_end"),
		).toHaveLength(1);
	});

	test("details: the settle fails once → still proposed, nothing stored, no marker; the next pass stores once", async () => {
		const { closeUnfinishedActions } = close;
		const id = await proposeAs(deps, callId, "save_caller_details", ZED);
		await failNextTaskWrite(deps.db);
		await expect(closeUnfinishedActions(deps, callId)).rejects.toThrow();
		const row = await actionRow(deps, id);
		expect([row.status, row.result]).toEqual(["proposed", null]);
		expect(await contactCount(deps)).toBe(0);
		expect(await storesOf(deps, callId)).toBe(0);
		expect(await tasksOf(deps, callId)).toEqual([]);
		await expectNoClosedUnsettled();
		await closeUnfinishedActions(deps, callId);
		await closeUnfinishedActions(deps, callId);
		expect((await actionRow(deps, id)).status).toBe("expired");
		expect((await actionRow(deps, id)).result).toMatchObject({
			stored_unverified: true,
		});
		expect(await storesOf(deps, callId)).toBe(1);
		expect((await tasksOf(deps, callId)).map((t) => [t.title, t.body])).toEqual(
			[[REVIEW_TITLE, PROPOSED_BODY]],
		);
	});

	test("the orphan pass: a failed settle leaves the orphan proposed, so the next pass still finds and closes it", async () => {
		const { closeOrphanedActions } = close;
		const id = await proposeAs(deps, callId, "book_appointment", BOOKING);
		await failNextTaskWrite(deps.db);
		// Whether the pass throws or logs and goes on, nothing may be half-done.
		await closeOrphanedActions(deps, []).catch(() => undefined);
		expect((await actionRow(deps, id)).status).toBe("proposed");
		expect(await tasksOf(deps, callId)).toEqual([]);
		await expectNoClosedUnsettled();
		expect(await closeOrphanedActions(deps, [])).toEqual({
			calls: 1,
			closed: 1,
		});
		expect((await tasksOf(deps, callId)).map((t) => t.title)).toEqual([
			FOLLOW_UP_TITLE,
		]);
	});
});
