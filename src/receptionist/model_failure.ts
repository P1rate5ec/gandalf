import { LlmError, type LlmErrorKind } from "../adapters/llm/port.js";

/**
 * The kind and class of a failed model call, as the dialogue loop records it (moved unchanged out
 * of `dialogue_loop.ts` in sweep A round 1 to keep that file from growing). The class is the
 * error's name; the loop's own timer and an aborted call are a timeout.
 */
export function classify(
	error: unknown,
	timedOut: boolean,
): { kind: LlmErrorKind; error_class: string } {
	const error_class = error instanceof Error ? error.name : typeof error;
	if (timedOut) return { kind: "timeout", error_class };
	if (error instanceof LlmError)
		return {
			kind: error.kind === "aborted" ? "timeout" : error.kind,
			error_class,
		};
	// Fail closed: an unexpected adapter error is treated as an unusable response.
	return { kind: "invalid_response", error_class };
}
