/**
 * Reply-judge port (K-04). A narrow model call that sees only a read-back and the
 * caller's one reply, has no tools, and answers one of four verdicts. No vendor
 * imports here (CLAUDE.md invariant 5).
 */
import type { ReplyVerdict } from "../../domain/confirmation/index.js";

export type { ReplyVerdict } from "../../domain/confirmation/index.js";

/** Why a judgement failed. A fixed word: never request, reply or provider text. */
export type ReplyJudgeFailure =
	| "timeout"
	| "aborted"
	| "provider_error"
	| "bad_answer";

export interface ReplyJudgement {
	verdict: ReplyVerdict;
	/** provider failure, timeout or out-of-set answer */
	failed: boolean;
	/** set exactly when failed; never text */
	failure_kind?: ReplyJudgeFailure;
}

/** What one reply check was billed (MR-5): every attempt of a fallback chain, thinking included. */
export interface ReplyJudgeUsage {
	/** Cached and uncached together. */
	input_tokens: number;
	output_tokens: number;
	/** A server-side fallback model ran for it. */
	served_by_fallback: boolean;
	/**
	 * MR2-1: the model that served, when a fallback ran and the response names it (the
	 * response's own model, else the serving attempt's iterations entry).
	 */
	served_model?: string;
}

/** Told what a check was billed, when a response arrived (the live run's meter). */
export interface ReplyJudgeObserver {
	usage(usage: ReplyJudgeUsage): void;
}

export interface ReplyJudge {
	/**
	 * Never throws: a failure, timeout or out-of-set answer returns { verdict: "unclear", failed: true }.
	 * An observer, when given, is told the billed usage of any response that arrived.
	 */
	judge(
		input: { read_back: string; reply: string },
		signal: AbortSignal,
		observer?: ReplyJudgeObserver,
	): Promise<ReplyJudgement>;
}

/**
 * The reply check's output limit (ME-3). Thinking counts toward max_tokens on current models, so
 * the old limit of 5 left no room for any reasoning. 1024 is the reference's own example for a
 * one-word classification at low effort (claude-api skill, shared/model-migration.md, "Migrating
 * to Claude Haiku 5.5"); the verdict itself is a few tokens of JSON. A cap, not a target.
 */
export const REPLY_JUDGE_MAX_TOKENS = 1024;

/**
 * The reply judge is a different, faster model than the dialogue model (Haiku for
 * the hosted path). Used when REPLY_JUDGE_MODEL is unset and the provider is Anthropic.
 */
export const DEFAULT_REPLY_JUDGE_MODEL = "claude-haiku-5-5";

/** Local OpenAI-compatible judge when REPLY_JUDGE_MODEL is unset. */
export const DEFAULT_LOCAL_JUDGE_MODEL = "local-judge";

/**
 * The reply check's efforts (MR-9). It is one non-streamed request, and the reference says a
 * request above about 16,000 output tokens must stream (shared/model-migration.md); xhigh and max
 * want 64,000, so they are refused for the reply check at configuration load.
 */
export const REPLY_JUDGE_EFFORTS = ["low", "medium", "high"] as const;
export type ReplyJudgeEffort = (typeof REPLY_JUDGE_EFFORTS)[number];

/**
 * max_tokens per reply-check effort (MR-9): low keeps REPLY_JUDGE_MAX_TOKENS; medium and high
 * take 16,000, the reference examples' max_tokens at the default efforts and the most a
 * non-streamed request should ask for.
 */
export const REPLY_JUDGE_MAX_TOKENS_BY_EFFORT: Readonly<
	Record<ReplyJudgeEffort, number>
> = { low: REPLY_JUDGE_MAX_TOKENS, medium: 16_000, high: 16_000 };

export function isReplyJudgeEffort(value: unknown): value is ReplyJudgeEffort {
	return (REPLY_JUDGE_EFFORTS as readonly unknown[]).includes(value);
}

/** The one failed judgement: unclear, failed, with its kind. */
export function failedJudgement(kind: ReplyJudgeFailure): ReplyJudgement {
	return { verdict: "unclear", failed: true, failure_kind: kind };
}
