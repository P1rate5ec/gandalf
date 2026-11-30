import {
	LlmError,
	type LlmMessage,
	type LlmToolSpec,
	type ProviderTurnContent,
} from "../adapters/llm/port.js";
import { pause, type TaskHost, throwIfHalted } from "./types.js";

export interface ModelTurn {
	readonly text: string;
	readonly calls: { id: string; name: string; arguments: unknown }[];
	readonly content?: ProviderTurnContent;
	/** The whole prompt, cached and uncached together: what the budgets count. */
	readonly input_tokens: number;
	readonly output_tokens: number;
	/** Parts of input_tokens read from and written to the cache; 0 when not reported. */
	readonly cache_read_tokens: number;
	readonly cache_write_tokens: number;
}

const RETRIES = 2;
const MAX_CALLS = 12;
const estimate = (value: unknown): number =>
	Math.ceil(JSON.stringify(value).length / 4);
const count = (value: unknown): number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: 0;

/** One whole model turn. Nothing of a turn that broke is used: it is asked again, twice. */
export async function modelTurn(
	host: TaskHost,
	request: {
		system: string;
		messages: LlmMessage[];
		tools: LlmToolSpec[];
	},
): Promise<ModelTurn> {
	for (let attempt = 0; ; attempt++) {
		throwIfHalted(host.signal);
		try {
			return await once(host, request);
		} catch (error) {
			throwIfHalted(host.signal);
			const retry =
				error instanceof LlmError &&
				["timeout", "rate_limit", "unavailable"].includes(error.kind);
			if (!retry || attempt >= RETRIES) throw error;
			await pause(500 * 4 ** attempt, host.signal);
		}
	}
}

async function once(
	host: TaskHost,
	request: { system: string; messages: LlmMessage[]; tools: LlmToolSpec[] },
): Promise<ModelTurn> {
	const timeout = AbortSignal.timeout(host.budgets.turn_ms);
	const signal = AbortSignal.any([host.signal, timeout]);
	let text = "";
	const calls: ModelTurn["calls"] = [];
	let content: ProviderTurnContent | undefined;
	let usage:
		| {
				input_tokens: number;
				output_tokens: number;
				cache_read_tokens?: number;
				cache_write_tokens?: number;
		  }
		| undefined;
	let done = false;
	try {
		for await (const event of host.llm.stream(
			{ ...request, max_output_tokens: host.budgets.turn_output_tokens },
			signal,
		)) {
			throwIfHalted(host.signal);
			if (event.type === "text_delta") text += event.text;
			else if (event.type === "tool_call")
				calls.push({
					id: event.id,
					name: event.name,
					arguments: event.arguments,
				});
			else {
				done = true;
				usage = event.usage;
				content = event.content;
			}
		}
	} catch (error) {
		if (timeout.aborted && !(error instanceof LlmError))
			throw new LlmError("timeout", "owner model turn timed out");
		throw error;
	}
	// A stream that ended early, or a turn with too many calls, is not acted on.
	if (!done) throw new LlmError("invalid_response", "owner model turn cut off");
	if (calls.length > MAX_CALLS)
		throw new LlmError("invalid_response", "too many tool calls in one turn");
	return {
		text,
		calls,
		...(content === undefined ? {} : { content }),
		// A provider that reports no usage is still counted.
		input_tokens: usage?.input_tokens ?? estimate(request.messages),
		output_tokens: usage?.output_tokens ?? estimate([text, calls]),
		cache_read_tokens: count(usage?.cache_read_tokens),
		cache_write_tokens: count(usage?.cache_write_tokens),
	};
}
