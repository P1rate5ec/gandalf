import type { RequestShape, SpendRole } from "../../evals/ports.js";
import { estimateInputTokens, type MessageBody } from "./anthropic_request.js";

/**
 * Names and sizes of a request body, for `--live --dry-run`: no content and no key. `streamed`
 * adds the `stream` parameter the SDK sets when the request is streamed (the judge).
 */
export function shapeOf(
	role: SpendRole,
	body: MessageBody,
	streamed = false,
): RequestShape {
	const system = Array.isArray(body.system) ? body.system : [];
	const blocks = [
		...system,
		...body.messages.flatMap((m) =>
			Array.isArray(m.content) ? m.content : [],
		),
	];
	const breakpoints = blocks.filter(
		(b) => (b as { cache_control?: unknown }).cache_control !== undefined,
	).length;
	return {
		role,
		model: body.model,
		parameters: [...Object.keys(body), ...(streamed ? ["stream"] : [])].sort(),
		max_tokens: body.max_tokens,
		thinking: body.thinking?.type ?? "omitted",
		effort: body.output_config?.effort ?? "omitted",
		output_format: body.output_config?.format?.type ?? "none",
		system_blocks:
			typeof body.system === "string" ? 1 : (body.system?.length ?? 0),
		cache_breakpoints: breakpoints,
		messages: body.messages.length,
		max_input_tokens: estimateInputTokens(body),
	};
}
