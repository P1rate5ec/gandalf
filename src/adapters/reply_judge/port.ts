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

/** The one failed judgement: unclear, failed, with its kind. */
export function failedJudgement(kind: ReplyJudgeFailure): ReplyJudgement {
	return { verdict: "unclear", failed: true, failure_kind: kind };
}
