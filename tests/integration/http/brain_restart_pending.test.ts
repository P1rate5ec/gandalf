// Wave 2 task 13 (review focus 4): a brain restart with a read-back pending. App A runs the call
// and the transport reports its read-backs heard; app B, built on the same database, plays the
// restarted process (A's in-memory sessions are what a restart loses). Nothing commits; the
// action is closed with or without `/end`; pending details are stored unverified exactly once;
// the idle sweep closes what a dead session left and never a live call's action.
import { afterEach, describe, expect, test } from "vitest";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { appointments } from "../../../src/db/schema.js";
import { expectPresent } from "../../support/narrow.js";
import {
	AGED_MS,
	actionOf,
	actionsOf,
	auditNames,
	BOOK,
	bookingHeard,
	brainOn,
	callRow,
	callWithDetailsHeard,
	contactRows,
	FOLLOW_UP_TITLE,
	footprint,
	orphanCall,
	PROPOSED_BODY,
	post,
	REVIEW_TITLE,
	SAVE,
	sayHeard,
	tasksOf,
	UNCONFIRMED_BODY,
} from "./brain_restart_support.js";
import type { BrainFixture } from "./brain_support.js";
import { startCall } from "./brain_support.js";

/** The details proposed again on A's call (a second tool call id). */
const SAVE_AGAIN = {
	events: [
		{
			type: "tool_call",
			id: "s2",
			name: "save_caller_details",
			arguments: { full_name: "Ana Testfake", phone: "416 555 0123" },
		} as LlmEvent,
		{ type: "done" } as LlmEvent,
	],
};

let fx: BrainFixture | undefined;
afterEach(async () => {
	await fx?.close();
	fx = undefined;
});

/** App A: details confirmed, then a booking proposed and heard. */
async function bookingPendingOnA() {
	fx = await brainOn([SAVE, BOOK]);
	const callId = await callWithDetailsHeard(fx.app);
	await bookingHeard(fx.app, callId);
	const booking = await actionOf(fx.deps, callId, "book_appointment");
	// Setup guards: the details were committed; the booking is proposed and heard.
	expect((await actionOf(fx.deps, callId, "save_caller_details")).status).toBe(
		"confirmed",
	);
	expect(booking.status).toBe("proposed");
	expect(booking.readBackSpokenAt).not.toBeNull();
	return { fx, callId, bookingId: booking.id };
}

/** The booking was closed without a commit, and the owner has one follow-up task. */
async function expectBookingClosed(f: BrainFixture, callId: string) {
	expect((await actionOf(f.deps, callId, "book_appointment")).status).toBe(
		"expired",
	);
	const followUps = (await tasksOf(f.deps, callId)).filter(
		(t) => t.kind === "follow_up",
	);
	expect(followUps.map((t) => t.title)).toEqual([FOLLOW_UP_TITLE]);
	expect(followUps[0]?.body).toContain("book_appointment");
	expect(followUps[0]?.body).not.toContain("porch");
	expect(followUps[0]?.body).not.toContain("Testfake");
	const audits = await auditNames(f.deps, callId);
	expect(audits).not.toContain("appointment_booked");
	expect(audits.filter((a) => a === "action_committed")).toHaveLength(1); // the details only
	expect(await f.deps.db.select().from(appointments)).toEqual([]);
}

