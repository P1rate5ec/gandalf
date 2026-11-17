// Wave 2 task 13, coordinator's ruling K: caller details are never stored in the middle of a call.
// Details closed by the system mid-call (lapse, never heard) raise the review task at once and
// store no value; the model proposes them again; the caller's latest word then decides, once, at
// the call's end. Declined → no value is stored anywhere at any time and the rejected-details task
// exists. Confirmed → only the confirmed, verified values; nothing unverified is ever written.
// Time is a ManualClock moved by the test. Personal values are the harness's synthetic ones.
import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { ReplyVerdict } from "../../../src/adapters/reply_judge/port.js";
import { auditEvents, pendingActions } from "../../../src/db/schema.js";
import { expectPresent } from "../../support/narrow.js";
import { taskContradictions } from "../../support/w2_15r_task_truth.js";
import {
	awaitedCall,
	contactRows,
	reply,
} from "./confirmation_flow_support.js";
import { CA, proposingCall, saveDetails } from "./one_pending_support.js";
import {
	auditCount,
	REJECTED_TITLE,
	REVIEW_TITLE,
	tasksOf,
	UNCONFIRMED_BODY,
} from "./reask_support.js";
import { auditActions, type Harness, played } from "./support.js";

const TTL = { ...CA, limits: { pending_action_ttl_seconds: 180 } };
const LAPSE_MS = 200_000;
/** The details' values as they could appear in a row or a text. */
const VALUES = ["Ana", "Lima", "0101"];

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

async function detailsActions(harness: Harness) {
	return harness.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.toolName, "save_caller_details"))
		.orderBy(asc(pendingActions.createdAt), asc(pendingActions.id));
}

/** No contact row, no store audit, no task or audit text holding a value. */
async function expectNothingStored(harness: Harness) {
	expect(await contactRows(harness)).toEqual([]);
	expect(await auditCount(harness, "contact_details_saved_unverified")).toBe(0);
	const tasks = JSON.stringify(
		(await tasksOf(harness)).map((t) => [t.title, t.body]),
	);
	const audits = JSON.stringify(
		(
			await harness.db.select().from(auditEvents).orderBy(asc(auditEvents.id))
		).map((a) => a.data),
	);
	for (const v of VALUES) {
		expect(tasks).not.toContain(v);
		expect(audits).not.toContain(v);
	}
}

/** The first details action was closed by the system and the task raised, with nothing stored. */
async function expectClosedMidCall(harness: Harness, firstId: string) {
	const [first] = (await detailsActions(harness)).filter(
		(a) => a.id === firstId,
	);
	expect(first?.status).toBe("expired");
	expect(
		(await tasksOf(harness)).map((t) => [t.kind, t.title, t.body]),
	).toEqual([["review_unverified", REVIEW_TITLE, UNCONFIRMED_BODY]]);
	await expectNothingStored(harness);
}

/** The model proposed the details again and the caller heard the new read-back to the end. */
async function expectProposedAgainAndHeard(harness: Harness, firstId: string) {
	const all = await detailsActions(harness);
	expect(all).toHaveLength(2);
	const second = all.find((a) => a.id !== firstId);
	expect(second?.status).toBe("proposed");
	expect(expectPresent(second).readBackSpokenAt).not.toBeNull();
	return second?.id ?? "";
}

/** Lapse: the first read-back was heard and awaited; it lapses; the model proposes again. */
async function lapsedThenProposedAgain(judge: ReplyVerdict) {
	const call = await awaitedCall(
		[saveDetails("s2"), { events: say("Okay, noted.") }],
		{ config: TTL, judge: [judge] },
	);
	h = call.h;
	h.services.clock.advance(LAPSE_MS);
	const events = await reply(h, "Sorry, what was that?");
	expect(await auditActions(h)).toContain("action_lapsed"); // the lapse path ran
	await expectClosedMidCall(h, call.actionId);
	await played(h, events);
	await expectProposedAgainAndHeard(h, call.actionId);
	return call.actionId;
}

/** Never heard: two unheard code repetitions; the next input closes it; the model proposes again. */
async function neverHeardThenProposedAgain(judge: ReplyVerdict) {
	const call = await proposingCall(
		[
			saveDetails(),
			{ events: say("One moment.") },
			{ events: say("One moment.") },
			saveDetails("s2"),
			{ events: say("Okay, noted.") },
		],
		{ judge: [judge] },
	);
	h = call.h;
	await reply(h, "Yes.");
	await reply(h, "Yes.");
	const events = await reply(h, "Yes.");
	expect(await auditActions(h)).toContain("read_back_never_heard"); // the path ran
	await expectClosedMidCall(h, call.actionId);
	await played(h, events);
	await expectProposedAgainAndHeard(h, call.actionId);
	return call.actionId;
}

describe("ruling K: details closed mid-call, proposed again, then DECLINED", () => {
	test.each([
		{ how: "lapsed", setup: lapsedThenProposedAgain },
		{ how: "never heard", setup: neverHeardThenProposedAgain },
	])(
		"$how: no value is stored at any time, and the rejected-details task exists",
		async ({ setup }) => {
			await setup("declined");
			const harness = h as Harness;
			await reply(harness, "No, that's not right.");
			const statuses = (await detailsActions(harness)).map((a) => a.status);
			expect(statuses).toEqual(["expired", "declined"]); // the caller's latest word
			await expectNothingStored(harness);
			await harness.session.end("caller_hangup");
			await expectNothingStored(harness);
			const titles = (await tasksOf(harness))
				.filter((t) => t.kind === "review_unverified")
				.map((t) => t.title);
			expect(titles).toContain(REJECTED_TITLE);
			expect(await auditActions(harness)).not.toContain("action_committed");
		},
	);
});

describe("ruling K: details closed mid-call, proposed again, then CONFIRMED", () => {
	test.each([
		{ how: "lapsed", setup: lapsedThenProposedAgain },
		{ how: "never heard", setup: neverHeardThenProposedAgain },
	])(
		"$how: only the confirmed, verified values are stored; nothing unverified is ever written",
		async ({ setup }) => {
			await setup("agreed");
			const harness = h as Harness;
			await reply(harness, "Yes.");
			expect((await detailsActions(harness)).map((a) => a.status)).toEqual([
				"expired",
				"confirmed",
			]);
			await harness.session.end("caller_hangup");
			const contacts = await contactRows(harness);
			expect(contacts).toHaveLength(1);
			expect(contacts[0]?.fullName).toBe("Ana Lima");
			expect(expectPresent(contacts[0]).nameVerifiedAt).not.toBeNull();
			expect(expectPresent(contacts[0]).phoneVerifiedAt).not.toBeNull();
			expect(
				await auditCount(harness, "contact_details_saved_unverified"),
			).toBe(0);
			// W2-4 / D-027 EC-7b (supersedes round-3 note 5): the mid-call task no longer says the
			// details are unconfirmed or that nothing was stored; every owner task agrees with the
			// stored record (the confirmed, verified contact).
			const review = (await tasksOf(harness)).filter(
				(t) => t.kind === "review_unverified",
			);
			expect(review.length).toBeLessThanOrEqual(1);
			expect(review.map((t) => [t.title, t.body])).not.toContainEqual([
				REVIEW_TITLE,
				UNCONFIRMED_BODY,
			]);
			expect(
				await taskContradictions({
					db: harness.db,
					call_id: harness.session.callId,
				}),
			).toEqual([]);
		},
	);
});
