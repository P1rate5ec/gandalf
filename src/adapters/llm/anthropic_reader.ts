/**
 * The stream reader of the Anthropic LlmClient adapter, split out of anthropic.ts (MR-10).
 *
 * Reads one streamed response. Pure bookkeeping: yields live text, holds everything from the
 * first tool block on, and throws LlmUnusableResponse on any shape it must not act on (ME-4,
 * ME-5). It never sends anything and never logs.
 */
import { refusalCategoryOf } from "./anthropic_models.js";
import {
	cacheSplit,
	isCount,
	iterationsUsage,
	promptTokens,
	type Usage,
} from "./anthropic_usage.js";
import {
	type LlmEvent,
	LlmUnusableResponse,
	type RefusalCategory,
	type UnusableReason,
} from "./port.js";

export type Block = Record<string, unknown>;

export const REASONING: ReadonlySet<string> = new Set([
	"thinking",
	"redacted_thinking",
]);

/**
 * Reads one streamed response. Pure bookkeeping: yields live text, holds everything from the
 * first tool block on, and throws LlmUnusableResponse on any shape it must not act on.
 */
export class ResponseReader {
	readonly held: LlmEvent[] = [];
	finished = false;
	hasToolCall = false;
	servedByFallback = false;
	/** The model message_start names (the reference: the response's model is the serving one). */
	private messageModel: string | undefined;
	/** The target of the first fallback block. */
	private blockModel: string | undefined;
	/** The model the last fallback_message iterations entry names (the attempt that served). */
	private entryModel: string | undefined;
	private holding = false;
	private readonly blocks = new Map<number, Block & { open: boolean }>();
	private readonly order: number[] = [];
	private toolSeen = false;
	private stop: unknown;
	private stopSeen = false;
	private stopDetails: unknown;
	private readonly totals: Usage = {
		input_tokens: 0,
		output_tokens: 0,
		cache_read_tokens: 0,
		cache_write_tokens: 0,
	};
	private iterationTotals: Usage | undefined;
	/** The message's final usage (message_delta) was read: the bill is known (MR-5). */
	private finalUsage = false;
	private readonly toolIds = new Set<string>();

	/**
	 * MR2-1: the model that served, as the response names it: the message's own model (the
	 * reference reads "Served by" from it), else the serving attempt's iterations entry, else
	 * the fallback block's target.
	 */
	get servedModel(): string | undefined {
		return this.messageModel ?? this.entryModel ?? this.blockModel;
	}

	/** An unusable response, carrying the usage read when its end was reached (MR-5). */
	unusable(
		reason: UnusableReason,
		category?: RefusalCategory,
	): LlmUnusableResponse {
		// The bill only (what a meter charges): the cache split goes with a completed response.
		const { input_tokens, output_tokens } = this.usage();
		return new LlmUnusableResponse(reason, category, {
			...(this.finalUsage ? { usage: { input_tokens, output_tokens } } : {}),
			served_by_fallback: this.servedByFallback,
			...(this.servedByFallback && this.servedModel !== undefined
				? { served_model: this.servedModel }
				: {}),
		});
	}

	*read(raw: unknown): Generator<LlmEvent> {
		const event = asRecord(raw);
		switch (event.type) {
			case "message_start": {
				const message = asRecord(event.message);
				if (typeof message.model === "string")
					this.messageModel = message.model;
				this.applyUsage(asRecord(message.usage));
				return;
			}
			case "content_block_start":
				yield* this.start(event);
				return;
			case "content_block_delta":
				yield* this.delta(event);
				return;
			case "content_block_stop": {
				this.blockStop(event);
				return;
			}
			case "message_delta": {
				const delta = asRecord(event.delta);
				this.stopSeen = true;
				this.stop = delta.stop_reason;
				this.stopDetails = delta.stop_details;
				const usage = asRecord(event.usage);
				this.applyUsage(usage);
				this.applyIterations(usage.iterations);
				this.finalUsage =
					this.iterationTotals !== undefined || isCount(usage.output_tokens);
				return;
			}
			case "message_stop":
				this.end();
				return;
			default:
				return; // ping and event types this adapter does not use
		}
	}

