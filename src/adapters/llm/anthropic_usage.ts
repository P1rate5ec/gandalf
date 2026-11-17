/**
 * Billed usage as the provider reports it, shared by the receptionist's adapter (streamed) and the
 * reply judge (one message) (ME-12, MR-5). Input counts cached and uncached tokens together;
 * output includes thinking. With server-side fallbacks `usage.iterations` holds one entry per
 * attempt, each billed; the top-level figures cover only the attempt that served.
 */

export type Usage = { input_tokens: number; output_tokens: number };

export function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

/** Input tokens of one usage record, cache writes and reads included; undefined if unreadable. */
export function promptTokens(usage: unknown): number | undefined {
	const u = record(usage);
	if (!isCount(u.input_tokens)) return undefined;
	return (
		u.input_tokens +
		(isCount(u.cache_creation_input_tokens)
			? u.cache_creation_input_tokens
			: 0) +
		(isCount(u.cache_read_input_tokens) ? u.cache_read_input_tokens : 0)
	);
}

/**
 * The sum over `usage.iterations` (undefined when absent, empty or any entry unreadable), and
 * whether any entry is a fallback attempt.
 */
export function iterationsUsage(iterations: unknown): {
	sum: Usage | undefined;
	fallback: boolean;
} {
	if (!Array.isArray(iterations) || iterations.length === 0)
		return { sum: undefined, fallback: false };
	const fallback = iterations.some(
		(e) => record(e).type === "fallback_message",
	);
	const sum: Usage = { input_tokens: 0, output_tokens: 0 };
	for (const raw of iterations) {
		const entry = record(raw);
		const input = promptTokens(entry);
		if (input === undefined || !isCount(entry.output_tokens))
			return { sum: undefined, fallback };
		sum.input_tokens += input;
		sum.output_tokens += entry.output_tokens;
	}
	return { sum, fallback };
}

/**
 * One complete response's billed usage: the iterations' sum where readable, else the top-level
 * figures; undefined when neither can be read.
 */
export function billedUsage(usage: unknown): {
	usage: Usage | undefined;
	served_by_fallback: boolean;
} {
	const u = record(usage);
	const { sum, fallback } = iterationsUsage(u.iterations);
	if (sum !== undefined) return { usage: sum, served_by_fallback: fallback };
	const input = promptTokens(u);
	return {
		usage:
			input !== undefined && isCount(u.output_tokens)
				? { input_tokens: input, output_tokens: u.output_tokens }
				: undefined,
		served_by_fallback: fallback,
	};
}
