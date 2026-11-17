/**
 * One structured-output request to Anthropic (Claude) for the evaluation harness's CALLER and
 * JUDGE roles, with bounded retries, a whole-response deadline per attempt, budget checks and
 * stop-reason handling. Used by ./caller.ts and ./judge.ts.
 *
 * NEVER YET RUN AGAINST THE REAL PROVIDER. No API key exists on this machine. Exercised only by
 * contract tests against a local fake server (tests/contract/eval_models/). Real-provider
 * behaviour (model ids, refusals, cache hits, latency, error bodies) is unverified.
 *
 * API facts relied on (claude-api skill, see docs/superpowers/specs/2026-11-15-eval-harness.md):
 * - no `temperature`, `top_p` or `top_k`: the installed SDK sends API version 2026-10-21, on
 *   which any of them is a 400 on every model;
 * - thinking `{type: "adaptive"}` with `output_config.effort`; `max_tokens` caps thinking and
 *   text together;
 * - structured output through `output_config.format` (JSON schema); a `refusal` or `max_tokens`
 *   stop can leave the text off-schema, so the stop reason is checked before the text is read;
 * - 408, 409, 429, 529 and 5xx are retryable, other 4xx are not; `retry-after` is honoured;
 * - a long answer (the judge: high effort, 16,000 tokens) is streamed and collected with
 *   `finalMessage()`, the skill's guidance for long outputs, so no HTTP timeout cuts it off.
 *
 * Every attempt asks the spend guard first. An HTTP error status is not billed; a timeout or a
 * dropped connection may have been processed, so it is charged at its worst case. A timeout is
 * never retried (each one could be charged again at the worst case). A usage with any count
 * that is not a finite, non-negative integer is reported as unknown (charged at the worst case).
 * Error messages are fixed text plus status, a checked error type and stop reason: never
 * prompt text, provider message bodies or the key, and the SDK error is not attached as a
 * cause. The key lives only in the SDK client, in a private class field.
 *
 * The API origin is always explicit: the provider's official origin unless the constructor is
 * given another (a test's fake server, or the owner's explicit `--base-url`). The environment's
 * ANTHROPIC_BASE_URL is never used: the key goes wherever the origin points.
 */
import Anthropic from "@anthropic-ai/sdk";
import {
	isReadableUsage,
	isTokenCount,
	type ModelUsage,
	type RequestEstimate,
	type SpendGuard,
	SpendRefused,
	type SpendRole,
} from "../../evals/ports.js";

/** The provider's official API origin, used unless an origin is given explicitly. */
export const ANTHROPIC_API_ORIGIN = "https://api.anthropic.com";

/** An error type or refusal category is copied only if it is plainly an identifier. */
const SAFE_TYPE = /^[a-z_]{1,64}$/;
export function safeType(value: unknown): string {
	return typeof value === "string" && SAFE_TYPE.test(value) ? value : "unknown";
}

export type EvalFailureKind =
	| "refusal"
	| "length"
	| "unexpected_stop"
	| "invalid_output"
	| "timeout"
	| "aborted"
	| "rate_limit"
	| "overloaded"
	| "unavailable"
	| "rejected"
	| "budget";

/** A failed caller or judge request. Its message names the role and the kind, nothing else. */
export class EvalModelError extends Error {
	readonly kind: EvalFailureKind;
	readonly role: SpendRole;
	constructor(role: SpendRole, kind: EvalFailureKind, detail: string) {
		super(`${role} model ${kind}: ${detail}`);
		this.name = "EvalModelError";
		this.kind = kind;
		this.role = role;
	}
}

