// Task 13b Part M (fix round 1), the remaining early exits:
// - a pending transfer (call_session.ts input(): `core.awaitingTransfer` returns before the
//   input is handled): the caller can still speak, so an emergency there is screened (the
//   script once, the urgent mark) and kept, card-redacted; the transfer stays pending (ruling);
// - pin (1): the urgent mark and task are still attempted when the turn's database work fails
//   for a reason that is not an outage, after the script was spoken (caller_input.ts afterScreen);
// - pin (2): Part L after the cap's keypad prompt (input_handlers.ts closeAfterCapPrompt), and a
//   keypad entry before a greeting that failed (caller_input.ts keepInputBeforeGreeting).
import { afterEach, describe, expect, test, vi } from "vitest";
import { LINES } from "../../../src/receptionist/lines.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import { awaitedCall, reply } from "./confirmation_flow_support.js";
import { CA } from "./one_pending_support.js";
import { KEYPAD_WORDS } from "./reask_support.js";
import {
	actions,
	collect,
	type Harness,
	openSession,
	played,
	said,
	tools,
} from "./support.js";
import {
	CARD_EMERGENCY,
	callUrgent,
	coreOf,
	EMERGENCY,
	emergencyAudits,
	expectAfterScript,
	expectNoCard,
	expectUrgentInDatabase,
	NUMBER,
	normalStart,
	ORDINARY,
	SPOOL_TAIL,
	script,
	scriptAt,
	spooledCallerTexts,
	spooledUrgent,
	storedCallerTexts,
	urgentTasks,
} from "./w2_13b_never_unscreened_support.js";

vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return {
		...actual,
		startCall: vi.fn(actual.startCall),
		appendTurn: vi.fn(actual.appendTurn),
	};
});

const DISCLOSURE = "You're speaking with an automated AI assistant.";
const TARGET = { handoff: { transfer_target_e164: "+14165550000" } };

let h: Harness | undefined;
afterEach(async () => {
	vi.mocked(startCall).mockReset();
	vi.mocked(appendTurn).mockReset();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

/** A call whose model has asked for a transfer; the transfer result has not arrived. */
async function transferPending(): Promise<Harness> {
	const harness = await openSession({
		config: TARGET,
		steps: [
			tools({
				id: "t1",
				name: "transfer_to_human",
				args: { reason: "caller_request" },
			}),
		],
	});
	await collect(harness.session.greet());
	const events = await collect(
		harness.session.handleInput({
			kind: "speech",
			text: "can I talk to a person",
		}),
	);
	expect(actions(events)).toContain("transfer");
	return harness;
}

describe("an input while a transfer is pending is screened and kept (Task 13b Part M)", () => {
	test("an emergency phrase: the script is spoken once, the call is urgent, the words are stored, and the transfer stays pending", async () => {
		h = await transferPending();
		expect(coreOf(h).awaitingTransfer).toBe(true);
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: EMERGENCY }),
		);
		expect(scriptAt(h, said(events))).toBe(0);
		// The transfer state is unchanged: still pending, no new transfer or hangup action.
		expect(actions(events)).toEqual([]);
		expect(coreOf(h).awaitingTransfer).toBe(true);
		await expectUrgentInDatabase(h);
		expect(await storedCallerTexts(h)).toContain(EMERGENCY);
		// First hit only: a later emergency phrase on the call gets no second script.
		const later = await collect(
			h.session.handleInput({ kind: "speech", text: "the fire is spreading" }),
		);
		expect(said(later)).not.toContain(script(h)[0]);
		expect(await emergencyAudits(h)).toBe(1);
		await collect(h.session.noteTransferResult("connected"));
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("transferred");
		expect(summary.is_urgent).toBe(true);
	});

	test("an emergency phrase with a card number: stored card-redacted", async () => {
		h = await transferPending();
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: CARD_EMERGENCY }),
		);
		expect(scriptAt(h, said(events))).toBe(0);
		expect(coreOf(h).awaitingTransfer).toBe(true);
		await expectUrgentInDatabase(h);
		const kept = (await storedCallerTexts(h)).filter((t) =>
			t.includes(EMERGENCY),
		);
		expect(kept).toHaveLength(1);
		expectNoCard(await storedCallerTexts(h));
	});

	test("control: ordinary words change nothing today; the transfer still connects", async () => {
		h = await transferPending();
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: ORDINARY }),
		);
		expect(said(events)).toEqual([]);
		expect(actions(events)).toEqual([]);
		expect(coreOf(h).awaitingTransfer).toBe(true);
		expect(await emergencyAudits(h)).toBe(0);
		await collect(h.session.noteTransferResult("connected"));
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("transferred");
		expect(summary.is_urgent).toBe(false);
	});
});

