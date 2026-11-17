// Sweep A, fix round 1: helpers shared by the `sweep_a_r1_*` proofs (G1 to G4 and the pins).
// Every helper returns what it saw as data and never throws at the test, so a red line names
// what happened (a throw, a clone failure) instead of stopping the test early.
import type { LlmMessage } from "../../../src/adapters/llm/port.js";
import { CARRIED } from "../../support/sweep_a_hostile_names.js";
import { coreOf } from "./confirmation_flow_support.js";
import { auditOf, collect, type Harness, said } from "./support.js";

/** The model's answer in the step after the tool call (the "next answer"). */
export const ANSWER = "Sorry about that. How can I help?";

/** The class of an error, or the type word of anything thrown that is not one. */
export const classOf = (error: unknown): string =>
	error instanceof Error ? error.constructor.name : typeof error;

/** Runs the caller's words; a rejection is returned as data, never thrown at the test. */
export async function speak(harness: Harness, text: string) {
	return collect(harness.session.handleInput({ kind: "speech", text })).then(
		(events) => ({ threw: false as const, said: said(events).join(" ") }),
		(error: unknown) => ({ threw: true as const, error_class: classOf(error) }),
	);
}

/** The model's history as the next request would carry it, or how `snapshot()` failed. */
export function snapshotOf(
	harness: Harness,
):
	| { snapshot: "ok"; messages: LlmMessage[]; text: string }
	| { snapshot: string } {
	try {
		const messages = coreOf(harness).history.snapshot();
		return { snapshot: "ok", messages, text: JSON.stringify(messages) };
	} catch (error) {
		return { snapshot: `threw ${classOf(error)}` };
	}
}

/** The assistant tool calls and tool results with this id, in history order. */
export function entriesFor(messages: readonly LlmMessage[], id: string) {
	return {
		calls: messages.flatMap((m) =>
			m.role === "assistant" ? m.tool_calls.filter((c) => c.id === id) : [],
		),
		results: messages.flatMap((m) =>
			m.role === "tool" && m.tool_call_id === id ? [m] : [],
		),
	};
}

/** Every audit row of the call as one JSON text. */
export async function auditText(harness: Harness): Promise<string> {
	return JSON.stringify(await auditOf(harness.db));
}

/**
 * Ends the call with the database down, so the call is written to the spool (one record), and
 * returns the spool's records as JSON text. Read the audit table before calling this.
 */
export async function spoolTextAfterOutageEnd(
	harness: Harness,
): Promise<{ ended: string; records: number; text: string }> {
	harness.outage.goDown();
	const ended = await harness.session.end("caller_hangup").then(
		() => "ok",
		(error: unknown) => `threw ${classOf(error)}`,
	);
	return {
		ended,
		records: harness.spool.records.length,
		text: JSON.stringify(harness.spool.records),
	};
}

/** True when the text holds the caller-like text a hostile value carries (either form). */
export const carries = (text: string): boolean =>
	text.includes(CARRIED) || text.includes("4165550123");
