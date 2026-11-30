import {
	isBackchannel,
	keypadPrompt,
	stepForReply,
	wrapReadBack,
} from "../domain/confirmation/index.js";
import { closeAction } from "../services/action_close.js";
import {
	closeAndSettleDuringCall,
	settleUnfinishedAction,
} from "../services/action_settle.js";
import {
	lapsedActionsOf,
	latestHeard,
	type PendingActionRow,
	pendingActionOf,
} from "../services/pending_actions.js";
import type { ToolResult } from "../tools/registry.js";
import { noteConfirmedState } from "./confirmed_note.js";
import { EVENTS, LINES } from "./lines.js";
import { modelTurn } from "./model_turn.js";
import { checkReply } from "./reply_check.js";
import { type SessionCore, type TurnState, wordCount } from "./session_core.js";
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
 * The model's event after a commit by the reply check or the keypad (R2-W2-C4). A refusal by
 * the confirmation itself carries no spoken words (no commit ran); a commit result always
 * does (K-02).
 */
export function commitEvent(tool: string, result: ToolResult): string {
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
 * A commit by the reply check or the keypad, as the caller hears it and the model is told it:
 * code speaks the result's words; td-fix F-5: an event then says that the system spoke them
 * (without it the words are only assistant text, and the model took back a real visit number).
 * The outcome event (`commitEvent`) still follows as its own line, with its JSON unchanged.
 */
export function* speakCommit(
	core: SessionCore,
	turn: TurnState,
	result: ToolResult,
): Generator<OutputEvent> {
	if (result.speak !== undefined) {
		yield* core.speakCode(turn, [result.speak]);
		if (core.mode === "normal")
			core.history.addEvent(EVENTS.said_by_system(result.speak));
	}
}

/** Task 11: a hang-up or a transfer ended the turn; code says nothing more in it. */
function turnEnded(core: SessionCore, turn: TurnState): boolean {
	return (
		core.hungUp ||
		core.awaitingTransfer ||
		turn.actions.some((a) => a.kind === "hangup" || a.kind === "transfer")
	);
}

/**
 * Task 11: the call's pending action, when code may still prompt for it in this turn: the
 * mode is normal (R2-W2-C7), the turn did not end, no prompt ends the turn already, and
 * `pendingActionOf` returns an action (the same one as `action_id`, when given).
 */
async function promptable(
	core: SessionCore,
	turn: TurnState,
	action_id?: string,
): Promise<PendingActionRow | undefined> {
	if (
		core.mode !== "normal" ||
		turn.interrupted ||
		turnEnded(core, turn) ||
		turn.promptFor !== undefined
	)
		return undefined;
	const row = await pendingActionOf(core.services, core.callId);
	if (row === undefined || (action_id !== undefined && row.id !== action_id))
		return undefined;
	return row;
}

/** A code prompt for `row`: its stored read-back, then `text`'s wrapper. Returns whether it was spoken. */
function codePrompt(
	core: SessionCore,
	turn: TurnState,
	row: PendingActionRow,
	text: string,
): AsyncGenerator<OutputEvent, boolean> {
	return core.emitPrompt(turn, {
		action_id: row.id,
		content: row.readBack,
		text,
		source: "code",
	});
}

/** The keypad prompt for `row`, with a one-digit collect; returns whether it was spoken. */
async function* askForKeypad(
	core: SessionCore,
	turn: TurnState,
	row: PendingActionRow,
): AsyncGenerator<OutputEvent, boolean> {
	if (!(yield* codePrompt(core, turn, row, keypadPrompt(row.readBack))))
		return false;
	turn.actions.push({ kind: "collect_dtmf", terminator: "#", max_digits: 1 });
	await core.audit("read_back_keypad_prompted", { tool_name: row.toolName });
	return true;
}

/** The keep step after the model turn: the read-back re-asked, or the keypad prompt. */
async function* askAgain(
	core: SessionCore,
	turn: TurnState,
	action_id: string,
	then: "reask" | "keypad",
): AsyncGenerator<OutputEvent> {
	const row = await promptable(core, turn, action_id);
	if (row === undefined) return;
	if (then === "keypad") {
		yield* askForKeypad(core, turn, row);
		return;
	}
	if (yield* codePrompt(core, turn, row, wrapReadBack(row.readBack)))
		await core.audit("read_back_reasked", { tool_name: row.toolName });
}

/**
 * Task 11 (amendment "failed reply check"): the judge failed or the model-call cap was
 * reached. No model round: the caller hears that the reply was not caught and the keypad
 * prompt. At the cap the next input is screened first (`capKeypadPromptFor`, ruling H).
 * Task 13 (J.2, U.1): the model is told of the keypad prompt (`reply_not_checked`), and the
 * cap's screen is set, only once the prompt was spoken. When it cannot be (the read-back
 * lapsed meanwhile), the lapse is closed and settled as `noteLapsed` does and the model
 * answers in this same turn (at the cap: the polite close).
 */
async function* replyNotChecked(
	core: SessionCore,
	turn: TurnState,
	heard: PendingActionRow,
	atCap: boolean,
): AsyncGenerator<OutputEvent> {
	const row = await promptable(core, turn, heard.id);
	if (row !== undefined) {
		yield* core.speakCode(turn, [LINES.reply_not_understood]);
		if (yield* askForKeypad(core, turn, row)) {
			core.history.addEvent(EVENTS.reply_not_checked(heard.toolName));
			if (atCap) core.capKeypadPromptFor = heard.id;
			return;
		}
	}
	if (core.mode !== "normal") return;
	await noteLapsed(core, turn);
	// SA-3 (MR-14): another path closed the action meanwhile, so noteLapsed added no event after
	// "Sorry, I didn't catch that."; the model is told it closed, never handed that line last.
	if (core.history.endsWithAssistant())
		core.history.addEvent(EVENTS.confirmation_closed);
	yield* modelTurn(core, turn);
	yield* repeatPendingReadBack(core, turn);
}

/**
 * Task 11 (review focus 2): after a model-path turn, the call's pending read-back is said
 * again by code, so the turn ends on the question the caller can answer. Nothing happens
 * outside normal mode, after a hang-up or transfer, when the turn already ends on a prompt,
 * or when nothing is pending. Silence turns keep their reprompt lines (not called there).
 */
export async function* repeatPendingReadBack(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent> {
	const row = await promptable(core, turn);
	if (row === undefined) return;
	if (yield* codePrompt(core, turn, row, wrapReadBack(row.readBack)))
		await core.audit("read_back_repeated", { tool_name: row.toolName });
}

/**
 * Task 11 (R2-W2-C2): run first on every speech and keypad input in normal mode. Each of the
 * call's read-backs that lapsed is closed `expired` by the system, audited `action_lapsed`
 * (task 13, J.4: the action is the entity) and told to the model before any model request; a
 * wait on a lapsed action is dropped, so the reply goes to the model unchecked. Task 13: the
 * closed action is settled by the mid-call rule (ruling K: details raise the review task and
 * store nothing; another tool raises its follow-up task) in the close's own transaction
 * (ruling Q); the model is told only once that has committed.
 */
export async function noteLapsed(
	core: SessionCore,
	turn: TurnState,
): Promise<void> {
	for (const lapsed of await lapsedActionsOf(core.services, core.callId)) {
		const closed = await closeAndSettleDuringCall(
			core.services,
			core.callId,
			lapsed.id,
			"action_lapsed",
		);
		if (turn.awaitingAtStart === lapsed.id) turn.awaitingAtStart = undefined;
		if (closed)
			core.history.addEvent(EVENTS.read_back_lapsed(lapsed.tool_name));
	}
}

/**
 * Task 13 (R2-W2-C1, part 1): run right after `noteLapsed` on every speech and keypad input
 * in normal mode. When the call's pending action has had `limits.unheard_prompts_before_close`
 * code prompts in a row that the transport never reported heard, it is closed `expired` by
 * the system, audited `read_back_never_heard` and settled by the mid-call rule in one
 * transaction (ruling Q), then told to the model. Nothing is pending afterwards, so nothing is
 * repeated; the call carries on.
 */
export async function noteNeverHeard(
	core: SessionCore,
	turn: TurnState,
): Promise<void> {
	const row = await pendingActionOf(core.services, core.callId);
	if (row === undefined) return;
	if (turn.backchannelFor === row.id) return;
	const limit = core.services.config.limits.unheard_prompts_before_close;
	if ((core.unheardPrompts.get(row.id) ?? 0) < limit) return;
	const closed = await closeAndSettleDuringCall(
		core.services,
		core.callId,
		row.id,
		"read_back_never_heard",
	);
	core.unheardPrompts.delete(row.id);
	if (turn.awaitingAtStart === row.id) turn.awaitingAtStart = undefined;
	if (closed) core.history.addEvent(EVENTS.read_back_never_heard(row.toolName));
}

/**
 * A listening sound ("mm-hm", "okay") while a read-back was still being said: the transport
 * reported the turn cut short of its end. It is neither a yes nor a no; it is not counted as a
 * prompt never heard.
 */
export function noteBackchannel(
	core: SessionCore,
	turn: TurnState,
	text: string,
): void {
	const prompt = turn.promptAtStart;
	if (prompt === undefined || core.mode !== "normal" || !isBackchannel(text))
		return;
	const heard = core.reportedWords.get(prompt.turn_id);
	const whole = wordCount(core.emittedTurns.get(prompt.turn_id) ?? "");
	if (heard === undefined || heard >= whole) return;
	turn.backchannelFor = prompt.action_id;
	core.unheardPrompts.delete(prompt.action_id);
}

/** Said again this often; after that the keypad is asked for. */
const BACKCHANNEL_REPEATS = 2;

/** Code's whole answer to one: no model, nothing decided, the read-back said again. */
export async function* handleBackchannel(
	core: SessionCore,
	turn: TurnState,
	text: string,
): AsyncGenerator<OutputEvent, boolean> {
	const id = turn.backchannelFor;
	if (id === undefined) return false;
	const row = await promptable(core, turn, id);
	if (row === undefined) return false;
	const before = core.backchannels.get(id) ?? 0;
	core.backchannels.set(id, before + 1);
	core.history.addCaller(text);
	core.history.addEvent(EVENTS.backchannel(row.toolName));
	const asked =
		before < BACKCHANNEL_REPEATS || core.isText
			? yield* codePrompt(core, turn, row, wrapReadBack(row.readBack))
			: yield* askForKeypad(core, turn, row);
	if (asked)
		await core.audit("read_back_backchannel", { tool_name: row.toolName });
	else yield* modelTurn(core, turn); // it lapsed meanwhile
	return true;
}

/**
 * Task 13 (J.3, ruling L): a commit refused `expired` left the row `expired` (result null); the
 * mid-call rule applies at once, and the model is told once, by `commitEvent`.
 */
export async function settleIfRefusedLapsed(
	core: SessionCore,
	row: PendingActionRow,
	result: ToolResult,
): Promise<void> {
	if (
		result.status === "refused" &&
		result.speak === undefined &&
		result.code === "expired"
	)
		await settleUnfinishedAction(core.services, core.callId, row, {
			during_call: true,
		});
}

/**
 * K-03, K-04, K-06: the caller's speech in reply to the awaited, heard read-back. Code, not
 * the model, decides: the reply check gives a verdict, `stepForReply` the step, and the
 * action is committed (only through `confirmAndCommit`), closed or kept. The reply text goes
 * only into the caller's own history turn and to the judge. Then the model answers, told
 * what happened by an event line that carries no reply text. Task 11: a kept reply is
 * re-asked or gets the keypad prompt after the model's answer; a failed check gets the
 * keypad prompt at once, with no model round; the turn ends on the pending read-back.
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
	const check = await checkReply(core, heard, text, confidence, turn.signal);
	if (turn.interrupted) {
		// BR-1: the caller went on before this answer was acted on: nothing is decided by it.
		core.history.addEvent(EVENTS.unclear_reply(tool));
		return;
	}
	const step = stepForReply(check.verdict, {
		unclear_so_far: core.unclearReplies.get(heard.id) ?? 0,
		unclear_limit: core.services.config.limits.unclear_replies_before_keypad,
		failed: check.failed,
	});
	if (step.kind === "keep" && check.failed) {
		yield* replyNotChecked(core, turn, heard, check.via === "cap_reached");
		return;
	}
	if (step.kind === "commit") {
		const result = await core.deps.registry.confirmAndCommit(
			core.toolContext(),
			{ action_id: heard.id, source: "reply_check" },
		);
		// A confirmed number is never withdrawn (card_withdrawal.ts).
		if (result.status === "ok") core.proposals.delete(heard.id);
		core.ledger.addFromToolResult(result);
		yield* speakCommit(core, turn, result);
		// C3: the confirmed-state note goes before the outcome event, which stays the last line.
		if (result.status === "ok") await noteConfirmedState(core);
		core.history.addEvent(commitEvent(tool, result));
		await settleIfRefusedLapsed(core, heard, result);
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
		core.unclearReplies.set(
			heard.id,
			(core.unclearReplies.get(heard.id) ?? 0) + 1,
		);
		core.history.addEvent(EVENTS.unclear_reply(tool));
	}
	yield* modelTurn(core, turn);
	if (step.kind === "keep") yield* askAgain(core, turn, heard.id, step.then);
	yield* repeatPendingReadBack(core, turn);
}
