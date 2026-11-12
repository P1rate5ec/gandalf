/** Language-model port. No vendor imports here (CLAUDE.md invariant 5). */

export type LlmEvent =
	| { type: "text_delta"; text: string }
	| { type: "tool_call"; id: string; name: string; arguments: unknown }
	| {
			type: "done";
			usage?: { input_tokens: number; output_tokens: number };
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
	  }
	| {
			role: "tool";
			tool_call_id: string;
			name: string;
			/** JSON text. */
			content: string;
			is_error: boolean;
	  };

export interface LlmRequest {
	system: string;
	messages: LlmMessage[];
	tools: LlmToolSpec[];
	max_output_tokens: number;
	temperature?: number;
}

export interface LlmClient {
	stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent>;
}

export type LlmErrorKind =
	| "timeout"
	| "rate_limit"
	| "unavailable"
	| "invalid_response"
	| "aborted";

/**
 * Failure of a model call. The message must never contain prompt text or keys;
 * the underlying error is preserved in `cause`.
 */
export class LlmError extends Error {
	readonly kind: LlmErrorKind;

	constructor(
		kind: LlmErrorKind,
		message: string,
		options?: { cause?: unknown },
	) {
		super(message, options);
		this.name = "LlmError";
		this.kind = kind;
	}
}
