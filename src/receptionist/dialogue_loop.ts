import {
	knownRefusalCategory,
	knownUnusableReason,
	LlmError,
	type LlmErrorKind,
	LlmUnusableResponse,
	type ProviderTurnContent,
	type RefusalCategory,
	type UnusableReason,
} from "../adapters/llm/port.js";
import {
	guardSpokenClaims,
	SAFE_REPLACEMENT_LINE,
	SentenceSplitter,
} from "../domain/safety/index.js";
import { pendingActionOf } from "../services/pending_actions.js";
import type { ToolResult } from "../tools/registry.js";
import { acknowledged } from "./acknowledge.js";
import { untilCut } from "./cut_turn.js";
import { settleAfterEnd } from "./ended_turn.js";
import { LINES } from "./lines.js";
import { LookaheadEmitter } from "./lookahead.js";
import { classify } from "./model_failure.js";
import {
	executeToolCall,
	identicalCallKey,
	MAX_IDENTICAL_CALLS_PER_TURN,
	modelEventOf,
	recordedCall,
	refuseCall,
	type ToolCall,
	toolMessage,
} from "./model_tool_call.js";
import { buildSystemPrompt } from "./prompt.js";
import { guardCallerCardTexts } from "./provider_card_guard.js";
import { rememberToolSentence, repeatsToolSentence } from "./said_again.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { OutputEvent } from "./types.js";

/** Model rounds (one model call plus its tool calls) allowed in one caller turn. */
export const MAX_TOOL_ROUNDS = 6;
/** The spoken reply's budget; the adapter adds room for reasoning (ME-3). No sampling field (ME-1). */
const MAX_OUTPUT_TOKENS = 400;

export type LoopOutcome =
	| { kind: "completed" }
	/** Task 9: a proposal ended the turn on its read-back; callers treat it as completed. */
	| { kind: "awaiting_reply" }
	/** A transfer or end_call effect ended the turn. */
	| { kind: "terminal" }
	| {
			kind: "llm_failed";
			error_kind: LlmErrorKind;
			error_class: string;
			/** ME-4: why an arrived response was not used; fixed words, never content. */
			unusable_reason?: UnusableReason;
			/** ME-4: a refusal's category only. */
			refusal_category?: RefusalCategory;
	  }
	/** BR-1: the caller cut the turn. */
	| { kind: "interrupted" }
	/** R-17 extended (T-10): a per-call cap on model or tool calls was hit. */
	| { kind: "limit_reached"; limit: "model_calls" | "tool_calls" };

function modelCapReached(core: SessionCore): boolean {
	return (
		core.modelCalls >= core.services.config.limits.max_model_calls_per_call
	);
}

type Unusable = {
	unusable_reason?: UnusableReason;
	refusal_category?: RefusalCategory;
};

type Attempt =
	| {
			ok: true;
			text: string;
			tool_calls: ToolCall[];
			/** ME-7: the response's own content, for the assistant message that records it. */
			provider_content?: ProviderTurnContent;
	  }
	| ({
			ok: false;
			text: string;
			error_kind: LlmErrorKind;
			error_class: string;
	  } & Unusable);

/**
 * td-fix F-1: a sentence that only follows on from the one before it ("If so, I can set that
 * up."). After a blocked sentence it would dangle from the replacement line, so it is dropped.
 * Only these four openings: "If you're in danger, call 911." or "Otherwise, call 911." stand on
 * their own and are always said.
 */
const LEANS_ON_PREVIOUS = /^(?:if (?:so|yes|not)|in that case)\b/i;

/** Every sentence the model produces passes the spoken-claims guard before it is emitted (R-11). */
async function* emitGuarded(
	core: SessionCore,
	turn: TurnState,
	sentence: string,
	emitted: string[],
): AsyncGenerator<OutputEvent> {
	if (repeatsToolSentence(turn, sentence)) {
		await core.audit("repeated_tool_words_dropped", { count: 1 });
		return;
	}
	if (turn.afterBlocked && LEANS_ON_PREVIOUS.test(sentence.trim())) {
		await core.audit("dangling_after_block_dropped", { count: 1 });
		return;
	}
	const verdict = guardSpokenClaims(sentence, core.ledger);
	turn.afterBlocked = !verdict.ok;
	if (verdict.ok) {
		emitted.push(sentence);
		yield core.emit(turn, sentence);
		return;
	}
	await core.audit("guard_blocked", {
		violation_kinds: [...new Set(verdict.violations.map((v) => v.kind))],
		violation_count: verdict.violations.length,
		replaced: !turn.replaced,
	});
	if (turn.replaced) return;
	turn.replaced = true;
	emitted.push(SAFE_REPLACEMENT_LINE);
	yield core.emit(turn, SAFE_REPLACEMENT_LINE);
}

