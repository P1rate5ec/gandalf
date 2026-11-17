/** Language-model port. No vendor imports here (CLAUDE.md invariant 5). */

/**
 * A response's own content as the provider produced it (reasoning blocks included), kept
 * only so the adapter that produced it can send it back unchanged inside the same caller
 * turn's tool loop (ME-7). Opaque to every other module: nothing outside the adapter reads
 * `data`, and no module stores it beyond the call's in-memory history.
 */
export interface ProviderTurnContent {
	readonly provider: string;
	readonly data: unknown;
}

export type LlmEvent =
	| { type: "text_delta"; text: string }
	| { type: "tool_call"; id: string; name: string; arguments: unknown }
	| {
			type: "done";
			/** `output_tokens` includes any reasoning (thinking) tokens: it is the provider's billed total. */
			usage?: { input_tokens: number; output_tokens: number };
			/** The response's own content, for the assistant message that records it (ME-7). */
			content?: ProviderTurnContent;
	  };

export interface LlmToolSpec {
	name: string;
	description: string;
	/** JSON Schema for the tool arguments. */
	input_schema: Record<string, unknown>;
}

export type LlmMessage =
	| { role: "user"; text: string }
	| {
			role: "assistant";
			text: string;
			tool_calls: { id: string; name: string; arguments: unknown }[];
			/** The response as produced (ME-7); only its own adapter reads it, and only within the turn. */
			provider_content?: ProviderTurnContent;
	  }
	| {
			role: "tool";
			tool_call_id: string;
			name: string;
			/** JSON text. */
			content: string;
			is_error: boolean;
	  };

/**
 * One model request. There is deliberately no sampling field (temperature, top_p, top_k):
 * the provider refuses all three on its current API version (D-025, ME-1).
 */
export interface LlmRequest {
	system: string;
	messages: LlmMessage[];
	tools: LlmToolSpec[];
	/** Budget for the visible reply. The adapter adds REASONING_ALLOWANCE_TOKENS for thinking (ME-3). */
	max_output_tokens: number;
}

/**
 * Tokens added to a request's reply budget for the model's reasoning, which counts toward
 * the provider's output limit (ME-3). A cap, not a target: unused allowance costs nothing.
 */
export const REASONING_ALLOWANCE_TOKENS = 4096;

/** The output-token ceiling an adapter sends for a request: the reply budget plus the reasoning allowance. */
export function requestTokenCeiling(request: LlmRequest): number {
	return request.max_output_tokens + REASONING_ALLOWANCE_TOKENS;
}

/** How much the model may think, where the model supports the setting (ME-2). */
export const MODEL_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type ModelEffort = (typeof MODEL_EFFORTS)[number];

export interface LlmClient {
	stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent>;
}

export type LlmErrorKind =
	| "timeout"
	| "rate_limit"
	| "unavailable"
	| "invalid_response"
	| "aborted";

/** Which provider failure it was (ME-9). A fixed word; never provider text. */
export type LlmFailureDetail =
	| "bad_request"
	| "authentication"
	| "permission"
	| "not_found"
	| "request_too_large"
	| "client_error"
	| "rate_limit"
	| "overloaded"
	| "server_error"
	| "stream_error"
	| "timeout"
	| "connection"
	| "malformed_data";

/**
 * Failure of a model call. The message is fixed text: never prompt text, provider text,
 * headers or keys. No provider error is attached as `cause` (ME-9); `detail` says which
 * failure it was.
 */
export class LlmError extends Error {
	readonly kind: LlmErrorKind;
	readonly detail: LlmFailureDetail | undefined;

	constructor(
		kind: LlmErrorKind,
		message: string,
		options?: { cause?: unknown; detail?: LlmFailureDetail },
	) {
		super(
			message,
			options?.cause === undefined ? undefined : { cause: options.cause },
		);
		this.name = "LlmError";
		this.kind = kind;
		this.detail = options?.detail;
	}
}

/** Why a response that arrived cannot be acted on (ME-4, ME-5, ME-8). */
export type UnusableReason =
	/** A stop other than a clean one (end_turn, tool_use), named by the provider. */
	| "stop_max_tokens"
	| "stop_refusal"
	| "stop_pause_turn"
	| "stop_sequence"
	| "stop_context_window"
	| "stop_unknown"
	| "stop_missing"
	/** A tool block that is not well formed. */
	| "tool_name_not_string"
	| "tool_id_not_string"
	| "tool_input_not_object"
	| "tool_input_unparseable"
	| "tool_block_unterminated"
	| "tool_block_unknown"
	/** A server-side fallback began after a tool call had already been delivered. */
	| "fallback_after_tool_call"
	/** The stream ended before the response did. */
	| "stream_incomplete"
	/** The request would end with an assistant turn (a prefill) or start with one (ME-8). */
	| "request_shape";

/** A refusal's policy category (ME-4). Anything not in the provider's published set is "other". */
export type RefusalCategory =
	| "cyber"
	| "bio"
	| "frontier_llm"
	| "reasoning_extraction"
	| "general_harms"
	| "other"
	| null;

/**
 * A response that arrived but is not usable: nothing from it is acted on, no tool call
 * from it runs, and the caller of the adapter takes its controlled fallback. Kind
 * `invalid_response`. For a refusal only the category is kept, never content.
 */
export class LlmUnusableResponse extends LlmError {
	readonly reason: UnusableReason;
	readonly refusal_category: RefusalCategory | undefined;

	constructor(reason: UnusableReason, refusal_category?: RefusalCategory) {
		super("invalid_response", `model response unusable (${reason})`);
		this.name = "LlmUnusableResponse";
		this.reason = reason;
		this.refusal_category = refusal_category;
	}
}