export interface EvalRequesterOptions {
	apiKey: string;
	/** Deadline of one attempt, the whole response included (streamed or not). */
	timeoutMs: number;
	/** Retries after the first attempt (default 3). */
	maxRetries?: number;
	/** First backoff (default 1000 ms), doubled each retry up to `retryMaxMs` (default 20000). */
	retryBaseMs?: number;
	retryMaxMs?: number;
	/** The API origin (default: the provider's official origin; never ANTHROPIC_BASE_URL). */
	baseURL?: string;
	/** Stream the response and collect the final message (long answers: the judge). */
	stream?: boolean;
	/** Injected waiting (tests); rejects when the signal aborts. */
	sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export const DEFAULT_MAX_RETRIES = 3;
const RETRY_AFTER_CAP_MS = 60_000;

export type MessageBody = Anthropic.Messages.MessageCreateParamsNonStreaming;

/**
 * The worst-case prompt size of a request body: the UTF-8 byte length of the serialised body
 * (no token is shorter than one byte, so this bounds CJK, emoji and any other token-dense text,
 * which a characters-based rule does not) plus room for the provider's own scaffolding.
 */
export function utf8Bytes(value: unknown): number {
	return Buffer.byteLength(JSON.stringify(value), "utf8");
}

export function estimateInputTokens(body: unknown): number {
	return utf8Bytes(body) + 1000;
}

export function estimateOf(body: MessageBody): RequestEstimate {
	return {
		model: body.model,
		max_input_tokens: estimateInputTokens(body),
		max_output_tokens: body.max_tokens,
	};
}

/** The total time a role's call may take: every attempt plus the backoff between them (a timeout ends the call; other failures may be retried). */
export function overallDeadlineMs(options: EvalRequesterOptions): number {
	const retries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
	const base = options.retryBaseMs ?? 1000;
	const max = options.retryMaxMs ?? 20_000;
	let waits = 0;
	for (let i = 0; i < retries; i++)
		waits += Math.max(Math.min(max, base * 2 ** i), RETRY_AFTER_CAP_MS);
	return options.timeoutMs * (retries + 1) + waits;
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error("aborted"));
			return;
		}
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = (): void => {
			clearTimeout(timer);
			reject(new Error("aborted"));
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

const NORMAL_STOPS: ReadonlySet<string> = new Set([
	"end_turn",
	"stop_sequence",
]);

type Attempt =
	| { ok: true; message: Anthropic.Messages.Message }
	| {
			ok: false;
			error: EvalModelError;
			retryable: boolean;
			retryAfterMs?: number;
	  };

export class AnthropicEvalRequester {
	/** Private class field: holds the key, invisible to util.inspect and JSON. */
	readonly #client: Anthropic;
	readonly #timeoutMs: number;
	readonly #maxRetries: number;
	readonly #retryBaseMs: number;
	readonly #retryMaxMs: number;
	readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>;
	readonly #stream: boolean;

	constructor(options: EvalRequesterOptions) {
		this.#stream = options.stream ?? false;
		this.#timeoutMs = options.timeoutMs;
		this.#maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
		this.#retryBaseMs = options.retryBaseMs ?? 1000;
		this.#retryMaxMs = options.retryMaxMs ?? 20_000;
		this.#sleep = options.sleep ?? defaultSleep;
		this.#client = new Anthropic({
			apiKey: options.apiKey,
			// Only the configured key: no token or profile from elsewhere in the environment.
			authToken: null,
			timeout: options.timeoutMs,
			// Retries are ours: each attempt must pass the budget check and be accounted.
			maxRetries: 0,
			// The SDK's own logging is off (as in the receptionist's adapters): with ANTHROPIC_LOG set
			// it would print each request body and response to the console.
			logLevel: "off",
			// Always explicit, so the SDK never falls back to ANTHROPIC_BASE_URL.
			baseURL: options.baseURL ?? ANTHROPIC_API_ORIGIN,
		});
	}

	/** The origin requests (and the key) go to. */
	get origin(): string {
		return new URL(this.#client.baseURL).origin;
	}

	toJSON(): { provider: "anthropic" } {
		return { provider: "anthropic" };
	}

	/**
	 * Send `body`; return the text of its text blocks once the response ended normally.
	 * Throws EvalModelError for every other outcome.
	 */
	async send(
		role: SpendRole,
		body: MessageBody,
		spend: SpendGuard,
		signal: AbortSignal,
	): Promise<string> {
		const estimate = estimateOf(body);
		for (let attempt = 0; ; attempt++) {
			if (signal.aborted)
				throw new EvalModelError(role, "aborted", "the call was cancelled");
			try {
				spend.beforeRequest(role, estimate);
			} catch (error) {
				if (error instanceof SpendRefused)
					throw new EvalModelError(role, "budget", error.message);
				// An unpriced model: refuse rather than send free.
				throw new EvalModelError(
					role,
					"budget",
					error instanceof Error ? error.message : "no price",
				);
			}
			const result = await this.#attempt(role, body, estimate, spend, signal);
			if (result.ok) return textOf(role, result.message);
			if (!result.retryable || attempt >= this.#maxRetries) throw result.error;
			const backoff = Math.min(
				this.#retryMaxMs,
				this.#retryBaseMs * 2 ** attempt,
			);
			const wait = Math.max(backoff, result.retryAfterMs ?? 0);
			try {
				await this.#sleep(wait, signal);
			} catch {
				throw new EvalModelError(role, "aborted", "the call was cancelled");
			}
		}
	}

	async #attempt(
		role: SpendRole,
		body: MessageBody,
		estimate: RequestEstimate,
		spend: SpendGuard,
		signal: AbortSignal,
	): Promise<Attempt> {
		const deadline = new AbortController();
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			deadline.abort();
		}, this.#timeoutMs);
		const combined = AbortSignal.any([signal, deadline.signal]);
		try {
			const requestOptions = {
				signal: combined,
				timeout: this.#timeoutMs,
				maxRetries: 0,
			};
			const message: Anthropic.Messages.Message = this.#stream
				? await this.#client.messages
						.stream(body, requestOptions)
						.finalMessage()
				: await this.#client.messages.create(body, requestOptions);
			const usage = usageOf(body.model, message);
			spend.afterRequest(
				role,
				usage === undefined
					? { kind: "unknown", estimate }
					: { kind: "usage", usage },
			);
			return { ok: true, message };
		} catch (error) {
			return this.#failure(role, error, estimate, spend, signal, timedOut);
		} finally {
			clearTimeout(timer);
		}
	}

	#failure(
		role: SpendRole,
		error: unknown,
		estimate: RequestEstimate,
		spend: SpendGuard,
		signal: AbortSignal,
		timedOut: boolean,
	): Attempt {
		const unknown = (): void =>
			spend.afterRequest(role, { kind: "unknown", estimate });
		if (signal.aborted) {
			unknown();
			return {
				ok: false,
				retryable: false,
				error: new EvalModelError(role, "aborted", "the call was cancelled"),
			};
		}
		if (timedOut || error instanceof Anthropic.APIConnectionTimeoutError) {
			unknown();
			return {
				ok: false,
				// Never retried: it may have been processed, and each retry could be charged again.
				retryable: false,
				error: new EvalModelError(
					role,
					"timeout",
					`no complete answer within ${this.#timeoutMs} ms`,
				),
			};
		}
		if (error instanceof Anthropic.APIConnectionError) {
			unknown();
			return {
				ok: false,
				retryable: true,
				error: new EvalModelError(
					role,
					"unavailable",
					"the connection to the provider failed",
				),
			};
		}
		if (error instanceof Anthropic.APIError && error.status !== undefined) {
			spend.afterRequest(role, { kind: "not_billed" });
			const status = error.status;
			// Only a plain identifier from the error body; nothing else from it is ever copied.
			const type = safeType(error.type);
			const where = `HTTP ${status} ${type}`;
			const retryAfterMs = retryAfter(error.headers);
			const withWait = retryAfterMs === undefined ? {} : { retryAfterMs };
			if (status === 429)
				return {
					ok: false,
					retryable: true,
					...withWait,
					error: new EvalModelError(role, "rate_limit", where),
				};
			if (status === 529 || type === "overloaded_error")
				return {
					ok: false,
					retryable: true,
					...withWait,
					error: new EvalModelError(role, "overloaded", where),
				};
			if (status >= 500 || status === 408 || status === 409)
				return {
					ok: false,
					retryable: true,
					...withWait,
					error: new EvalModelError(role, "unavailable", where),
				};
			return {
				ok: false,
				retryable: false,
				error: new EvalModelError(role, "rejected", where),
			};
		}
		unknown();
		// An error event inside a stream (no HTTP status): overloaded is worth another attempt.
		const streamType =
			error instanceof Anthropic.APIError ? safeType(error.type) : "unknown";
		if (streamType === "overloaded_error")
			return {
				ok: false,
				retryable: true,
				error: new EvalModelError(
					role,
					"overloaded",
					"the stream ended with overloaded_error",
				),
			};
		return {
			ok: false,
			retryable: false,
			error: new EvalModelError(
				role,
				"unavailable",
				"the provider's answer could not be read",
			),
		};
	}
}

