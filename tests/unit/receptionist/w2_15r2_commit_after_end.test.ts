// Task 15 round 2 (security re-review ER-7), EC-14 on the embedded database: nothing is executed
// after the end of a call. A confirmation whose reply was judged, or whose keypad digit arrived,
// before the transport ended the call, but whose commit would run after the end began, does not
// commit. The agreed action becomes unfinished business: it is closed by the end of the call and
// the owner has exactly one task naming it; nothing of it is booked.
//
// Gates, never timers: the end's first database transaction is held (TransactionGate) so the
// commit's transaction is the first to reach the database after the end began; that is the order
// the review reproduced ("a yes whose lock wins can commit after /end arrived").
// - judged: the reply judge is held; the end begins; the judge then answers "agreed";
// - keypad: the caller presses 1; the registry's confirmAndCommit has been entered (held at its
//   entry) when the end begins; then it goes on. The check must therefore be made where the commit
//   runs (under the call's lock), not only before the session calls the registry.
// Today both commit: the booking is booked after the end began.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type {
	ReplyJudge,
	ReplyJudgement,
} from "../../../src/adapters/reply_judge/port.js";
import { until } from "../../support/until.js";
import { reply } from "./confirmation_flow_support.js";
import { collect, type Harness, played, tools } from "./support.js";
import {
	actionOf,
	actionsOf,
	auditsOfCall,
	background,
	book,
	bookedAppointments,
	SCHEDULING_CONFIG,
	SLOT,
	tasksOfCall,
} from "./w2_15r_support.js";
import {
	heldRegistry,
	hold,
	openRound2Session,
	type TransactionGate,
} from "./w2_15r2_support.js";

let h: (Harness & { transactions: TransactionGate }) | undefined;
let releases: (() => void)[] = [];
afterEach(async () => {
	for (const release of releases) release();
	releases = [];
	h?.transactions.release();
	await h?.close();
	h = undefined;
});

const AGREED: ReplyJudgement = { verdict: "agreed", failed: false };

/** A reply judge that answers "agreed"; once armed, its next judgement waits for `release()`. */
function heldJudge() {
	const gate = hold();
	const state = { armed: false, called: false };
	const judge: ReplyJudge = {
		async judge() {
			if (!state.armed) return AGREED;
			state.armed = false;
			state.called = true;
			await gate.wait;
			return AGREED;
		},
	};
	return {
		judge,
		arm: () => {
			state.armed = true;
		},
		called: () => state.called,
		release: gate.release,
	};
}

/** Details confirmed, then the booking proposed and its read-back heard to the end. */
async function bookingHeard(
	options: Parameters<typeof openRound2Session>[0],
): Promise<Harness & { transactions: TransactionGate }> {
	const harness = await openRound2Session({
		config: SCHEDULING_CONFIG,
		steps: [
			tools({
				id: "s1",
				name: "save_caller_details",
				args: { full_name: "Ana Lima", phone: "416 555 0101" },
			}),
			book("b1", SLOT),
			{ events: say("Great.") },
			{ events: say("Okay.") },
		],
		...options,
	});
	h = harness;
	await collect(harness.session.greet());
	const first = await collect(
		harness.session.handleInput({
			kind: "speech",
			text: "I'm Ana Lima, 416 555 0101.",
		}),
	);
	await played(harness, first);
	await played(harness, await reply(harness, "Yes."));
	const booking = await actionOf(harness, "book_appointment");
	if (booking.status !== "proposed" || booking.readBackSpokenAt === null)
		throw new Error("precondition: the booking read-back is not pending");
	return harness;
}

/**
 * The end begins and its first transaction is held. The end's promise is returned inside an
 * object: an async function returning it bare would wait for it (promise adoption).
 */
async function beginEndHeld(
	harness: Harness & { transactions: TransactionGate },
) {
	harness.transactions.arm();
	const ending = harness.session.end("caller_hangup");
	await until(() => harness.transactions.held);
	return { ending };
}

async function expectUnfinishedNotCommitted(harness: Harness): Promise<void> {
	const booking = await actionOf(harness, "book_appointment");
	expect(await bookedAppointments(harness), "nothing booked").toEqual([]);
	expect(booking.status, "the agreed booking was not committed").not.toBe(
		"confirmed",
	);
	const committed = (await auditsOfCall(harness)).filter(
		(a) =>
			(a.action === "action_committed" || a.action === "action_confirmed") &&
			a.entityId === booking.id,
	);
	expect(committed).toEqual([]);
	expect(
		(await actionsOf(harness)).filter((a) => a.status === "proposed"),
		"nothing left pending",
	).toEqual([]);
	const naming = (await tasksOfCall(harness)).filter((t) =>
		/\bbook_appointment\b/.test(`${t.title} ${t.body ?? ""}`),
	);
	expect(naming, "one owner task names the agreed booking").toHaveLength(1);
}

describe("EC-14 (ER-7): a commit that would run after the end does not commit", () => {
	test("EC-14a: the reply was judged 'agreed' after the end began (judge held across the end)", async () => {
		const judge = heldJudge();
		releases.push(judge.release);
		const harness = await bookingHeard({ reply_judge: judge.judge });
		judge.arm();
		const turn = background(
			harness.session.handleInput({
				kind: "speech",
				text: "yes absolutely indeed",
			}),
		);
		await until(() => judge.called() || turn.done);
		expect(judge.called(), "precondition: the judge is consulted").toBe(true);
		const { ending } = await beginEndHeld(harness);
		judge.release();
		await turn.finished;
		harness.transactions.release();
		await ending;
		expect(turn.events, "nothing emitted after the end").toEqual([]);
		await expectUnfinishedNotCommitted(harness);
	});

	test("EC-14b: the keypad 1 arrived before the end; its commit reaches the database after the end began", async () => {
		const held = heldRegistry("confirmAndCommit", undefined, { armed: false });
		releases.push(held.release);
		const harness = await bookingHeard({ registry: held.registry });
		held.arm();
		const turn = background(
			harness.session.handleInput({ kind: "dtmf", digits: "1" }),
		);
		await until(() => held.reached() || turn.done);
		expect(held.reached(), "precondition: the commit was entered").toBe(true);
		const { ending } = await beginEndHeld(harness);
		held.release();
		await turn.finished;
		harness.transactions.release();
		await ending;
		await expectUnfinishedNotCommitted(harness);
	});
});
