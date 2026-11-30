import {
	type CacheSample,
	type CacheSummary,
	summarizeCache,
} from "../context/cache_metrics.js";

/**
 * A task's prompt-cache figures, from its stored steps: each `model` step keeps its turn's
 * token counts, numbers only. A step without them (written before they were kept, or erased by
 * retention) says nothing and is left out.
 */

const isCount = (value: unknown): boolean =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function sampleOf(result: unknown): CacheSample | undefined {
	const usage = (result as { usage?: unknown } | null | undefined)?.usage;
	if (usage === null || typeof usage !== "object") return undefined;
	const u = usage as Record<keyof CacheSample, unknown>;
	return isCount(u.input_tokens) &&
		isCount(u.output_tokens) &&
		isCount(u.cache_read_tokens) &&
		isCount(u.cache_write_tokens)
		? (usage as CacheSample)
		: undefined;
}

export function taskCacheSummary(
	steps: readonly { readonly kind: string; readonly result: unknown }[],
): CacheSummary {
	return summarizeCache(
		steps.flatMap((step) => {
			const sample = step.kind === "model" ? sampleOf(step.result) : undefined;
			return sample === undefined ? [] : [sample];
		}),
	);
}
