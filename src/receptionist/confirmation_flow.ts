import { stepForReply } from "../domain/confirmation/index.js";
import { closeAction } from "../services/action_close.js";
import {
	latestHeard,
	type PendingActionRow,
} from "../services/pending_actions.js";
import type { ToolResult } from "../tools/registry.js";
import { modelTurn } from "./input_handlers.js";
import { EVENTS } from "./lines.js";
import { checkReply } from "./reply_check.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { OutputEvent } from "./types.js";

/**
 * Task 10: the action this turn's speech answers. Only the action awaited when the turn
 * began (`turn.awaitingAtStart`) and still the call's latest heard one (`latestHeard`, the
 * same id) is; anything else gives undefined and the reply goes to the model as usual.
 */
export async function awaitedAction(
	core: SessionCore,
	turn: TurnState,
): Promise<PendingActionRow | undefined> {
	const awaited = turn.awaitingAtStart;
	if (awaited === undefined || core.mode !== "normal") return undefined;
	const heard = await latestHeard(core.services, core.callId);
	return heard !== undefined && heard.id === awaited ? heard : undefined;
}

/**
 * The model's event after a reply-check commit (R2-W2-C4). A refusal by the confirmation
 * itself carries no spoken words (no commit ran); a commit result always does (K-02).
 */
function commitEvent(tool: string, result: ToolResult): string {
	if (result.status === "refused" && result.speak === undefined)
		return result.code === "expired"
			? EVENTS.read_back_lapsed(tool)
			: EVENTS.confirmation_closed;
	const json = JSON.stringify({
		status: result.status,
		code: result.code,
		data: result.data,
	});
	return result.status === "ok"
		? EVENTS.action_outcome(tool, json)
		: EVENTS.action_not_completed(tool, json);
}

/**
 * K-03, K-04, K-06: the caller's speech in reply to the awaited, heard read-back. Code, not
 * the model, decides: the reply check gives a verdict, `stepForReply` the step, and the
 * action is committed (only through `confirmAndCommit`), closed or kept. The reply text goes
 * only into the caller's own history turn and to the judge. Then the model answers, told
 * what happened by an event line that carries no reply text.
 */
export async function* handleAwaitedReply(
	core: SessionCore,
	turn: TurnState,
	heard: PendingActionRow,
	text: string,
	confidence: number | undefined,
): AsyncGenerator<OutputEvent> {
	core.history.addCaller(text);
	const tool = heard.toolName;
	const check = await checkReply(core, heard, text, confidence);
	const step = stepForReply(check.verdict, {
		unclear_so_far: core.unclearReplies.get(heard.id) ?? 0,
		unclear_limit: core.services.config.limits.unclear_replies_before_keypad,
		failed: check.failed,
	});
	if (step.kind === "commit") {
		const result = await core.deps.registry.confirmAndCommit(
			core.toolContext(),
			{ action_id: heard.id, source: "reply_check" },
		);
		core.ledger.addFromToolResult(result);
		if (result.speak !== undefined) yield* core.speakCode(turn, [result.speak]);
		core.history.addEvent(commitEvent(tool, result));
	} else if (step.kind === "close") {
		const closed = await closeAction(core.services, {
			call_id: core.callId,
			action_id: heard.id,
			status: step.status,
			by: "voice",
		});
		core.history.addEvent(
			!closed
				? EVENTS.confirmation_closed
				: step.status === "declined"
					? EVENTS.declined_by_caller(tool)
					: EVENTS.changed_by_caller(tool),
		);
	} else {
		// Task 10 keeps the action; task 11 adds the re-ask, the keypad prompt and the failure path.
		core.unclearReplies.set(
			heard.id,
			(core.unclearReplies.get(heard.id) ?? 0) + 1,
		);
		core.history.addEvent(EVENTS.unclear_reply(tool));
	}
	yield* modelTurn(core, turn);
}

/** The keypad outcome told to the model (moved from input_handlers.ts; task 12 replaces it). */
export function keypadOutcome(result: ToolResult, tool_name: string): string {
	if (result.status === "refused" && result.code === "dtmf_declined")
		return "the caller wants to change the details";
	const json = JSON.stringify({
		status: result.status,
		...(result.code !== undefined ? { code: result.code } : {}),
		...(result.data !== undefined ? { data: result.data } : {}),
		// The keypad path speaks nothing itself (task 12 changes that): the model is given
		// the outcome line to tell the caller, as before, under a name that is not `speak`.
		...(result.speak !== undefined
			? { outcome_to_tell_caller: result.speak }
			: {}),
	});
	return result.status === "ok"
		? `${tool_name} confirmed and done: ${json}`
		: `${tool_name} not confirmed: ${json}`;
}