describe("pin (1): a non-outage failure after the script still records the emergency (Task 13b)", () => {
	test("the caller turn's store fails: the script was spoken, the error propagates, and the urgent task and flag are written", async () => {
		const { h: harness } = await normalStart();
		h = harness;
		const failure = new Error("relation exploded");
		vi.mocked(appendTurn).mockRejectedValueOnce(failure);
		const events: OutputEvent[] = [];
		let thrown: unknown;
		try {
			for await (const event of h.session.handleInput({
				kind: "speech",
				text: EMERGENCY,
			}))
				events.push(event);
		} catch (error) {
			thrown = error;
		}
		// The path ran: the turn's own store was the call that failed, and it propagated.
		expect(thrown).toBe(failure);
		expect(await storedCallerTexts(h)).not.toContain(EMERGENCY);
		expect(scriptAt(h, said(events))).toBe(0);
		await expectUrgentInDatabase(h);
	});
});

describe("pin (2): a keyed emergency number on the cap's close and before a failed greeting (Task 13b Part L)", () => {
	test("after the cap's keypad prompt: the script before the closing line; the call is urgent", async () => {
		const call = await awaitedCall([], {
			config: { ...CA, limits: { max_model_calls_per_call: 1 } },
			judge: ["agreed"],
		});
		h = call.h;
		const prompted = await reply(h, "Sounds good.");
		expect(said(prompted).join(" ")).toContain(KEYPAD_WORDS);
		await played(h, prompted);
		const events = await collect(
			h.session.handleInput({ kind: "dtmf", digits: NUMBER }),
		);
		expectAfterScript(h, said(events), LINES.limit_close);
		expect(actions(events)).toContain("hangup");
		await expectUrgentInDatabase(h);
		expect(await storedCallerTexts(h)).toContain(NUMBER);
	});

	test("a keypad entry before a greeting that failed: the script before the apology; the record is urgent", async () => {
		h = await openSession();
		vi.mocked(startCall).mockRejectedValueOnce(new Error("relation exploded"));
		const spoken = said(
			await collect(h.session.handleInput({ kind: "dtmf", digits: NUMBER })),
		);
		expect(spoken[0]).toBe(DISCLOSURE);
		expect(scriptAt(h, spoken)).toBe(1);
		expectAfterScript(h, spoken, SPOOL_TAIL[0] ?? "");
		expect(spoken.slice(-2)).toEqual(SPOOL_TAIL);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
		expect(spooledUrgent(h)).toBe(true);
		expect(spooledCallerTexts(h)).toEqual([NUMBER]);
	});

	test("control: an ordinary keypad entry before a failed greeting is kept, and nothing is urgent", async () => {
		h = await openSession();
		vi.mocked(startCall).mockRejectedValueOnce(new Error("relation exploded"));
		const spoken = said(
			await collect(h.session.handleInput({ kind: "dtmf", digits: "5" })),
		);
		expect(spoken).toEqual([DISCLOSURE, ...SPOOL_TAIL]);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(false);
		expect(spooledUrgent(h)).not.toBe(true);
		expect(spooledCallerTexts(h)).toEqual(["5"]);
		expect(await urgentTasks(h)).toEqual([]);
		expect(await callUrgent(h)).toBeUndefined();
	});
});

// Fix round 2, smaller item 1: a database outage on a late input while a transfer is pending does
// not cancel the transfer. The words are kept in memory and the session enters spool mode on its
// next real turn or transfer result; nothing is spoken over the transfer for ordinary words, the
// script still for an emergency.
describe("smaller item 1: an outage on an input during a pending transfer does not cancel it (Task 13b fix round 2)", () => {
	test("ordinary words: nothing spoken, the transfer stays pending and still connects, the words are in the record", async () => {
		h = await transferPending();
		h.outage.goDown();
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: ORDINARY }),
		);
		expect(said(events)).toEqual([]);
		expect(actions(events)).toEqual([]);
		expect(coreOf(h).awaitingTransfer).toBe(true);
		await collect(h.session.noteTransferResult("connected"));
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("transferred");
		// The path ran: the outage put the call's record in the spool.
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("database_unavailable");
		expect(spooledCallerTexts(h)).toContain(ORDINARY);
		expect(spooledUrgent(h)).not.toBe(true);
	});

	test("an emergency phrase: the script and nothing else, urgent, the transfer still pending and connecting", async () => {
		h = await transferPending();
		h.outage.goDown();
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: EMERGENCY }),
		);
		expect(said(events)).toEqual(script(h));
		expect(actions(events)).toEqual([]);
		expect(coreOf(h).awaitingTransfer).toBe(true);
		await collect(h.session.noteTransferResult("connected"));
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("transferred");
		expect(summary.is_urgent).toBe(true);
		expect(h.spool.records).toHaveLength(1);
		expect(spooledUrgent(h)).toBe(true);
		expect(spooledCallerTexts(h)).toContain(EMERGENCY);
	});
});
