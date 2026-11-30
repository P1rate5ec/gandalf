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
			usage?: {
				/** The whole prompt, cached and uncached together (ME-12). */
				input_tokens: number;
				output_tokens: number;
				/** Parts of input_tokens read from and written to the cache; absent: not reported. */
				cache_read_tokens?: number;
				cache_write_tokens?: number;
			};
			/** The response's own content, for the assistant message that records it (ME-7). */
			content?: ProviderTurnContent;
			/**
			 * Present (true) only when a server-side fallback model served the response, so a
			 * meter can price its attempts at the dearest model of the chain (MR-5).
			 */
			served_by_fallback?: true;
			/**
			 * MR2-1: the model that served, as the response names it (the message's own model, else
			 * the serving attempt's iterations entry, else the fallback block's target); only with
			 * served_by_fallback, and absent when the response names none.
			 */
			served_model?: string;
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
	/** Budget for the visible reply. The adapter adds its effort's reasoning allowance (ME-3, MR-9). */
	max_output_tokens: number;
}

/** How much the model may think, where the model supports the setting (ME-2). */
export const MODEL_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type ModelEffort = (typeof MODEL_EFFORTS)[number];

/**
 * Tokens added to a request's reply budget for the model's reasoning at the lowest effort, which
 * counts toward the provider's output limit (ME-3). A cap, not a target: unused allowance costs
 * nothing.
 */
export const REASONING_ALLOWANCE_TOKENS = 4096;

/**
 * The reasoning allowance per effort (MR-9), from the provider's reference (claude-api skill,
 * bundled copy 2.1.325):
 * - low: 4,096, unchanged (the reference's own low-effort example uses max_tokens 1,024; a phone
 *   reply is short);
 * - medium and high: 16,000, the max_tokens the reference's examples use at the default efforts
 *   (shared/message-threads.md, shared/model-migration.md);
 * - xhigh and max: 64,000, "the published starting point at xhigh or max effort"
 *   (shared/cost-optimization.md) and the Opus checklist's "set max_tokens >= 64000" at those
 *   levels (shared/model-migration.md). Above about 16,000 a request must stream; this adapter
 *   always streams.
 */
export const REASONING_ALLOWANCE_BY_EFFORT: Readonly<
	Record<ModelEffort, number>
> = {
	low: REASONING_ALLOWANCE_TOKENS,
	medium: 16_000,
	high: 16_000,
	xhigh: 64_000,
	max: 64_000,
};

/**
 * The output rate the provider's SDK assumes when it sizes a request's time
 * (@anthropic-ai/sdk calculateNonstreamingTimeout: 60 minutes per 128,000 max_tokens; the
 * reference: "TS scales the default up to 60 min for large max_tokens").
 */
export const SDK_ASSUMED_OUTPUT_TOKENS_PER_HOUR = 128_000;

/**
 * The shortest LLM_TIMEOUT_MS a receptionist effort above `high` is accepted with: the time the
 * SDK's own rate gives its 64,000-token reasoning allowance (64,000 x 3,600,000 / 128,000 =
 * 1,800,000 ms, 30 minutes). Below it the whole-call deadline would cut a turn that uses its
 * allowance; a phone turn (8,000 ms by default) cannot wait for one, so such an effort is for
 * runs that are not live calls.
 */
export const LONG_EFFORT_MIN_TIMEOUT_MS =
	(Math.max(
		REASONING_ALLOWANCE_BY_EFFORT.xhigh,
		REASONING_ALLOWANCE_BY_EFFORT.max,
	) *
		3_600_000) /
	SDK_ASSUMED_OUTPUT_TOKENS_PER_HOUR;

/** Why an effort above high is refused under a shorter LLM_TIMEOUT_MS (after "LLM_EFFORT"). */
export const LONG_EFFORT_TIMEOUT_MESSAGE = `above high (xhigh, max) needs LLM_TIMEOUT_MS of at least ${LONG_EFFORT_MIN_TIMEOUT_MS} ms: its 64,000-token reasoning allowance takes that long at the 128,000 output tokens an hour the provider's SDK assumes; a phone turn cannot wait for it`;

/** Whether an effort asks for more than `high`'s allowance (xhigh, max). */
export const isLongEffort = (effort: ModelEffort): boolean =>
	REASONING_ALLOWANCE_BY_EFFORT[effort] > REASONING_ALLOWANCE_BY_EFFORT.high;