/**
 * ME-4: an unusable response's reason and, for a refusal, its category; nothing else. G3: each is
 * read once and kept only when it is one of the port's words: an outside reason is dropped (still
 * retried as any reason not ruled out) and an outside category is null.
 */
function unusableOf(error: unknown): Unusable {
	if (!(error instanceof LlmUnusableResponse)) return {};
	const reason = knownUnusableReason(error.reason);
	if (reason !== "stop_refusal")
		return reason === undefined ? {} : { unusable_reason: reason };
	const category = knownRefusalCategory(error.refusal_category);
	return { unusable_reason: reason, refusal_category: category };
}

/**
 * A second identical request cannot help: a refusal already went through the provider's own
 * fallback chain, a refused request shape is built the same way again (ME-4, ME-8), and a request
 * that ran out of max_tokens or of the context window would run out again (MR-9: the reference
 * treats a max_tokens stop as a failed attempt, not one to retry at the same cap).
 */
const NOT_RETRIED: ReadonlySet<UnusableReason | undefined> = new Set([
	"stop_refusal",
	"request_shape",
	"stop_max_tokens",
	"stop_context_window",
]);

function retryable(attempt: Attempt): boolean {
	return attempt.ok || !NOT_RETRIED.has(attempt.unusable_reason);
}

/**
 * MR-3 (as corrected in fix round 3): a clean response with no visible text and no tool call is
 * unusable (`empty_reply`, retried once like any other, then the controlled fallback) only when
 * both hold:
 * - the model is the sole responder to the caller's own words: the turn's model work began with
 *   the caller's words as the newest message (`soleResponder`, read once when the turn's model
 *   work starts). When code handled the input first and told the model so in an event (a reply
 *   to a read-back decided by code, a key press, "nothing was saved", a lapsed read-back, an
 *   unclear reply), code owns the turn's answer and either has spoken, will speak (a repeated
 *   or re-asked read-back) or has decided nothing needs saying; the model adding nothing is a
 *   normal end;
 * - nothing has been said in the turn yet (a code line, a tool's own words, or the model's in an
 *   earlier round).
 */
function emptyReply(
	attempt: Attempt,
	turn: TurnState,
	soleResponder: boolean,
): Attempt {
	if (
		!soleResponder ||
		!attempt.ok ||
		attempt.text !== "" ||
		attempt.tool_calls.length > 0 ||
		turn.saidSomething
	)
		return attempt;
	return {
		ok: false,
		text: "",
		error_kind: "invalid_response",
		error_class: "LlmUnusableResponse",
		unusable_reason: "empty_reply",
	};
}

async function* streamOnce(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent, Attempt> {
	const { deps } = core;
	core.modelCalls++;
	const request = {
		system: buildSystemPrompt(deps.services.config, {
			has_caller_id: core.callerId !== null,
			text: core.isText,
		}),
		messages: guardCallerCardTexts(core.history.snapshot()),
		tools: deps.registry.specs(),
		max_output_tokens: MAX_OUTPUT_TOKENS,
	};
	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort(new Error("llm timeout"));
	}, deps.llm_timeout_ms);
	const onCut = (): void => controller.abort(new Error("turn cut"));
	turn.signal?.addEventListener("abort", onCut, { once: true });
	// K-03: a sentence is released only once the next text shows no tool call follows it.
	const lookahead = new LookaheadEmitter();
	const emitted: string[] = [];
	const tool_calls: ToolCall[] = [];
	let provider_content: ProviderTurnContent | undefined;
	turn.timer.llmRequestStarted();
	try {
		for await (const event of untilCut(
			deps.llm.stream(request, controller.signal),
			turn.signal,
		)) {
			if (timedOut) throw new LlmError("timeout", "llm timeout");
			// G1: every field read once, here; everything after holds the locals only.
			const read = modelEventOf(event);
			if (read.kind === "text") {
				turn.timer.llmFirstEvent();
				for (const sentence of lookahead.text(read.text))
					yield* emitGuarded(core, turn, sentence, emitted);
			} else if (read.kind === "tool_call") {
				turn.timer.llmFirstEvent();
				lookahead.toolCall();
				tool_calls.push(read.call); // SA-5: names and ids are strings from here.
			} else {
				provider_content = read.content;
				turn.timer.addUsage(read.usage);
				break;
			}
		}
	} catch (error) {
		lookahead.abort();
		const failure = classify(error, timedOut);
		await auditDropped(core, lookahead.dropped);
		return {
			ok: false,
			text: emitted.join(" "),
			error_kind: failure.kind,
			error_class: failure.error_class,
			...unusableOf(error),
		};
	} finally {
		clearTimeout(timer);
		turn.signal?.removeEventListener("abort", onCut);
	}
	if (turn.interrupted) {
		lookahead.abort();
		await auditDropped(core, lookahead.dropped);
		return {
			ok: false,
			text: emitted.join(" "),
			error_kind: "aborted",
			error_class: "TurnCut",
		};
	}
	for (const sentence of lookahead.end())
		yield* emitGuarded(core, turn, sentence, emitted);
	await auditDropped(core, lookahead.dropped);
	return {
		ok: true,
		text: emitted.join(" "),
		tool_calls,
		...(provider_content === undefined ? {} : { provider_content }),
	};
}

