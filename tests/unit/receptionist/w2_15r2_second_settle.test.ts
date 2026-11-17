// Task 15 round 2, EC-16 (surviving mutation): the end's second settle pass. The end closes the
// call's unfinished actions, writes its records, sets `ended_at`, and then closes once more any
// proposal that slipped in before `ended_at` was set (`finalizeWithDatabase`). Without that
// second pass such a proposal stays pending forever on an ended call and the owner never hears
// of it. Regression pin: it passes today; removing the second pass makes it fail.
//
// The window is opened with a gate, never a timer: `endCall` (the write that sets `ended_at`) is
// held; while it is held a booking is proposed on the call through the real service; then the
// end goes on. The same race on real PostgreSQL is in tests/postgres/w2_15r2_end_races.pgtest.ts.
import { afterEach, describe, expect, test, vi } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { propose } from "../../../src/services/pending_actions.js";
import { until } from "../../support/until.js";
import { collect, type Harness } from "./support.js";
import { actionsOf, SLOT, tasksOfCall } from "./w2_15r_support.js";
import { openRound2Session } from "./w2_15r2_support.js";

const endCallGate = vi.hoisted(() => {
	const state = {
		armed: false,
		reached: false,
		release: () => {},
		wait: Promise.resolve(),
	};
	return {
		state,
		arm() {
			state.armed = true;
			state.reached = false;
			state.wait = new Promise<void>((resolve) => {
				state.release = resolve;
			});
		},
	};
});

vi.mock("../../../src/services/calls.js", async (importOriginal) => {
	const real =
		await importOriginal<typeof import("../../../src/services/calls.js")>();
	return {
		...real,
		endCall: async (...args: Parameters<typeof real.endCall>) => {
			if (endCallGate.state.armed) {
				endCallGate.state.armed = false;
				endCallGate.state.reached = true;
				await endCallGate.state.wait;
			}
			return real.endCall(...args);
		},
	};
});

let h: Harness | undefined;
afterEach(async () => {
	endCallGate.state.armed = false;
	endCallGate.state.release();
	await h?.close();
	h = undefined;
});

describe("EC-16: the end's second settle pass", () => {
	test("EC-16g (regression pin): a booking proposed while the end was writing (before ended_at) is closed by the end, with one owner task naming it", async () => {
		h = await openRound2Session({
			config: { locale: { default_country: "CA" } },
			steps: [{ events: say("Sure, one moment.") }],
		});
		const harness = h;
		await collect(harness.session.greet());
		await collect(
			harness.session.handleInput({
				kind: "speech",
				text: "I'd like a deck estimate next week.",
			}),
		);
		endCallGate.arm();
		const ending = harness.session.end("caller_hangup");
		await until(() => endCallGate.state.reached);
		// The first settle pass is over; ended_at is not set yet, so a proposal is still accepted.
		await propose(harness.services, {
			call_id: harness.session.callId,
			tool_name: "book_appointment",
			payload: { starts_at: SLOT, purpose: "deck estimate" },
			read_back:
				"A deck estimate on Monday, January 7 at 11 AM. Is that right?",
		});
		expect(
			(await actionsOf(harness, "book_appointment")).map((a) => a.status),
			"precondition: the late proposal is pending",
		).toEqual(["proposed"]);
		endCallGate.state.release();
		await ending;
		const actions = await actionsOf(harness);
		expect(
			actions.filter((a) => a.status === "proposed"),
			"no action left pending on the ended call",
		).toEqual([]);
		const naming = (await tasksOfCall(harness)).filter((t) =>
			/\bbook_appointment\b/.test(`${t.title} ${t.body ?? ""}`),
		);
		expect(naming, "one owner task names the closed booking").toHaveLength(1);
	});
});
