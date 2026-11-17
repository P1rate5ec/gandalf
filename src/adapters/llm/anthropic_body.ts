/**
 * Request building for the Anthropic LlmClient adapter, split out of anthropic.ts (MR-10).
 *
 * The request (ME-1 to ME-3, ME-6, ME-8): no sampling parameter; thinking, effort and strict
 * tools per model (anthropic_models.ts); `max_tokens` from requestTokenCeiling at the configured
 * effort (MR-9); never
 * `tool_choice`, never an assistant prefill: a request whose first or last message would be the
 * assistant's is refused before it is sent.
 *
 * Reasoning blocks (ME-7): see `buildMessages`.
 */
import { createHash } from "node:crypto";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import type { AdapterLogger, ModelCapabilities } from "./anthropic_models.js";
import { asRecord, type Block, REASONING } from "./anthropic_reader.js";
import {
	type LlmMessage,
	type LlmRequest,
	LlmUnusableResponse,
	type ModelEffort,
	requestTokenCeiling,
} from "./port.js";

export const PROVIDER = "anthropic";
const CACHE = { type: "ephemeral" } as const;

/** What `done.content.data` holds for this adapter. */
export interface CapturedContent {
	blocks: Block[];
	/** sha256 of the model, system, tools and messages the response answered. */
	prefix: string;
	/**
	 * The request it answered was the backstop's resend, which carried no reasoning block (MR-6):
	 * every earlier message of the turn goes back without its reasoning too, as it was then.
	 */
	stripped?: true;
}

/** What the request depends on, fixed per client. */
export interface BodySettings {
	model: string;
	effort: ModelEffort;
	capabilities: ModelCapabilities;
	logger: AdapterLogger;
}

export interface BuiltBody {
	body: Record<string, unknown>;
	prefix: string;
	/** Built for the backstop's resend: no reasoning block anywhere (MR-6). */
	stripped: boolean;
	/** Reasoning blocks the messages carry (replayed within the turn). */
	reasoning: number;
}

export function buildBody(
	settings: BodySettings,
	request: LlmRequest,
	stripReasoning: boolean,
): BuiltBody {
	const caps = settings.capabilities;
	const tools = request.tools.map((tool, index, all) => ({
		name: tool.name,
		description: tool.description,
		input_schema: caps.structured_outputs
			? strictSchema(tool.input_schema)
			: structuredClone(tool.input_schema),
		...(caps.structured_outputs ? { strict: true } : {}),
		// One breakpoint on the last tool caches the whole tool list.
		...(index === all.length - 1 ? { cache_control: CACHE } : {}),
	}));
	const system = [{ type: "text", text: request.system, cache_control: CACHE }];
	const messages = buildMessages(
		settings,
		request.messages,
		system,
		tools,
		stripReasoning,
	);
	const body: Record<string, unknown> = {
		model: settings.model,
		max_tokens: requestTokenCeiling(request, settings.effort),
		system,
		messages: messages.params,
		...(tools.length > 0 ? { tools } : {}),
		...(caps.adaptive_thinking ? { thinking: { type: "adaptive" } } : {}),
		...(caps.effort ? { output_config: { effort: settings.effort } } : {}),
		stream: true,
	};
	return {
		body,
		stripped: stripReasoning,
		prefix: digest(settings.model, system, tools, messages.params),
		reasoning: messages.params
			.flatMap((m) => m.content)
			.filter((b) => REASONING.has(String(b.type))).length,
	};
}

/**
 * The provider's messages for a request, with in-turn reasoning blocks where still valid (ME-7).
 * Inside the same caller turn, an assistant message carrying this adapter's captured content is
 * sent back unchanged when the prefix still matches; from the first message whose prefix changed,
 * reasoning blocks are left out (a trailing run, which the reference says keeps the rest valid)
 * and a warning counts them. Assistant messages of earlier caller turns go back as spoken (text
 * and tool calls), never with reasoning.
 *
 * MR-4: the history's assistant text is exactly what was emitted. When it is not the text of the
 * captured content (the guard replaced a sentence, or text before a tool call was dropped), the
 * model would be told it said something the caller never heard: that message goes back in its
 * spoken form, and it is stale, so reasoning is left out from there on. Whitespace alone (the
 * sentence splitter's joins) is not a difference.
 *
 * MR-6: once the backstop resent a round without reasoning, the response to it is marked
 * `stripped`; every message before it goes back without reasoning, as in the request it answered,
 * so a later round does not send the refused blocks again.
 */