/**
 * The response's usage, or undefined when any count is not a finite, non-negative integer (the
 * request is then charged at its worst case). A null cache count means "not applicable": 0.
 */
function usageOf(
	model: string,
	message: Anthropic.Messages.Message,
): ModelUsage | undefined {
	const u = (message.usage ?? {}) as Partial<Anthropic.Messages.Usage>;
	const cache = (value: unknown): unknown => (value === null ? 0 : value);
	const usage = {
		model,
		input_tokens: u.input_tokens,
		output_tokens: u.output_tokens,
		cache_creation_input_tokens: cache(u.cache_creation_input_tokens),
		cache_read_input_tokens: cache(u.cache_read_input_tokens),
	};
	return isReadableUsage(usage) ? (usage as ModelUsage) : undefined;
}

/** Seconds (or an HTTP date) from `retry-after`, capped; undefined when absent or unreadable. */
function retryAfter(headers: Headers | undefined): number | undefined {
	const value = headers?.get("retry-after");
	if (value === null || value === undefined) return undefined;
	const seconds = Number(value);
	const ms = Number.isFinite(seconds)
		? seconds * 1000
		: Date.parse(value) - Date.now();
	if (!Number.isFinite(ms) || ms < 0) return undefined;
	return Math.min(ms, RETRY_AFTER_CAP_MS);
}

