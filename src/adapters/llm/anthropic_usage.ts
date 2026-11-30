/**
 * Billed usage as the provider reports it, shared by the receptionist's adapter (streamed) and the
 * reply judge (one message) (ME-12, MR-5). Input counts cached and uncached tokens together;
 * output includes thinking. With server-side fallbacks `usage.iterations` holds one entry per
 * attempt, each billed; the top-level figures cover only the attempt that served.
 */

export type Usage = {
	input_tokens: number;
	output_tokens: number;
	/** Parts of input_tokens: read from the cache, and written to it. 0 when not named. */
	cache_read_tokens: number;
	cache_write_tokens: number;
};

export function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

/** The cache split of one usage record; an absent or null field is 0. */
export function cacheSplit(
	usage: unknown,
): Pick<Usage, "cache_read_tokens" | "cache_write_tokens"> {
	const u = record(usage);
	const count = (value: unknown): number => (isCount(value) ? value : 0);
	return {
		cache_read_tokens: count(u.cache_read_input_tokens),
		cache_write_tokens: count(u.cache_creation_input_tokens),
	};
}

/** Input tokens of one usage record, cache writes and reads included; undefined if unreadable. */
export function promptTokens(usage: unknown): number | undefined {
	const u = record(usage);
	if (!isCount(u.input_tokens)) return undefined;
	const split = cacheSplit(u);
	return u.input_tokens + split.cache_write_tokens + split.cache_read_tokens;
}

/**
 * The sum over `usage.iterations` (undefined when absent, empty or any entry unreadable),
 * whether any entry is a fallback attempt, and the model the last fallback entry names (the
 * attempt that served, MR2-1; undefined when it names none).
 */
export function iterationsUsage(iterations: unknown): {
	sum: Usage | undefined;
	fallback: boolean;
	served_model: string | undefined;
} {
	if (!Array.isArray(iterations) || iterations.length === 0)
		return { sum: undefined, fallback: false, served_model: undefined };
	const entries = iterations.map(record);
	const fallbacks = entries.filter((e) => e.type === "fallback_message");
	const fallback = fallbacks.length > 0;
	const named = fallbacks.at(-1)?.model;
	const served_model = typeof named === "string" ? named : undefined;
	const sum: Usage = {
		input_tokens: 0,
		output_tokens: 0,
		cache_read_tokens: 0,
		cache_write_tokens: 0,
	};
	for (const entry of entries) {
		const input = promptTokens(entry);
		if (input === undefined || !isCount(entry.output_tokens))
			return { sum: undefined, fallback, served_model };
		const split = cacheSplit(entry);
		sum.input_tokens += input;
		sum.output_tokens += entry.output_tokens;
		sum.cache_read_tokens += split.cache_read_tokens;
		sum.cache_write_tokens += split.cache_write_tokens;
	}
	return { sum, fallback, served_model };
}

/**
 * One complete response's billed usage: the iterations' sum where readable, else the top-level
 * figures; undefined when neither can be read.
 */
export function billedUsage(usage: unknown): {
	usage: Usage | undefined;
	served_by_fallback: boolean;
	served_model: string | undefined;
} {
	const u = record(usage);
	const { sum, fallback, served_model } = iterationsUsage(u.iterations);
	if (sum !== undefined)
		return { usage: sum, served_by_fallback: fallback, served_model };
	const input = promptTokens(u);
	return {
		usage:
			input !== undefined && isCount(u.output_tokens)
				? {
						input_tokens: input,
						output_tokens: u.output_tokens,
						...cacheSplit(u),
					}
				: undefined,
		served_by_fallback: fallback,
		served_model,
	};
}
