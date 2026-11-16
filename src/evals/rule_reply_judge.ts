import type {
	ReplyJudge,
	ReplyJudgement,
} from "../adapters/reply_judge/port.js";

/**
 * Reply-judge stand-in for the harness (the ReplyJudge port, K-04): a few fixed rules, so that
 * whatever the scripted caller says to a read-back gets a sensible verdict without a script of
 * verdicts. The domain still applies its own plain-answer list and its hedging of "agreed".
 */
export class RuleReplyJudge implements ReplyJudge {
	readonly requests: { read_back: string; reply: string }[] = [];

	async judge(input: {
		read_back: string;
		reply: string;
	}): Promise<ReplyJudgement> {
		this.requests.push({ read_back: input.read_back, reply: input.reply });
		const reply = input.reply.trim().toLowerCase();
		const negative = /\b(no|not|wrong|incorrect|nope)\b/.test(reply);
		if (negative && /\d|\b(is|it's|its|actually)\b/.test(reply))
			return { verdict: "changed", failed: false };
		if (negative || /\b(won't|don't|refuse)\b/.test(reply))
			return { verdict: "declined", failed: false };
		if (
			/^(yes|yeah|yep|sure|ok|okay|correct|that's (right|fine|correct)|sounds good)\b/.test(
				reply,
			)
		)
			return { verdict: "agreed", failed: false };
		return { verdict: "unclear", failed: false };
	}
}
