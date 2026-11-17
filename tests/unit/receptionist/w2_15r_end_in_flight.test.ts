// Task 15 rebuild (D-027), at the call session: the end of a call while a turn is in flight.
// EC-1: end() never waits behind a turn in flight (a model call that has not returned).
// EC-2: after the call ended nothing is proposed, executed or emitted. The turn that was in flight
//   is settled when it returns: its words are stored as not spoken (coordinator's ruling: a row
//   whose kind is not `speech`, and NOT marked interrupted, because brain_spoken_end_sweep pins
//   that no row is marked interrupted after /end), its tool calls do not run, a proposal it tries
//   is refused, no event reaches the transport, and nothing it returns is acted on (no further
//   model round).
// EC-4 (W2-1): the whole-wave review's sequence (a lead on the call, the caller gives details and
//   hangs up while the model thinks, the model then calls save_caller_details): nothing is left
//   pending and the owner has exactly one task that points to the details the caller gave.
// EC-9: regression pins for ends that work today.
//
// The model call is held at a gate the test opens (holdNextModelCall), never by a timer; the gate
// opens only after end() has resolved, so an end() that waited for the turn would hang (the test
// timeout is then the failure).
import { afterEach, describe, expect, test } from "vitest";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import type { CallSummary } from "../../../src/receptionist/types.js";
import { until } from "../../support/until.js";
import { reply } from "./confirmation_flow_support.js";
import {
	collect,
	type Harness,
	openSession,
	played,
	tools,
} from "./support.js";
import {
	actionsOf,
	auditsOfCall,
	background,
	bookedAppointments,
	bookingHeard,
	callRowOf,
	contradictionsOf,
	gate,
	HELD_TIMEOUT_MS,
	holdNextModelCall,
	invocationRows,
	leadRows,
	tasksOfCall,
	turnRows,
} from "./w2_15r_support.js";

const CA = { locale: { default_country: "CA" } };
const WORDS = "Let me check that for you.";

let h: Harness | undefined;
let openGate: () => void = () => {};
afterEach(async () => {
	openGate(); // never leave a held turn hanging
	await h?.close();
	h = undefined;
});

/**
 * Greets, then sends `text` as a caller turn whose first model call is held. Resolves once that
 * model call has started; the turn runs on in the background.
 */
async function turnHeldAtModel(harness: Harness, text: string) {
	const held = gate();
	openGate = held.open;
	const state = holdNextModelCall(harness, held.wait);
	const turn = background(
		harness.session.handleInput({ kind: "speech", text }),
	);
	await until(() => state.reached || turn.done);
	if (!state.reached)
		throw new Error("precondition: the turn never reached the model");
	return {
		turn,
		open: held.open,
		requestsAtHold: harness.scripted.requests.length,
	};
}

/** Ends the call while the turn is held; opens the gate only after end() resolved. */
async function endWhileHeld(
	harness: Harness,
	held: Awaited<ReturnType<typeof turnHeldAtModel>>,
): Promise<CallSummary> {
	let summary: CallSummary;
	try {
		summary = await harness.session.end("caller_hangup");
		expect(
			held.turn.done,
			"end() resolved while the turn was still in flight",
		).toBe(false);
	} finally {
		held.open();
	}
	await held.turn.finished;
	return summary;
}

async function open(steps: ScriptedStep[]) {
	h = await openSession({ config: CA, steps, llm_timeout_ms: HELD_TIMEOUT_MS });
	await collect(h.session.greet());
	return h;
}

describe("EC-1: end() never waits behind a turn in flight", () => {
	test("EC-1 (regression pin): end() resolves, and the call row is ended, while the model call is still held", async () => {
		const harness = await open([{ events: say(WORDS) }]);
		const held = await turnHeldAtModel(harness, "Do you build decks?");
		await endWhileHeld(harness, held);
		expect((await callRowOf(harness)).endedAt).not.toBeNull();
	});
});

describe("EC-2: a turn in flight when the call ended is settled when it returns", () => {
	test("EC-2a: its words are emitted to no one and stored as not spoken; no further model round", async () => {
		const harness = await open([
			{ events: say(WORDS) },
			{ events: say("Anything else?") },
		]);
		const held = await turnHeldAtModel(harness, "Do you build decks?");
		await endWhileHeld(harness, held);
		expect(held.turn.error).toBeUndefined();
		expect(
			held.turn.events,
			"no event reaches the transport after the end",
		).toEqual([]);
		const rows = await turnRows(harness);
		// The caller's words were kept (invariant 7).
		expect(
			rows.filter((r) => r.role === "caller").map((r) => r.text),
		).toContain("Do you build decks?");
		const withWords = rows.filter(
			(r) => r.role === "assistant" && r.text.includes(WORDS),
		);
		expect(withWords, "the in-flight words are stored once").toHaveLength(1);
		const row = withWords[0];
		expect(
			row?.kind,
			"stored as not spoken: a row whose kind is not speech",
		).not.toBe("speech");
		expect(row?.wasInterrupted, "not by the interrupted mark").toBe(false);
		expect(harness.scripted.requests).toHaveLength(held.requestsAtHold);
	});

	test("EC-2b: its tool call does not run (no lead, no invocation, no tool audit) and nothing is emitted", async () => {
		const harness = await open([
			tools({
				id: "l1",
				name: "create_lead",
				args: { kind: "construction", job_type: "deck" },
			}),
			{ events: say("Got it.") },
		]);
		const held = await turnHeldAtModel(harness, "I need a deck built.");
		await endWhileHeld(harness, held);
		expect(held.turn.error).toBeUndefined();
		expect(held.turn.events).toEqual([]);
		expect(await leadRows(harness)).toEqual([]);
		expect(await invocationRows(harness)).toEqual([]);
		const executed = (await auditsOfCall(harness)).filter(
			(a) => a.action === "tool_executed",
		);
		expect(executed).toEqual([]);
		expect(harness.scripted.requests).toHaveLength(held.requestsAtHold);
	});
});

