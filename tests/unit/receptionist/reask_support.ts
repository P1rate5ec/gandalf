// Helpers for the wave 2 task 11 proofs (re-ask, keypad prompt, failure path, repetition, lapse,
// nothing-saved). The new lines are written out here verbatim from the brief, so a proof fails on
// the behaviour, not on a missing export.
import { asc, eq } from "drizzle-orm";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { auditEvents, tasks } from "../../../src/db/schema.js";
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
/** Task 13, addition J.5 (verbatim): the caller's last words saved or booked nothing new. */
export const NOTHING_SAVED =
	"[system: the caller's last words were not taken as an answer to a read-back, so they saved or booked nothing new. Anything confirmed earlier in this call stands. Do not say that this reply saved or booked anything.]";
/** Task 10's lines the flow gives the model (verbatim, src/receptionist/lines.ts). */
export const READ_BACK_LAPSED = (tool: string) =>
	`[system: the ${tool} read-back lapsed; nothing was saved. Propose it again if the caller still wants it.]`;
export const CONFIRMATION_CLOSED =
	"[system: the read-back was no longer open (expired or already answered); nothing was saved.]";
export const UNCLEAR_REPLY = (tool: string) =>
	`[system: the caller's reply did not clearly accept or reject the ${tool} read-back; it is still waiting. Answer the caller; the system will ask again.]`;
export const KEYPAD_WORDS = "To go ahead, press 1.";
/** Task 13's event (verbatim from the brief): the read-back was never heard, so it was closed. */
export const READ_BACK_NEVER_HEARD = (tool: string) =>
	`[system: the ${tool} read-back could not be confirmed with the caller, so nothing was saved and the system will not read it again. Take a message: tell the caller the team will follow up, and carry on.]`;
export const REVIEW_TITLE = "Review unconfirmed caller details";
export const PROPOSED_BODY =
	"The call ended before the caller confirmed the details read back. They are stored flagged unverified; confirm them with the caller.";
/** Ruling K: the review task's body when details are closed mid-call (nothing stored yet). */
export const UNCONFIRMED_BODY =
	"The caller's details were read back but not confirmed during the call. They have not been stored; the call record has them.";
/** Ruling K / addition C: the task when the caller's latest word rejected the details. */
export const REJECTED_TITLE = "Review caller details the caller rejected";

/** The call's tasks, oldest first. */
export function tasksOf(h: Harness) {
	return h.db
		.select()
		.from(tasks)
		.where(eq(tasks.callId, h.session.callId))
		.orderBy(asc(tasks.createdAt), asc(tasks.id));
}

/** Audit rows of `action` with their entity (J.4), oldest first. */
export async function entityAudits(h: Harness, action: string) {
	return (
		await h.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, action))
			.orderBy(asc(auditEvents.id))
	).map((a) => ({
		entity_type: a.entityType,
		entity_id: a.entityId,
		data: a.data,
	}));
}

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