/**
 * The output-token ceiling an adapter sends for a request: the reply budget plus the reasoning
 * allowance of its effort (default low, the configured default).
 */
export function requestTokenCeiling(
	request: LlmRequest,
	effort: ModelEffort = "low",
): number {
	return request.max_output_tokens + REASONING_ALLOWANCE_BY_EFFORT[effort];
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

/**
 * Why a response that arrived cannot be acted on (ME-4, ME-5, ME-8). The run-time list is the
 * source of the type, so the two cannot drift (sweep A round 1, G3).
 */
export const UNUSABLE_REASONS = [
	/** A stop other than a clean one (end_turn, tool_use), named by the provider. */
	"stop_max_tokens",
	"stop_refusal",
	"stop_pause_turn",
	"stop_sequence",
	"stop_context_window",
	"stop_unknown",
	"stop_missing",
	/** A tool block that is not well formed. */
	"tool_name_not_string",
	"tool_id_not_string",
	"tool_input_not_object",
	"tool_input_unparseable",
	"tool_block_unterminated",
	"tool_block_unknown",
	/** A stop for a tool block already closed, or a tool_use id already seen in the response (MR-2). */
	"tool_block_repeated",
	/** A server-side fallback began after a tool call had already been delivered. */
	"fallback_after_tool_call",
	/** The stream ended before the response did. */
	"stream_incomplete",
	/** The request would end with an assistant turn (a prefill) or start with one (ME-8). */
	"request_shape",
	/**
	 * A clean stop with nothing to say: no visible text and no tool call, and nothing yet said in
	 * the turn (MR-3). Decided by the dialogue loop, which alone knows what the turn has said.
	 */
	"empty_reply",
] as const;
export type UnusableReason = (typeof UNUSABLE_REASONS)[number];

/**
 * A refusal's policy category (ME-4). Anything not in the provider's published set is "other";
 * none given is null. The run-time list (null aside) is the source of the type (G3).
 */
export const REFUSAL_CATEGORIES = [
	"cyber",
	"bio",
	"frontier_llm",
	"reasoning_extraction",
	"general_harms",
	"other",
] as const;
export type RefusalCategory = (typeof REFUSAL_CATEGORIES)[number] | null;

const REASON_SET: ReadonlySet<unknown> = new Set(UNUSABLE_REASONS);
const CATEGORY_SET: ReadonlySet<unknown> = new Set(REFUSAL_CATEGORIES);

/**
 * G3: the value when it is exactly one of the reason words, else undefined. Exact membership in a
 * Set (never a property lookup), so `constructor`, `__proto__` and the like are not words.
 */
export function knownUnusableReason(
	value: unknown,
): UnusableReason | undefined {
	return REASON_SET.has(value) ? (value as UnusableReason) : undefined;
}

/** G3: the value when it is exactly one of the category words, else null (as no category). */
export function knownRefusalCategory(value: unknown): RefusalCategory {
	return CATEGORY_SET.has(value) ? (value as RefusalCategory) : null;
}

/**
 * A response that arrived but is not usable: nothing from it is acted on, no tool call
 * from it runs, and the caller of the adapter takes its controlled fallback. Kind
 * `invalid_response`. For a refusal only the category is kept, never content.
 */
export class LlmUnusableResponse extends LlmError {
	readonly reason: UnusableReason;
	readonly refusal_category: RefusalCategory | undefined;
	/**
	 * The billed usage the response reported before it ended (every attempt of a fallback chain,
	 * thinking included), when its end was read; undefined when the stream broke first (MR-5).
	 */
	readonly usage: { input_tokens: number; output_tokens: number } | undefined;
	/** A server-side fallback model ran for this response (MR-5). */
	readonly served_by_fallback: boolean;
	/** MR2-1: the model that served, when a fallback ran and the response names it. */
	readonly served_model: string | undefined;

	constructor(
		reason: UnusableReason,
		refusal_category?: RefusalCategory,
		read: {
			usage?: { input_tokens: number; output_tokens: number };
			served_by_fallback?: boolean;
			served_model?: string;
		} = {},
	) {
		super("invalid_response", `model response unusable (${reason})`);
		this.name = "LlmUnusableResponse";
		this.reason = reason;
		this.refusal_category = refusal_category;
		this.usage = read.usage;
		this.served_by_fallback = read.served_by_fallback ?? false;
		this.served_model = this.served_by_fallback ? read.served_model : undefined;
	}
}
