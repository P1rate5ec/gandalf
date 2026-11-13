// Helpers for the wave 2 task 10 proofs (reply_check.test.ts, confirmation_flow*.test.ts): a
// call whose first turn proposes the caller's details and whose read-back the transport
// reports heard to the end, so the caller's next speech is the awaited reply.
import { expect } from "vitest";
import { z } from "zod";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { contacts } from "../../../src/db/schema.js";
import type { SessionCore } from "../../../src/receptionist/session_core.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { latestHeard } from "../../../src/services/pending_actions.js";
import { proposeAction } from "../../../src/tools/public/common.js";
import {
	defineTool,
	ToolRegistry,
	type ToolResult,
} from "../../../src/tools/registry.js";
import {
	actionRow,
	audits,
	type ProposingCall,
	proposingCall,
	saveDetails,
} from "./one_pending_support.js";
import { collect, type Harness, played } from "./support.js";

/** The event lines of the brief (verbatim), for exact matching. */
export const EVENT_TEXT = {
	action_outcome: (tool: string, json: string) =>
		`[system: the caller agreed; ${tool} was carried out with this result: ${json}. The caller has heard the outcome; do not repeat it.]`,
	action_not_completed: (tool: string, json: string) =>
		`[system: the caller agreed, but ${tool} did NOT go through: ${json}. Nothing was saved or booked. The caller has heard that it did not go through; do not say it succeeded. Offer what the result allows, or take a message.]`,
	declined_by_caller: (tool: string) =>
		`[system: the caller said the ${tool} read-back was wrong; nothing was saved. Ask what to change.]`,
	changed_by_caller: (tool: string) =>
		`[system: the caller corrected the ${tool} read-back; nothing was saved. Call the tool again with the corrected details.]`,
	unclear_reply: (tool: string) =>
		`[system: the caller's reply did not clearly accept or reject the ${tool} read-back; it is still waiting. Answer the caller; the system will ask again.]`,
} as const;

export const SAVED_LINE = "Thank you, I've saved your details.";
export const NOT_COMPLETED_LINE =
	"I'm sorry, that didn't go through. Someone from the team will follow up with you.";
export const FOLLOW_UP_TITLE = "A request did not go through on the call";

/** The session's core (private in ReceptionistSession); read for its counters only. */
export function coreOf(h: Harness): SessionCore {
	return (h.session as unknown as { core: SessionCore }).core;
}

export interface AwaitedCall extends ProposingCall {
	/** The pending row `latestHeard` returns for the call (what the reply check is given). */
	heard: NonNullable<Awaited<ReturnType<typeof latestHeard>>>;
}

/**
 * A call whose first turn proposes the caller's details (`saveDetails`), reported played to
 * the end: its action is now awaited. `later` serve the model calls after that.
 */
export async function awaitedCall(
	later: ScriptedStep[],
	options: Parameters<typeof proposingCall>[1] = {},
): Promise<AwaitedCall> {
	const call = await proposingCall([saveDetails(), ...later], options);
	await played(call.h, call.events);
	const heard = await latestHeard(call.h.services, call.h.session.callId);
	if (heard?.id !== call.actionId)
		throw new Error("precondition: the proposal was not heard");
	return { ...call, heard };
}

/**
 * Ruling K's positive control for a proof that the reply check did NOT run: on a call whose
 * read-back WAS heard, the same "Yes." is checked (plain) and commits. Without this, such a
 * proof would pass merely because no reply check exists.
 */
export async function expectAwaitedYesIsChecked(): Promise<void> {
	const control = await awaitedCall([{ events: say("Anything else?") }]);
	try {
		await reply(control.h, "Yes.");
		expect(
			(await audits(control.h, "reply_checked")).map((a) => a.data),
		).toEqual([
			{
				tool_name: "save_caller_details",
				verdict: "agreed",
				failed: false,
				via: "plain",
			},
		]);
		expect((await actionRow(control.h, control.actionId)).status).toBe(
			"confirmed",
		);
	} finally {
		await control.h.close();
	}
}

/** The caller's next speech turn. */
export function reply(
	h: Harness,
	text: string,
	confidence?: number,
): Promise<OutputEvent[]> {
	return collect(
		h.session.handleInput({
			kind: "speech",
			text,
			...(confidence !== undefined ? { confidence } : {}),
		}),
	);
}

/** The text of the newest user message (caller speech or a system event) of a request. */
export function lastUserText(request: LlmRequest | undefined): string {
	const last = (request?.messages ?? [])
		.filter((m) => m.role === "user")
		.at(-1);
	if (last === undefined || last.role !== "user")
		throw new Error("no user message in the request");
	return last.text;
}

export async function contactRows(h: Harness) {
	return h.db.select().from(contacts);
}

/** The per-action unclear count, whether `unclearReplies` is a Map or a record. */
export function unclearCount(core: SessionCore, action_id: string): unknown {
	const store = (core as unknown as { unclearReplies?: unknown })
		.unclearReplies;
	if (store instanceof Map) return store.get(action_id);
	if (store !== null && typeof store === "object")
		return (store as Record<string, unknown>)[action_id];
	return undefined;
}

export const PROBE = "probe_commit";
export const PROBE_READ_BACK = "I will run the probe.";

/** A registry with one tier-2 probe whose commit does not go through (`unavailable`/`slot_taken`). */
export function failingCommitRegistry(): ToolRegistry {
	return new ToolRegistry("public", [
		defineTool({
			name: PROBE,
			scope: "public",
			description: "test",
			args: z.strictObject({}),
			tier: 2,
			payload: z.strictObject({ value: z.string() }),
			execute: (ctx) =>
				proposeAction(ctx, PROBE, { value: "probe" }, PROBE_READ_BACK),
			commit: async (): Promise<ToolResult> => ({
				status: "unavailable",
				code: "slot_taken",
			}),
		}),
	]);
}
