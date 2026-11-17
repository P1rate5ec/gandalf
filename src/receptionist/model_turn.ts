import { upsertTaskForCall } from "../services/intake.js";
import { runModelTurn } from "./dialogue_loop.js";
import { enterLlmFallback, hangUp, SPOOL_REASON } from "./fallback_flow.js";
import { writeSpoolOnce } from "./finalize.js";
import { LINES } from "./lines.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { OutputEvent } from "./types.js";

// Moved unchanged from input_handlers.ts (task 11), so confirmation_flow.ts and
// input_handlers.ts no longer import each other. input_handlers.ts re-exports modelTurn.

export function limitReached(core: SessionCore): boolean {
	const { limits } = core.services.config;
	return (
		core.callerInputs >= limits.max_turns ||
		core.elapsedCallMs() >= limits.max_call_minutes * 60_000
	);
}

export async function callbackIfCaptured(
	core: SessionCore,
	why: string,
	always = false,
): Promise<void> {
	if ((!always && !core.substantiveSpeech) || core.mode === "spool") return;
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

/** A model turn; a model failure switches the call to fallback mode (R-13). */
export async function* modelTurn(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent> {
	const outcome = yield* runModelTurn(core, turn);
	// EC-2: after the end no fallback and no limit close: the caller is gone.
	if (core.ended) return;
	if (outcome.kind === "llm_failed")
		yield* enterLlmFallback(core, turn, outcome);
	else if (outcome.kind === "limit_reached")
		yield* closeForLimit(core, turn, outcome.limit);
}
