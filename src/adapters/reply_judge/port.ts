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

export interface ReplyJudge {
	/** Never throws: a failure, timeout or out-of-set answer returns { verdict: "unclear", failed: true }. */
	judge(
		input: { read_back: string; reply: string },
		signal: AbortSignal,
	): Promise<ReplyJudgement>;
}

/**
 * The reply check's output limit (ME-3). Thinking counts toward max_tokens on current models, so
 * the old limit of 5 left no room for any reasoning. 1024 is the reference's own example for a
 * one-word classification at low effort (claude-api skill, shared/model-migration.md, "Migrating
 * to Claude Haiku 5.5"); the verdict itself is a few tokens of JSON. A cap, not a target.
 */
export const REPLY_JUDGE_MAX_TOKENS = 1024;

/** The one failed judgement: unclear, failed, with its kind. */
export function failedJudgement(kind: ReplyJudgeFailure): ReplyJudgement {
	return { verdict: "unclear", failed: true, failure_kind: kind };
}