/** K-03: dropped words are audited by count only, never by content. */
async function auditDropped(core: SessionCore, count: number): Promise<void> {
	if (count > 0) await core.audit("pre_tool_text_dropped", { count });
}

/**
 * K-02: a tool's words are built by code and spoken by the server, sentence by sentence,
 * unguarded. td-fix F-4: a sentence a tool's words already said in this turn is not said again
 * (a repeated search said "The next openings are ..." ten times). Returns what was said.
 */
function* speakToolWords(
	core: SessionCore,
	turn: TurnState,
	text: string,
): Generator<OutputEvent, string> {
	const splitter = new SentenceSplitter();
	const said: string[] = [];
	for (const sentence of [...splitter.push(text), ...splitter.flush()]) {
		const exact = sentence.replace(/\s+/g, " ").trim();
		if (turn.toolSaid.has(exact)) continue;
		turn.toolSaid.add(exact);
		rememberToolSentence(turn, sentence);
		said.push(sentence);
		yield core.emit(turn, sentence);
	}
	return said.join(" ");
}

/** td-fix F-4: the same call already ran as often as a turn allows; counts this run if not. */
function identicalCallCapped(turn: TurnState, call: ToolCall): boolean {
	const key = identicalCallKey(call);
	if (key === undefined) return false;
	const runs = turn.callsRun.get(key) ?? 0;
	if (runs >= MAX_IDENTICAL_CALLS_PER_TURN) return true;
	turn.callsRun.set(key, runs + 1);
	return false;
}

/** Applies a tool result's session effects; returns whether the turn must end now. */
function applyEffects(
	core: SessionCore,
	turn: TurnState,
	result: ToolResult,
): boolean {
	let terminal = false;
	for (const effect of result.effects ?? []) {
		if (effect.type === "mark_urgent") core.isUrgent = true;
		else if (effect.type === "caller_asked_for_human")
			core.callerAskedForHuman = true;
		else if (effect.type === "transfer") {
			turn.actions.push({ kind: "transfer", target_e164: effect.target_e164 });
			core.awaitingTransfer = true;
			terminal = true;
		} else if (effect.type === "end_call") {
			turn.actions.push({ kind: "hangup" });
			core.endReasonOverride ??= "assistant_hangup";
			if (effect.reason === "wrong_number" || effect.reason === "spam")
				core.endedAs = effect.reason;
			core.hungUp = true;
			terminal = true;
		}
	}
	return terminal;
}

/**
 * Task 9: the action a proposal result names, when it is the call's open (proposed,
 * unexpired) action; undefined for a stale result (fix round 1, J): a reused tool-call id
 * whose stored result names an action since superseded or resolved.
 */
async function openProposal(
	core: SessionCore,
	result: ToolResult,
): Promise<{ action_id: string; content: string } | undefined> {
	const id = result.data?.confirmation_id;
	if (typeof id !== "string") return undefined;
	const row = await pendingActionOf(core.services, core.callId);
	if (row?.id !== id) return undefined;
	const { toolName: tool, readBack: read_back, payload } = row;
	core.proposals.set(id, { tool, read_back, payload });
	return { action_id: id, content: row.readBack };
}

function rememberIds(core: SessionCore, result: ToolResult): void {
	const id = result.data?.product_request_id;
	if (typeof id === "string") core.productRequestIds.add(id);
}

/**
 * One caller turn handled by the model: stream, guard, run tools, repeat up to
 * MAX_TOOL_ROUNDS. A proposal ends the turn (Task 9): its read-back is the last thing said,
 * every later tool call is refused and no further model round runs. A failed model call is
 * retried once when nothing was emitted in that attempt; otherwise the caller of this loop
 * switches to fallback mode. When the turn's model work ends, however it ends, its provider
 * content leaves the history (MR-11).
 */