	private *start(event: Block): Generator<LlmEvent> {
		const index = event.index;
		if (typeof index !== "number") throw this.unusable("stream_incomplete");
		const block = asRecord(event.content_block);
		const type = block.type;
		if (type === "tool_use") {
			if (typeof block.name !== "string")
				throw this.unusable("tool_name_not_string");
			if (typeof block.id !== "string")
				throw this.unusable("tool_id_not_string");
			// MR-2: one id is one call; a second block with it would run the tool twice.
			if (
				this.toolIds.has(block.id) ||
				this.blocks.get(index)?.type === "tool_use"
			)
				throw this.unusable("tool_block_repeated");
			this.toolIds.add(block.id);
			this.toolSeen = true;
			this.holding = true;
			this.open(index, { type, id: block.id, name: block.name, json: "" });
			return;
		}
		if (type === "fallback") {
			// The declined model's tool calls are not part of the conversation (the reference's
			// echo rule omits them); one may already be held, so the response is not used.
			if (this.toolSeen) throw this.unusable("fallback_after_tool_call");
			this.servedByFallback = true;
			const to = asRecord(block.to);
			if (typeof to.model === "string") this.blockModel ??= to.model;
			this.open(index, {
				type,
				from: block.from,
				to: block.to,
				trigger: block.trigger,
			});
			return;
		}
		if (type === "thinking") {
			this.open(index, {
				type,
				thinking: typeof block.thinking === "string" ? block.thinking : "",
				signature: typeof block.signature === "string" ? block.signature : "",
			});
			return;
		}
		if (type === "redacted_thinking") {
			this.open(index, { type, data: block.data });
			return;
		}
		if (type === "text") {
			this.open(index, { type, text: "" });
			const text = typeof block.text === "string" ? block.text : "";
			if (text !== "") yield* this.text(index, text);
			return;
		}
		// A block type this adapter does not know: never echoed, never acted on.
		this.open(index, { type: "unknown" });
	}

	private *delta(event: Block): Generator<LlmEvent> {
		const index = event.index;
		const delta = asRecord(event.delta);
		const block =
			typeof index === "number" ? this.blocks.get(index) : undefined;
		if (delta.type === "input_json_delta") {
			if (block === undefined || block.type !== "tool_use" || !block.open)
				throw this.unusable("tool_block_unknown");
			if (typeof delta.partial_json !== "string")
				throw this.unusable("tool_input_unparseable");
			block.json = `${String(block.json)}${delta.partial_json}`;
			return;
		}
		if (block === undefined || typeof index !== "number")
			throw this.unusable("stream_incomplete");
		if (delta.type === "text_delta" && block.type === "text") {
			if (typeof delta.text === "string" && delta.text !== "")
				yield* this.text(index, delta.text);
		} else if (delta.type === "thinking_delta" && block.type === "thinking") {
			if (typeof delta.thinking === "string")
				block.thinking = `${String(block.thinking)}${delta.thinking}`;
		} else if (delta.type === "signature_delta" && block.type === "thinking") {
			// A signature arrives whole: assigned, never appended.
			if (typeof delta.signature === "string")
				block.signature = delta.signature;
		}
	}

	/**
	 * MR-12 (a known limit, recorded): text before the first tool block is released here, as it
	 * arrives, before the stop reason is known. Live speech cannot wait for the end of the
	 * message; a later unclean stop (a refusal, max_tokens) makes the response unusable, but words
	 * already released may have been spoken. Nothing after the first tool block is released early.
	 */
	private *text(index: number, text: string): Generator<LlmEvent> {
		const block = this.blocks.get(index);
		if (block !== undefined) block.text = `${String(block.text)}${text}`;
		const event: LlmEvent = { type: "text_delta", text };
		if (this.holding) this.held.push(event);
		else yield event;
	}

