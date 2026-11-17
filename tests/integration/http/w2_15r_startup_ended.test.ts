// Task 15 rebuild (D-027), EC-4 (W2-1) at start-up: the start-up pass also closes a pending action
// that belongs to an ENDED call. Such a row is what the race around the end leaves (a proposal
// whose transaction committed after the end path's settle and before the call row was ended), or
// what a brain that died between the two writes leaves. Each closure leaves exactly one owner task
// that names what was proposed: the tool (for a booking, the follow-up task naming
// book_appointment; for caller details, the unverified store and the review task), linked to the
// call and to its contact, where the values themselves are (existing proofs keep caller values out
// of task bodies). The task agrees with the stored rows (EC-7 checker). Today the pass looks only
// at calls whose `ended_at` is null, so the row stays `proposed` for good.
//
// The rows are written through the services before the brain is built; building the brain (its
// onReady hook) is the start-up pass. No request reaches the brain.
//
// EC-4e (coordinator's ruling C): the idle sweep closes such a row the same way as the start-up
// pass. Both reach the same function today; the test pins the behaviour so they cannot drift: the
// same scenario on two databases, one closed at start-up and one by the idle sweep (the brain built
// first, the clock moved past the idle limit), leaves the same action status, the same tasks and
// the same audit actions. It fails today for EC-4b's reason (neither pass looks at ended calls).
import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	calls,
	contacts,
	pendingActions,
	tasks,
} from "../../../src/db/schema.js";
import { DEFAULT_IDLE_SESSION_MS } from "../../../src/http/brain/live_calls.js";
import { closeUnfinishedActions } from "../../../src/services/action_settle.js";
import { endCall, startCall } from "../../../src/services/calls.js";
import { saveConfirmedCallerDetails } from "../../../src/services/contacts.js";
import { propose } from "../../../src/services/pending_actions.js";
import { taskContradictions } from "../../support/w2_15r_task_truth.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";
import { type BrainFixture, createBrainFixture } from "./brain_support.js";

const SLOT = "2030-01-07T16:00:00.000Z";
const FOLLOW_UP_TITLE = "Caller did not finish confirming a request";
const REVIEW_TITLE = "Review unconfirmed caller details";

let deps: TestDeps | undefined;
let fx: BrainFixture | undefined;
let other: { deps?: TestDeps; fx?: BrainFixture } = {};
afterEach(async () => {
	await fx?.close();
	await deps?.close();
	await other.fx?.close();
	await other.deps?.close();
	fx = undefined;
	deps = undefined;
	other = {};
});

async function endedCallWith(
	d: TestDeps,
	tool_name: string,
	payload: Record<string, unknown>,
	options: { contact?: boolean; settleFirst?: boolean } = {},
) {
	const { call } = await startCall(d, {
		provider: "testvoice",
		provider_call_id: `ended-${tool_name}`,
		from_e164: null,
		to_e164: null,
		is_simulated: false,
	});
	if (options.contact === true)
		await saveConfirmedCallerDetails(d, call.id, {
			full_name: "Ana Testfake",
			phone_e164: "+14165550123",
		});
	const { action_id } = await propose(d, {
		call_id: call.id,
		tool_name,
		payload,
		read_back: `I have the ${tool_name} request.`,
	});
	if (options.settleFirst === true) await closeUnfinishedActions(d, call.id);
	await endCall(d, call.id, "caller_hangup");
	return { callId: call.id, actionId: action_id };
}

async function actionStatus(d: TestDeps, id: string) {
	const [row] = await d.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.id, id));
	return row?.status;
}

function tasksOf(d: TestDeps, callId: string) {
	return d.db
		.select()
		.from(tasks)
		.where(eq(tasks.callId, callId))
		.orderBy(asc(tasks.createdAt), asc(tasks.id));
}

async function contactIdOf(d: TestDeps, callId: string) {
	const [row] = await d.db.select().from(calls).where(eq(calls.id, callId));
	return row?.contactId ?? null;
}

async function startUp(d: TestDeps): Promise<void> {
	fx = await createBrainFixture({ services: d });
}

