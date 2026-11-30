import type { TurnMetrics } from "./types.js";

/** Per-turn brain timings (R-22) on the injected monotonic clock. */
export class TurnTimer {
	private readonly startedAt: number;
	private ttft: number | null = null;
	private firstSentence: number | null = null;
	private requestStartedAt: number | null = null;
	private toolMs = 0;
	private llmCalls = 0;
	private readonly tokens = {
		input_tokens: 0,
		output_tokens: 0,
		cache_read_tokens: 0,
		cache_write_tokens: 0,
	};

	constructor(private readonly now: () => number) {
		this.startedAt = now();
	}

	llmRequestStarted(): void {
		this.llmCalls++;
		if (this.requestStartedAt === null) this.requestStartedAt = this.now();
	}

	/** First text delta or tool call of the turn's first model request. */
	llmFirstEvent(): void {
		if (this.ttft === null && this.requestStartedAt !== null) {
			this.ttft = this.now() - this.requestStartedAt;
		}
	}

	/** One response's usage. Only whole counts of zero or more are added: numbers, never text. */
	addUsage(usage: unknown): void {
		if (usage === null || typeof usage !== "object") return;
		const named = usage as Record<string, unknown>;
		for (const key of Object.keys(
			this.tokens,
		) as (keyof typeof this.tokens)[]) {
			const value = named[key];
			if (typeof value === "number" && Number.isInteger(value) && value >= 0)
				this.tokens[key] += value;
		}
	}

	sentenceEmitted(): void {
		if (this.firstSentence === null)
			this.firstSentence = this.now() - this.startedAt;
	}

	addToolMs(ms: number): void {
		this.toolMs += ms;
	}

	finish(): TurnMetrics {
		return {
			llm_ttft_ms: this.ttft,
			first_sentence_ms: this.firstSentence,
			tool_ms: this.toolMs,
			llm_calls: this.llmCalls,
			total_ms: this.now() - this.startedAt,
			...this.tokens,
		};
	}
}