function buildMessages(
	settings: BodySettings,
	messages: readonly LlmMessage[],
	system: unknown,
	tools: unknown,
	stripReasoning: boolean,
): { params: { role: string; content: Block[] }[] } {
	const out: { role: string; content: Block[] }[] = [];
	const push = (role: "user" | "assistant", blocks: Block[]): void => {
		const last = out[out.length - 1];
		if (last !== undefined && last.role === role) last.content.push(...blocks);
		else if (blocks.length > 0) out.push({ role, content: [...blocks] });
	};
	let lastUser = -1;
	messages.forEach((m, i) => {
		if (m.role === "user") lastUser = i;
	});
	let stripUntil = -1;
	messages.forEach((m, i) => {
		if (
			i > lastUser &&
			m.role === "assistant" &&
			capturedOf(m.provider_content, m)?.stripped === true
		)
			stripUntil = i;
	});
	let stale = stripReasoning;
	let dropped = 0;
	const withoutReasoning = (blocks: Block[]): Block[] =>
		blocks.filter((b) => !REASONING.has(String(b.type)));
	messages.forEach((message, i) => {
		if (message.role === "user") {
			push("user", [{ type: "text", text: message.text }]);
			return;
		}
		if (message.role === "tool") {
			push("user", [
				{
					type: "tool_result",
					tool_use_id: message.tool_call_id,
					content: message.content,
					is_error: message.is_error,
				},
			]);
			return;
		}
		const captured =
			i > lastUser ? capturedOf(message.provider_content, message) : undefined;
		if (captured === undefined) {
			push("assistant", spokenBlocks(message));
			return;
		}
		if (!sameWords(capturedText(captured.blocks), message.text)) {
			stale = true;
			dropped +=
				captured.blocks.length - withoutReasoning(captured.blocks).length;
			push("assistant", spokenBlocks(message));
			return;
		}
		if (i < stripUntil) {
			push("assistant", structuredClone(withoutReasoning(captured.blocks)));
			return;
		}
		if (
			!stale &&
			captured.prefix !== digest(settings.model, system, tools, out)
		)
			stale = true;
		if (!stale) {
			push("assistant", structuredClone(captured.blocks));
			return;
		}
		const kept = withoutReasoning(captured.blocks);
		dropped += captured.blocks.length - kept.length;
		push("assistant", structuredClone(kept));
	});
	if (dropped > 0 && !stripReasoning)
		settings.logger.warn(
			{ event: "reasoning_blocks_not_replayed", blocks: dropped },
			"the conversation before these reasoning blocks changed; they were left out",
		);
	const first = out[0];
	const last = out[out.length - 1];
	// ME-8: no prefill, and the provider requires a user turn first.
	if (first?.role !== "user" || last?.role !== "user")
		throw new LlmUnusableResponse("request_shape");
	return { params: out };
}

/** The text a response's content holds, its text blocks joined. */
function capturedText(blocks: readonly Block[]): string {
	return blocks
		.filter((b) => b.type === "text")
		.map((b) => (typeof b.text === "string" ? b.text : ""))
		.join(" ");
}

/** Equal word for word, whitespace aside. */
function sameWords(a: string, b: string): boolean {
	const words = (t: string) => t.split(/\s+/).filter((w) => w !== "");
	const x = words(a);
	const y = words(b);
	return x.length === y.length && x.every((w, i) => w === y[i]);
}

/** An assistant message as spoken: its text and its tool calls, no reasoning. */
function spokenBlocks(
	message: Extract<LlmMessage, { role: "assistant" }>,
): Block[] {
	return [
		...(message.text === "" ? [] : [{ type: "text", text: message.text }]),
		...message.tool_calls.map((call) => ({
			type: "tool_use",
			id: call.id,
			name: call.name,
			input: call.arguments ?? {},
		})),
	];
}

const BLOCK_TYPES = new Set([
	"thinking",
	"redacted_thinking",
	"text",
	"tool_use",
	"fallback",
]);

/**
 * This adapter's own captured content, when the message's provider content is exactly that and
 * its tool_use blocks are the message's tool calls, in order.
 */
function capturedOf(
	content: Extract<LlmMessage, { role: "assistant" }>["provider_content"],
	message: Extract<LlmMessage, { role: "assistant" }>,
): CapturedContent | undefined {
	if (content?.provider !== PROVIDER) return undefined;
	const data = asRecord(content.data);
	if (typeof data.prefix !== "string" || !Array.isArray(data.blocks))
		return undefined;
	const blocks = data.blocks as unknown[];
	if (
		!blocks.every(
			(b) =>
				b !== null &&
				typeof b === "object" &&
				BLOCK_TYPES.has(String((b as Block).type)),
		)
	)
		return undefined;
	const ids = (blocks as Block[])
		.filter((b) => b.type === "tool_use")
		.map((b) => b.id);
	const calls = message.tool_calls.map((c) => c.id);
	if (ids.length !== calls.length || ids.some((id, i) => id !== calls[i]))
		return undefined;
	return {
		prefix: data.prefix,
		blocks: blocks as Block[],
		...(data.stripped === true ? { stripped: true as const } : {}),
	};
}

function digest(
	model: string,
	system: unknown,
	tools: unknown,
	messages: unknown,
): string {
	return createHash("sha256")
		.update(JSON.stringify([model, system, tools, messages]))
		.digest("hex");
}

/**
 * A tool schema the provider's strict mode accepts, through the installed SDK's own transform:
 * constraints strict mode does not support (pattern, lengths, bounds, most array constraints)
 * move into the description, every object is closed. The registry's own validation still
 * enforces them on the server side (ME-6). A schema the transform cannot handle fails closed.
 */
function strictSchema(
	schema: Record<string, unknown>,
): Record<string, unknown> {
	try {
		return transformJSONSchema(schema) as Record<string, unknown>;
	} catch {
		throw new LlmUnusableResponse("request_shape");
	}
}
