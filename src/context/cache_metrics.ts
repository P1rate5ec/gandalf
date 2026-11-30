/**
 * How much of the prompt came from the provider's cache. `input_tokens` is the whole prompt,
 * cached and uncached together (ME-12); read and write are parts of it. Numbers only: a sample
 * holds nothing that was said or sent.
 */

export interface CacheSample {
	input_tokens: number;
	output_tokens: number;
	cache_read_tokens: number;
	cache_write_tokens: number;
}

export interface CacheSummary {
	turns: number;
	/** Over the turns that had a prompt; null when none had. */
	hit_rate_mean: number | null;
	/** Nearest rank, as the eval report's percentiles. */
	hit_rate_p50: number | null;
	/** Turns that had a prompt and read nothing of it from the cache. */
	cold_turns: number;
	read_tokens: number;
	write_tokens: number;
	uncached_tokens: number;
}

/** The share of the prompt read from the cache; null when there was no prompt. */
export function cacheHitRate(sample: CacheSample): number | null {
	return sample.input_tokens === 0
		? null
		: sample.cache_read_tokens / sample.input_tokens;
}

export function summarizeCache(samples: readonly CacheSample[]): CacheSummary {
	const rates = samples
		.map(cacheHitRate)
		.filter((rate): rate is number => rate !== null)
		.sort((a, b) => a - b);
	const sum = (of: (s: CacheSample) => number): number =>
		samples.reduce((total, s) => total + of(s), 0);
	return {
		turns: samples.length,
		hit_rate_mean:
			rates.length === 0
				? null
				: rates.reduce((total, rate) => total + rate, 0) / rates.length,
		hit_rate_p50: rates[Math.ceil(rates.length / 2) - 1] ?? null,
		cold_turns: rates.filter((rate) => rate === 0).length,
		read_tokens: sum((s) => s.cache_read_tokens),
		write_tokens: sum((s) => s.cache_write_tokens),
		uncached_tokens: sum(
			(s) => s.input_tokens - s.cache_read_tokens - s.cache_write_tokens,
		),
	};
}
