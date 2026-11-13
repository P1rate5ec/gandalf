// Helpers for the wave 2 task 11 proofs (re-ask, keypad prompt, failure path, repetition, lapse,
// nothing-saved). The new lines are written out here verbatim from the brief, so a proof fails on
// the behaviour, not on a missing export.
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import {
	keypadPrompt,
	wrapReadBack,
} from "../../../src/domain/confirmation/index.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import { SessionCore } from "../../../src/receptionist/session_core.js";
import type {
	CallAction,
	OutputEvent,
} from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { audits } from "./one_pending_support.js";
import {
	CALLER,
	type Harness,
	loadLexicon,
	MemorySpool,
	said,
} from "./support.js";

export const TOOL = "save_caller_details";

/** The brief's new lines (task 11), verbatim. */
export const REPLY_NOT_UNDERSTOOD = "Sorry, I didn't catch that.";
export const REPLY_NOT_CHECKED = (tool: string) =>
	`[system: the caller's reply about the ${tool} read-back could not be checked; the caller was asked to press 1 or 2.]`;
export const NOTHING_SAVED =
	"[system: the caller's words were not taken as an answer to a read-back, so nothing was saved or booked. Do not say that anything was saved.]";
/** Task 10's lines the flow gives the model (verbatim, src/receptionist/lines.ts). */
export const READ_BACK_LAPSED = (tool: string) =>
	`[system: the ${tool} read-back lapsed; nothing was saved. Propose it again if the caller still wants it.]`;
export const CONFIRMATION_CLOSED =
	"[system: the read-back was no longer open (expired or already answered); nothing was saved.]";
export const UNCLEAR_REPLY = (tool: string) =>
	`[system: the caller's reply did not clearly accept or reject the ${tool} read-back; it is still waiting. Answer the caller; the system will ask again.]`;
export const KEYPAD_WORDS = "To go ahead, press 1.";

/** The number of sentences `text` is said as (each one is a say event). */
export function sentenceCount(text: string): number {
	const splitter = new SentenceSplitter();
	return [...splitter.push(text), ...splitter.flush()].length;
}

/** The last say events of a turn, as many as `text` has sentences, joined. */
export function tailOf(events: OutputEvent[], text: string): string {
	return said(events).slice(-sentenceCount(text)).join(" ");
}

export const reask = (content: string) => wrapReadBack(content);
export const keypad = (content: string) => keypadPrompt(content);
/** What the failure path says: the fixed line, then the keypad prompt. */
export const failurePrompt = (content: string) =>
	`${REPLY_NOT_UNDERSTOOD} ${keypadPrompt(content)}`;

/** The full actions (not only their kinds) a turn emitted. */
export function actionsOf(events: OutputEvent[]): CallAction[] {
	return events.flatMap((e) => (e.type === "action" ? [e.action] : []));
}

export const COLLECT_ONE_DIGIT: CallAction = {
	kind: "collect_dtmf",
	terminator: "#",
	max_digits: 1,
};

/** Every user message text of a request, in order (caller turns and system events). */
export function userTexts(request: LlmRequest | undefined): string[] {
	return (request?.messages ?? []).flatMap((m) =>
		m.role === "user" ? [m.text] : [],
	);
}

/** Every assistant message text of a request, in order. */
export function assistantTexts(request: LlmRequest | undefined): string[] {
	return (request?.messages ?? []).flatMap((m) =>
		m.role === "assistant" ? [m.text] : [],
	);
}

export async function auditCount(h: Harness, action: string): Promise<number> {
	return (await audits(h, action)).length;
}

/** A second core on the harness's database and call: the seam for emitPrompt's own input. */
export function coreOn(h: Harness): SessionCore {
	const core = new SessionCore(
		{
			services: h.services,
			llm: new ScriptedLlmClient([]),
			registry: createPublicToolRegistry(),
			lexicon: loadLexicon(),
			spool: new MemorySpool(),
			monotonic_ms: () => 0,
			llm_timeout_ms: 1_000,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_000,
		},
		{
			provider: "sim",
			provider_call_id: "task11-core",
			from_e164: CALLER,
			to_e164: null,
			is_simulated: true,
		},
	);
	core.callId = h.session.callId;
	return core;
}

export async function drain(
	events: AsyncIterable<OutputEvent>,
): Promise<string[]> {
	const out: string[] = [];
	for await (const event of events)
		if (event.type === "say") out.push(event.text);
	return out;
}