	private blockStop(event: Block): void {
		const index = event.index;
		const block =
			typeof index === "number" ? this.blocks.get(index) : undefined;
		if (block === undefined) return;
		// MR-2: a second stop for a closed tool block would deliver its call twice.
		if (block.type === "tool_use" && !block.open)
			throw this.unusable("tool_block_repeated");
		block.open = false;
		if (block.type !== "tool_use") return;
		const json = String(block.json);
		let input: unknown;
		if (json === "") input = {};
		else {
			try {
				input = JSON.parse(json) as unknown;
			} catch {
				throw this.unusable("tool_input_unparseable");
			}
		}
		if (input === null || typeof input !== "object" || Array.isArray(input))
			throw this.unusable("tool_input_not_object");
		block.input = input;
		this.hasToolCall = true;
		this.held.push({
			type: "tool_call",
			id: String(block.id),
			name: String(block.name),
			arguments: input,
		});
	}

	private end(): void {
		for (const block of this.blocks.values())
			if (block.type === "tool_use" && block.open)
				throw this.unusable("tool_block_unterminated");
		const reason = unusableStop(this.stopSeen ? this.stop : null);
		if (reason !== undefined)
			throw this.unusable(
				reason,
				reason === "stop_refusal"
					? refusalCategoryOf(this.stopDetails)
					: undefined,
			);
		this.finished = true;
	}

	private open(index: number, block: Block): void {
		if (!this.blocks.has(index)) this.order.push(index);
		this.blocks.set(index, { ...block, open: true });
	}

	private applyUsage(usage: Block): void {
		if (isCount(usage.output_tokens))
			this.totals.output_tokens = usage.output_tokens;
		const input = promptTokens(usage);
		// The split goes with the input count it is part of: a record without one changes neither.
		if (input !== undefined)
			Object.assign(this.totals, cacheSplit(usage), { input_tokens: input });
	}

	/** Server-side fallbacks bill every attempt; top-level usage covers only the serving one (ME-12). */
	private applyIterations(iterations: unknown): void {
		const { sum, fallback, served_model } = iterationsUsage(iterations);
		if (fallback) this.servedByFallback = true;
		if (served_model !== undefined) this.entryModel = served_model;
		if (sum !== undefined) this.iterationTotals = sum;
	}

	usage(): Usage {
		return { ...(this.iterationTotals ?? this.totals) };
	}

	/**
	 * The response's content as it may be sent back: the reference's echo rule for server-side
	 * fallbacks leaves out reasoning blocks before the last fallback block and keeps the
	 * fallback block in place. Unknown block types are never echoed.
	 */
	echoBlocks(): Block[] {
		const blocks = this.order
			.map((i) => this.blocks.get(i))
			.filter((b): b is Block & { open: boolean } => b !== undefined)
			.filter((b) => b.type !== "unknown");
		const lastFallback = blocks.map((b) => b.type).lastIndexOf("fallback");
		return blocks
			.filter((b, i) => i >= lastFallback || !REASONING.has(String(b.type)))
			.map(toParam);
	}
}

function toParam(block: Block): Block {
	switch (block.type) {
		case "thinking":
			return {
				type: "thinking",
				thinking: block.thinking,
				signature: block.signature,
			};
		case "redacted_thinking":
			return { type: "redacted_thinking", data: block.data };
		case "text":
			return { type: "text", text: block.text };
		case "tool_use":
			return {
				type: "tool_use",
				id: block.id,
				name: block.name,
				input: block.input,
			};
		default:
			return {
				type: "fallback",
				from: block.from,
				to: block.to,
				trigger: block.trigger,
			};
	}
}

/** The reason a stop is not acted on, or undefined for a clean one (ME-4). */
function unusableStop(stop: unknown): UnusableReason | undefined {
	switch (stop) {
		case "end_turn":
		case "tool_use":
			return undefined;
		case "max_tokens":
			return "stop_max_tokens";
		case "refusal":
			return "stop_refusal";
		case "pause_turn":
			return "stop_pause_turn";
		case "stop_sequence":
			return "stop_sequence";
		case "model_context_window_exceeded":
			return "stop_context_window";
		case null:
		case undefined:
			return "stop_missing";
		default:
			return "stop_unknown";
	}
}

export function asRecord(value: unknown): Block {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Block)
		: {};
}