describe("EC-4 (W2-1): a proposal the in-flight turn tries after the end is never left pending", () => {
	test("EC-4a: lead on the call, details given, hang-up while the model thinks, then save_caller_details: refused, nothing pending, one owner task points to the details", async () => {
		const harness = await open([
			tools({
				id: "l1",
				name: "create_lead",
				args: { kind: "construction", job_type: "deck" },
			}),
			{ events: say("Thanks. What's your name and number?") },
			tools({
				id: "s1",
				name: "save_caller_details",
				args: { full_name: "Ana Lima", phone: "416 555 0101" },
			}),
			{ events: say("Okay.") },
		]);
		await collect(
			harness.session.handleInput({
				kind: "speech",
				text: "I need a deck built.",
			}),
		);
		expect(await leadRows(harness)).toHaveLength(1); // setup guard: a lead is on the call
		const held = await turnHeldAtModel(
			harness,
			"I'm Ana Lima, 416 555 0101. Bye.",
		);
		await endWhileHeld(harness, held);
		expect(held.turn.error).toBeUndefined();
		expect(held.turn.events).toEqual([]);
		// Refused: nothing was proposed, so nothing can be left pending (for good or at all).
		expect(await actionsOf(harness)).toEqual([]);
		const audits = (await auditsOfCall(harness)).map((a) => a.action);
		expect(audits).not.toContain("action_proposed");
		// The caller's words are kept.
		expect(
			(await turnRows(harness))
				.filter((r) => r.role === "caller")
				.map((r) => r.text),
		).toContain("I'm Ana Lima, 416 555 0101. Bye.");
		// The owner is pointed to the details the caller gave: exactly one task names them.
		const pointing = (await tasksOfCall(harness)).filter((t) =>
			/save_caller_details|\bdetails\b/i.test(`${t.title} ${t.body ?? ""}`),
		);
		expect(
			pointing.map((t) => [t.kind, t.title]),
			"one owner task names the caller's details",
		).toHaveLength(1);
		expect(await contradictionsOf(harness)).toEqual([]);
	});
});

describe("EC-9: regression pins for ends that already work", () => {
	test("EC-9a: a confirmed booking followed by a normal end leaves no task and no pending action", async () => {
		const call = await bookingHeard([{ events: say("You're all set.") }]);
		h = call.h;
		await played(h, await reply(h, "Yes."));
		await h.session.end("caller_hangup");
		expect((await bookedAppointments(h)).length).toBe(1);
		expect(await tasksOfCall(h)).toEqual([]);
		expect((await actionsOf(h)).filter((a) => a.status === "proposed")).toEqual(
			[],
		);
	});

	test("EC-9b: ending twice is harmless: the same summary, one call_ended audit, one follow-up task for a booking left pending", async () => {
		const call = await bookingHeard([]);
		h = call.h;
		const first = await h.session.end("caller_hangup");
		const tasksAfterFirst = await tasksOfCall(h);
		const second = await h.session.end("provider_failure");
		expect(second).toEqual(first);
		const audits = (await auditsOfCall(h)).map((a) => a.action);
		expect(audits.filter((a) => a === "call_ended")).toHaveLength(1);
		expect(
			audits.filter((a) => a === "action_expired_at_call_end"),
		).toHaveLength(1);
		expect(await tasksOfCall(h)).toEqual(tasksAfterFirst);
		expect(tasksAfterFirst.filter((t) => t.kind === "follow_up")).toHaveLength(
			1,
		);
	});

	test("EC-9c: ending a call that never had a proposal writes nothing but the end itself", async () => {
		const harness = await open([]);
		const before = (await auditsOfCall(harness)).length;
		await harness.session.end("caller_hangup");
		const added = (await auditsOfCall(harness))
			.slice(before)
			.map((a) => a.action);
		expect(added).toEqual(["call_ended"]);
		expect(await tasksOfCall(harness)).toEqual([]);
		expect(await actionsOf(harness)).toEqual([]);
	});
});