describe("EC-4 (W2-1): the start-up pass closes a pending action on an ended call", () => {
	test("EC-4b: a booking left proposed on an ended call (the race around the end): expired, one follow-up task naming it, linked to the call's contact", async () => {
		deps = await createTestDeps(SCHEDULING_CONFIG);
		const { callId, actionId } = await endedCallWith(
			deps,
			"book_appointment",
			{ starts_at: SLOT, purpose: "porch estimate" },
			{ contact: true },
		);
		expect(await actionStatus(deps, actionId)).toBe("proposed"); // setup guard
		await startUp(deps);
		expect(await actionStatus(deps, actionId)).toBe("expired");
		const followUps = (await tasksOf(deps, callId)).filter(
			(t) => t.kind === "follow_up",
		);
		expect(followUps.map((t) => t.title)).toEqual([FOLLOW_UP_TITLE]);
		expect(followUps[0]?.body).toContain("book_appointment");
		const contactId = await contactIdOf(deps, callId);
		expect(contactId).not.toBeNull();
		expect(followUps[0]?.contactId).toBe(contactId);
		expect(
			await taskContradictions({
				db: deps.db,
				call_id: callId,
				timezone: "America/Toronto",
			}),
		).toEqual([]);
	});

	test("EC-4c: caller details left proposed on an ended call: expired, stored unverified once, one review task", async () => {
		deps = await createTestDeps(SCHEDULING_CONFIG);
		const { callId, actionId } = await endedCallWith(
			deps,
			"save_caller_details",
			{
				full_name: "Ana Testfake",
				phone_e164: "+14165550123",
			},
		);
		await startUp(deps);
		expect(await actionStatus(deps, actionId)).toBe("expired");
		const stored = await deps.db.select().from(contacts);
		expect(stored.map((c) => [c.fullName, c.nameVerifiedAt])).toEqual([
			["Ana Testfake", null],
		]);
		const reviews = (await tasksOf(deps, callId)).filter(
			(t) => t.kind === "review_unverified",
		);
		expect(reviews.map((t) => t.title)).toEqual([REVIEW_TITLE]);
		expect(await taskContradictions({ db: deps.db, call_id: callId })).toEqual(
			[],
		);
	});

	test("EC-4d (regression pin): an ended call whose end path already settled gets nothing more from start-up", async () => {
		deps = await createTestDeps(SCHEDULING_CONFIG);
		const { callId } = await endedCallWith(
			deps,
			"book_appointment",
			{ starts_at: SLOT, purpose: "porch estimate" },
			{ settleFirst: true },
		);
		const d = deps;
		const before = {
			tasks: (await tasksOf(d, callId)).map((t) => [t.kind, t.title, t.body]),
			audits: (
				await d.db
					.select()
					.from(auditEvents)
					.where(eq(auditEvents.callId, callId))
			).length,
		};
		expect(before.tasks).toHaveLength(1); // setup guard: the end path raised its task
		await startUp(d);
		expect(
			(await tasksOf(d, callId)).map((t) => [t.kind, t.title, t.body]),
		).toEqual(before.tasks);
		expect(
			(
				await d.db
					.select()
					.from(auditEvents)
					.where(eq(auditEvents.callId, callId))
			).length,
		).toBe(before.audits);
	});

	test("EC-4e: the idle sweep closes a pending action on an ended call exactly as the start-up pass does", async () => {
		const scenario = (d: TestDeps) =>
			endedCallWith(
				d,
				"book_appointment",
				{ starts_at: SLOT, purpose: "porch estimate" },
				{ contact: true },
			);
		const outcome = async (d: TestDeps, callId: string, actionId: string) => ({
			status: await actionStatus(d, actionId),
			tasks: (await tasksOf(d, callId)).map((t) => [t.kind, t.title, t.body]),
			audits: (
				await d.db
					.select()
					.from(auditEvents)
					.where(eq(auditEvents.callId, callId))
					.orderBy(asc(auditEvents.id))
			).map((a) => a.action),
		});
		// At start-up.
		deps = await createTestDeps(SCHEDULING_CONFIG);
		const atStart = await scenario(deps);
		await startUp(deps);
		const byStartUp = await outcome(deps, atStart.callId, atStart.actionId);
		// By the idle sweep: the brain is up before the call ends, so start-up saw nothing.
		other.deps = await createTestDeps(SCHEDULING_CONFIG);
		other.fx = await createBrainFixture({ services: other.deps });
		const bySweepCall = await scenario(other.deps);
		expect(await actionStatus(other.deps, bySweepCall.actionId)).toBe(
			"proposed",
		); // setup guard
		other.deps.clock.advance(DEFAULT_IDLE_SESSION_MS + 1);
		await other.fx.app.brain.sweepIdle();
		const bySweep = await outcome(
			other.deps,
			bySweepCall.callId,
			bySweepCall.actionId,
		);
		expect(bySweep.status).toBe("expired");
		expect(bySweep).toEqual(byStartUp);
	});
});