export async function* runModelTurn(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent, LoopOutcome> {
	const soleResponder = core.history.endsWithCallerWords();
	if (!soleResponder) turn.modelAfterCode = true;
	try {
		return yield* modelRounds(core, turn, soleResponder);
	} finally {
		core.history.closeTurn(turn.id);
	}
}

async function* modelRounds(
	core: SessionCore,
	turn: TurnState,
	soleResponder: boolean,
): AsyncGenerator<OutputEvent, LoopOutcome> {
	const { deps } = core;
	const limits = core.services.config.limits;
	for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
		if (core.ended) return { kind: "completed" };
		if (turn.interrupted) return { kind: "interrupted" };
		if (modelCapReached(core))
			return { kind: "limit_reached", limit: "model_calls" };
		let attempt = emptyReply(
			yield* round === 0
				? streamOnce(core, turn)
				: acknowledged(core, turn, streamOnce(core, turn)),
			turn,
			soleResponder,
		);
		// EC-2: a call that ended during the first attempt gets no retry.
		if (
			!attempt.ok &&
			attempt.text === "" &&
			retryable(attempt) &&
			!core.ended &&
			!turn.interrupted &&
			!modelCapReached(core)
		)
			attempt = emptyReply(yield* streamOnce(core, turn), turn, soleResponder);
		if (turn.interrupted) {
			// BR-1: what the model asked for is not run; the caller's next words are answered.
			core.history.addAssistant(turn.id, attempt.text);
			return { kind: "interrupted" };
		}
		if (!attempt.ok) {
			core.history.addAssistant(turn.id, attempt.text);
			return {
				kind: "llm_failed",
				error_kind: attempt.error_kind,
				error_class: attempt.error_class,
				...(attempt.unusable_reason === undefined
					? {}
					: { unusable_reason: attempt.unusable_reason }),
				...(attempt.unusable_reason === "stop_refusal"
					? { refusal_category: attempt.refusal_category ?? null }
					: {}),
			};
		}
		core.history.addAssistant(
			turn.id,
			attempt.text,
			attempt.tool_calls.map(recordedCall),
			attempt.provider_content,
		);
		// EC-2: the call ended while the model answered; nothing it returned is acted on.
		if (core.ended) return settleAfterEnd(core, attempt.tool_calls);
		if (attempt.tool_calls.length === 0) return { kind: "completed" };
		let terminal = false;
		for (const [i, call] of attempt.tool_calls.entries()) {
			if (core.ended) return settleAfterEnd(core, attempt.tool_calls.slice(i));
			if (turn.interrupted) {
				await refuseCall(core, call, "turn_interrupted");
				continue;
			}
			if (turn.proposed.length > 0) {
				await refuseCall(core, call, "one_proposal_per_turn");
				continue;
			}
			if (core.toolCalls >= limits.max_tool_calls_per_call)
				return { kind: "limit_reached", limit: "tool_calls" };
			if (identicalCallCapped(turn, call)) {
				await refuseCall(core, call, "repeated_call");
				continue;
			}
			core.toolCalls++;
			const started = deps.monotonic_ms();
			const result = await executeToolCall(core, call);
			turn.timer.addToolMs(deps.monotonic_ms() - started);
			const proposal =
				result.status === "needs_confirmation"
					? await openProposal(core, result)
					: undefined;
			let spokenNow = "";
			if (result.status === "needs_confirmation" && proposal === undefined) {
				await refuseCall(core, call, "proposal_not_open");
				continue;
			}
			core.ledger.addFromToolResult(result);
			rememberIds(core, result);
			if (proposal !== undefined) {
				// R2-W2-A2: the read-back is said as a prompt whose content is the stored one.
				turn.proposed.push(proposal.action_id);
				yield* core.emitPrompt(turn, {
					...proposal,
					text: result.speak ?? "",
					source: "tool",
				});
				spokenNow = result.speak ?? "";
			} else if (result.speak !== undefined)
				spokenNow = yield* speakToolWords(core, turn, result.speak);
			// The model sees all the tool's words (heard in this turn); the turn's spoken record
			// holds only what was said now, so an interruption is cut back on the right words.
			core.history.addTool(
				call.id,
				call.name,
				toolMessage(result),
				result.status === "error",
				spokenNow !== "" ? { turn_id: turn.id, text: spokenNow } : undefined,
			);
			if (applyEffects(core, turn, result)) terminal = true;
		}
		if (terminal) return { kind: "terminal" };
		if (turn.proposed.length > 0) return { kind: "awaiting_reply" };
	}
	await core.audit("tool_round_cap_reached", { rounds: MAX_TOOL_ROUNDS });
	yield* core.speakCode(turn, [LINES.tool_round_cap]);
	return { kind: "completed" };
}