describe("a restart with a read-back pending (task 13)", () => {
	test("restart with /end: the booking is expired, one follow-up task, no appointment", async () => {
		const { fx: f, callId } = await bookingPendingOnA();
		const b = f.build();
		await b.ready();
		const input = await post(b, `/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "Yes.",
		});
		expect(input.statusCode).toBe(404);
		const ended = await post(b, `/v1/calls/${callId}/end`, {
			reason: "caller_hangup",
		});
		expect(ended.statusCode).toBe(200);
		expect(ended.json()).toMatchObject({ session_lost: true });
		await expectBookingClosed(f, callId);
		expect(expectPresent(await callRow(f.deps, callId)).endedAt).not.toBeNull();
		expect(ended.json().appointment_ids).toEqual([]);
	});

	test("restart without /end: after app B's ready() the action is already expired and the task exists, before any request", async () => {
		const { fx: f, callId } = await bookingPendingOnA();
		const b = f.build();
		await b.ready();
		// No request has reached app B.
		await expectBookingClosed(f, callId);
		expect(await auditNames(f.deps, callId)).toContain(
			"action_expired_at_call_end",
		);
		// The call row stays open; /end still ends it.
		expect((await callRow(f.deps, callId))?.endedAt).toBeNull();
	});

	test("restart with details pending: stored unverified once with the review task; a later /end adds nothing", async () => {
		fx = await brainOn([SAVE]);
		const f = fx;
		const callId = await callWithDetailsHeard(f.app);
		const details = await actionOf(f.deps, callId, "save_caller_details");
		expect(details.readBackSpokenAt).not.toBeNull(); // setup guard: heard
		const b = f.build();
		await b.ready();
		expect((await actionOf(f.deps, callId, "save_caller_details")).status).toBe(
			"expired",
		);
		const contacts = await contactRows(f.deps);
		expect(
			contacts.map((c) => [c.fullName, c.nameVerifiedAt, c.phoneVerifiedAt]),
		).toEqual([["Ana Testfake", null, null]]);
		expect(
			(await tasksOf(f.deps, callId)).map((t) => [t.kind, t.title]),
		).toEqual([["review_unverified", REVIEW_TITLE]]);
		const before = await footprint(f.deps, callId);
		expect(before.stores).toBe(1);
		const ended = await post(b, `/v1/calls/${callId}/end`, {
			reason: "caller_hangup",
		});
		expect(ended.statusCode).toBe(200);
		const after = await footprint(f.deps, callId);
		expect(after.contacts).toBe(1);
		expect(after.stores).toBe(1);
		expect(
			(await tasksOf(f.deps, callId)).filter((t) => t.title === REVIEW_TITLE),
		).toHaveLength(1);
	});

	test("lapse, then restart without /end: the task exists and nothing is stored; start-up adds nothing; a later /end stores once (ruling K)", async () => {
		fx = await brainOn([SAVE, { events: say("Sorry, let me check.") }]);
		const f = fx;
		const callId = await callWithDetailsHeard(f.app);
		f.deps.clock.advance(200 * 1000); // past the 180 s TTL
		await sayHeard(f.app, callId, "Yes.");
		expect((await actionOf(f.deps, callId, "save_caller_details")).status).toBe(
			"expired",
		);
		expect(await auditNames(f.deps, callId)).toContain("action_lapsed");
		// Ruling K: the owner has the task at once; no value is stored mid-call.
		const before = await footprint(f.deps, callId);
		expect([before.stores, before.contacts]).toEqual([0, 0]);
		expect(
			(await tasksOf(f.deps, callId)).map((t) => [t.title, t.body]),
		).toEqual([[REVIEW_TITLE, UNCONFIRMED_BODY]]);
		// No proposed row is left, so app B's start-up adds nothing.
		const b = f.build();
		await b.ready();
		expect(await footprint(f.deps, callId)).toEqual(before);
		// The later /end is the end path: the details are stored unverified, once.
		const ended = await post(b, `/v1/calls/${callId}/end`, {
			reason: "caller_hangup",
		});
		expect(ended.json()).toMatchObject({ session_lost: true });
		const after = await footprint(f.deps, callId);
		expect([after.stores, after.contacts]).toEqual([1, 1]);
		expect(
			(await tasksOf(f.deps, callId)).map((t) => [t.title, t.body]),
		).toEqual([[REVIEW_TITLE, PROPOSED_BODY]]);
		await post(b, `/v1/calls/${callId}/end`, { reason: "caller_hangup" });
		expect((await footprint(f.deps, callId)).stores).toBe(1);
	});

	test("a proposal made after start-up is closed by /end on app B (endWithoutSession closes it)", async () => {
		fx = await brainOn([SAVE, BOOK]);
		const f = fx;
		const b = f.build();
		await b.ready(); // nothing pending yet: start-up closes nothing
		const callId = await callWithDetailsHeard(f.app);
		await bookingHeard(f.app, callId);
		expect((await actionOf(f.deps, callId, "book_appointment")).status).toBe(
			"proposed",
		);
		const ended = await post(b, `/v1/calls/${callId}/end`, {
			reason: "caller_hangup",
		});
		expect(ended.json()).toMatchObject({ session_lost: true });
		await expectBookingClosed(f, callId);
	});
});

describe("the idle sweep closes orphans only (task 13)", () => {
	test("with a live call X and an orphan call Y, sweepIdle closes Y's action and leaves X's", async () => {
		fx = await brainOn([SAVE]);
		const f = fx;
		const x = await callWithDetailsHeard(f.app);
		const y = await orphanCall(f.deps, "orphan-y");
		f.deps.clock.advance(AGED_MS); // ruling S: Y has been quiet past idle_session_ms
		// X's transport is still there: a resumed start marks X's session active again.
		expect((await startCall(f.app, "pc-1")).lines[0]).toMatchObject({
			resumed: true,
		});
		await f.app.brain.sweepIdle();
		expect((await actionOf(f.deps, x, "save_caller_details")).status).toBe(
			"proposed",
		);
		expect((await callRow(f.deps, x))?.endedAt).toBeNull();
		expect(await tasksOf(f.deps, x)).toEqual([]);
		expect((await actionOf(f.deps, y.callId, "book_appointment")).status).toBe(
			"expired",
		);
		expect((await tasksOf(f.deps, y.callId)).map((t) => t.title)).toEqual([
			FOLLOW_UP_TITLE,
		]);
		expect(f.app.brain.activeCalls()).toBe(1); // X is still live
	});
});

// Ruling O, narrowed by ruling S (fix round 1): B's START-UP still closes A's pending read-back
// (one brain per database is the stated assumption), but B's periodic sweep no longer closes a
// read-back on a call of A's that is active (younger than idle_session_ms).
describe("H: a second brain process on the same database (stated behaviour)", () => {
	test("app B's start-up closes app A's pending read-back; B's sweep then leaves A's active call alone, so A's next proposal commits", async () => {
		fx = await brainOn([
			SAVE,
			{ events: say("Okay.") },
			SAVE_AGAIN,
			{ events: say("Thanks, saved.") },
		]);
		const f = fx;
		const callId = await callWithDetailsHeard(f.app);
		const b = f.build();
		await b.ready(); // B cannot see A's sessions: A's call looks orphaned
		expect((await actionOf(f.deps, callId, "save_caller_details")).status).toBe(
			"expired",
		);
		// A's session is still live; the caller's "Yes." reaches A but commits nothing.
		await sayHeard(f.app, callId, "Yes.");
		const audits = await auditNames(f.deps, callId);
		expect(audits).not.toContain("action_committed");
		expect(audits).not.toContain("reply_checked");
		// Nothing is lost: the details were stored unverified with the review task.
		expect((await tasksOf(f.deps, callId)).map((t) => t.title)).toEqual([
			REVIEW_TITLE,
		]);
		expect((await contactRows(f.deps)).map((c) => c.phoneVerifiedAt)).toEqual([
			null,
		]);
		// And the call on A carries on.
		expect(f.app.brain.activeCalls()).toBe(1);
		expect((await startCall(f.app, "pc-1")).lines[0]).toMatchObject({
			resumed: true,
		});
		// Ruling S: A proposes again; B's sweep runs while A's call is active and leaves it.
		await sayHeard(f.app, callId, "I'm Ana Testfake, 416 555 0123.");
		const again = (await actionsOf(f.deps, callId)).at(-1);
		expect([again?.status, again?.readBackSpokenAt === null]).toEqual([
			"proposed",
			false,
		]);
		await b.brain.sweepIdle();
		expect((await actionsOf(f.deps, callId)).at(-1)?.status).toBe("proposed");
		// So the caller's "Yes." on A commits the new proposal.
		await sayHeard(f.app, callId, "Yes.");
		expect((await actionsOf(f.deps, callId)).at(-1)?.status).toBe("confirmed");
		expect(await auditNames(f.deps, callId)).toContain("action_committed");
	});
});