/** The response's text once it ended normally; every other stop is its own failure. */
function textOf(role: SpendRole, message: Anthropic.Messages.Message): string {
	const stop = message.stop_reason;
	if (stop === "refusal") {
		const category = (
			message.stop_details as { category?: unknown } | null | undefined
		)?.category;
		throw new EvalModelError(
			role,
			"refusal",
			`the provider declined (stop_reason refusal, category ${category === undefined || category === null ? "none" : safeType(category)})`,
		);
	}
	if (stop === "max_tokens" || stop === "model_context_window_exceeded")
		throw new EvalModelError(
			role,
			"length",
			`the answer was cut off (stop_reason ${stop}, max_tokens ${isTokenCount(message.usage?.output_tokens) ? message.usage.output_tokens : "unknown"} used)`,
		);
	if (stop === null || !NORMAL_STOPS.has(stop))
		throw new EvalModelError(
			role,
			"unexpected_stop",
			`stop_reason ${stop === null ? "null" : safeType(stop)} is not a finished answer`,
		);
	const texts = message.content.filter(
		(b): b is Anthropic.Messages.TextBlock => b.type === "text",
	);
	if (texts.length !== 1)
		throw new EvalModelError(
			role,
			"invalid_output",
			`expected one text block, got ${texts.length}`,
		);
	return (texts[0] as Anthropic.Messages.TextBlock).text;
}
