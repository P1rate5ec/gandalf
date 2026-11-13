/**
 * Reply-judge port (K-04). A narrow model call that sees only a read-back and the
 * caller's one reply, has no tools, and answers one of four verdicts. No vendor
 * imports here (CLAUDE.md invariant 5).
 */
import type { ReplyVerdict } from "../../domain/confirmation/index.js";

export type { ReplyVerdict } from "../../domain/confirmation/index.js";

export interface ReplyJudgement {
	verdict: ReplyVerdict;
	/** provider failure, timeout or out-of-set answer */
	failed: boolean;
}

export interface ReplyJudge {
	/** Never throws: a failure, timeout or out-of-set answer returns { verdict: "unclear", failed: true }. */
	judge(
		input: { read_back: string; reply: string },
		signal: AbortSignal,
	): Promise<ReplyJudgement>;
}
