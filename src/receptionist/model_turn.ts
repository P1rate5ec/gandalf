import { upsertTaskForCall } from "../services/intake.js";
import { runModelTurn } from "./dialogue_loop.js";
import { enterLlmFallback, hangUp, SPOOL_REASON } from "./fallback_flow.js";
import { writeSpoolOnce } from "./finalize.js";
import { LINES } from "./lines.js";
import { notAnInquiry } from "./not_an_inquiry.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { OutputEvent } from "./types.js";

// Moved unchanged from input_handlers.ts (task 11), so confirmation_flow.ts and
// input_handlers.ts no longer import each other. input_handlers.ts re-exports modelTurn.

export function limitReached(core: SessionCore): boolean {
	const { limits } = core.services.config;
	return (
		core.callerInputs >= limits.max_turns ||
		// A text conversation has no line to hold; the turn and model-call limits still bound it.
		(!core.isText && core.elapsedCallMs() >= limits.max_call_minutes * 60_000)
	);
}

export async function callbackIfCaptured(
	core: SessionCore,
	why: string,
	always = false,
): Promise<void> {
	if ((!always && !core.substantiveSpeech) || core.mode === "spool") return;
	if (!always && notAnInquiry(core) !== undefined) return; // L-18
	await upsertTaskForCall(core.services, core.callId, {
		kind: "callback",
		title: `Callback: call closed (${why})`,
		body: "The call was closed before the caller's need was fully handled.",
		// F1: never the registry's "request did not go through" task, nor another writer's.
		match: "kind_and_title",
		actor: "system",
	});
}

/** R-17: a turn, duration, model-call or tool-call cap closes the call politely. */
export async function* closeForLimit(
	core: SessionCore,
	turn: TurnState,
	limit:
		| "turns_or_duration"
		| "model_calls"
		| "tool_calls" = "turns_or_duration",
): AsyncGenerator<OutputEvent> {
	yield* core.speakCode(turn, [LINES.limit_close]);
	await core.audit("limit_reached", {
		limit,
		caller_inputs: core.callerInputs,
		elapsed_ms: core.elapsedCallMs(),
		model_calls: core.modelCalls,
		tool_calls: core.toolCalls,
	});
	if (core.mode === "spool") await writeSpoolOnce(core, SPOOL_REASON);
	else
		await callbackIfCaptured(
			core,
			"limit reached",
			limit !== "turns_or_duration",
		);
	core.endReasonOverride = "limit_reached";
	hangUp(core, turn);
}

/**
 * SA-4: a turn whose input code handled, and in which the model was then asked, never ends with
 * nothing said: code says one fixed line, once, at the very end of the turn. Never outside
 * normal mode, after the call ended, after a hang-up or transfer, or when anything was said.
 */
export function* sayIfNothingSaid(
	core: SessionCore,
	turn: TurnState,
): Generator<OutputEvent> {
	if (
		!turn.modelAfterCode ||
		turn.saidSomething ||
		core.mode !== "normal" ||
		core.ended ||
		core.hungUp ||
		turn.interrupted ||
		core.awaitingTransfer ||
		turn.actions.some((a) => a.kind === "hangup" || a.kind === "transfer")
	)
		return;
	yield* core.speakCode(turn, [LINES.nothing_said]);
}

/** A model turn; a model failure switches the call to fallback mode (R-13). */
export async function* modelTurn(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent> {
	const outcome = yield* runModelTurn(core, turn);
	// EC-2: after the end no fallback and no limit close: the caller is gone.
	if (core.ended) return;
	if (outcome.kind === "interrupted") return;
	if (outcome.kind === "llm_failed") {
		core.modelFailures++;
		if (core.modelFailures > (core.deps.model_failures_tolerated ?? 0)) {
			yield* enterLlmFallback(core, turn, outcome);
			return;
		}
		core.deps.logger?.warn(
			{
				call_id: core.callId,
				event: "model_turn_lost",
				error_kind: outcome.error_kind,
			},
			"model failed one turn; the call stays with the model",
		);
		yield* core.speakCode(turn, [LINES.model_turn_lost]);
		return;
	}
	core.modelFailures = 0;
	if (outcome.kind === "limit_reached")
		yield* closeForLimit(core, turn, outcome.limit);
}
