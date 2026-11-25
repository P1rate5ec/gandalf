import type {
	ReplyJudgeFailure,
	ReplyJudgement,
} from "../adapters/reply_judge/port.js";
import {
	classifyPlainReply,
	isHedgedAgreement,
	isLowConfidence,
	REPLY_VERDICTS,
	type ReplyVerdict,
} from "../domain/confirmation/index.js";
import type { PendingActionRow } from "../services/pending_actions.js";
import type { SessionCore } from "./session_core.js";

/** How the reply check reached its verdict (audited; a fixed word, never text). */
export type ReplyCheckVia =
	| "plain"
	| "judge"
	| "low_confidence"
	| "judge_failed"
	| "judge_hedged"
	| "cap_reached";

export interface ReplyCheck {
	verdict: ReplyVerdict;
	failed: boolean;
	via: ReplyCheckVia;
}

const FAILURE_KINDS: ReadonlySet<unknown> = new Set<ReplyJudgeFailure>([
	"timeout",
	"aborted",
	"provider_error",
	"bad_answer",
]);
const VERDICTS: ReadonlySet<unknown> = new Set(REPLY_VERDICTS);

type Judged =
	| { failed: false; verdict: ReplyVerdict }
	| { failed: true; failure_kind?: ReplyJudgeFailure };

/**
 * A judgement as the session trusts it: a verdict outside the four, or anything but an
 * explicit `failed: false`, is a failure (fail closed). The judge's own failure kind is kept
 * only when it is one of the fixed words.
 */
function trusted(judgement: ReplyJudgement | undefined): Judged {
	if (judgement?.failed === false && VERDICTS.has(judgement.verdict))
		return { failed: false, verdict: judgement.verdict };
	if (judgement?.failed !== true)
		return { failed: true, failure_kind: "bad_answer" };
	const kind = judgement.failure_kind;
	return kind !== undefined && FAILURE_KINDS.has(kind)
		? { failed: true, failure_kind: kind }
		: { failed: true };
}

/**
 * Coordinator's addition B: the judge raced against the session's own timer. On time-out the
 * judge is aborted and the check goes on at once, even if the judge's promise never settles.
 * A throw is a provider error. The judge sees only the stored read-back and the one reply.
 */
async function askJudge(
	core: SessionCore,
	input: { read_back: string; reply: string },
	signal: AbortSignal | undefined,
): Promise<Judged> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let onCut: () => void = () => {};
	const cut = new Promise<Judged>((resolve) => {
		onCut = () => {
			resolve({ failed: true, failure_kind: "aborted" });
			controller.abort();
		};
		signal?.addEventListener("abort", onCut, { once: true });
		if (signal?.aborted === true) onCut();
	});
	const timedOut = new Promise<Judged>((resolve) => {
		timer = setTimeout(() => {
			resolve({ failed: true, failure_kind: "timeout" });
			controller.abort();
		}, core.deps.reply_judge_timeout_ms);
	});
	const answered = (async (): Promise<Judged> => {
		try {
			return trusted(
				await core.deps.reply_judge.judge(input, controller.signal),
			);
		} catch {
			return { failed: true, failure_kind: "provider_error" };
		}
	})();
	try {
		return await Promise.race([answered, timedOut, cut]);
	} finally {
		signal?.removeEventListener("abort", onCut);
		clearTimeout(timer);
	}
}

/**
 * K-04: decides the caller's reply to the awaited, heard read-back, in this order: low
 * recognition confidence; the plain lists; the per-call model-call cap (a judge request is a
 * model request, R2-W2-E1); the judge; a judged "agreed" off the agreement allow-list is
 * unclear. `text` is the caller text after card redaction. Audits `reply_checked` with the
 * verdict, `failed`, `via` and, for a failed judge, its fixed failure word; never the text.
 */
export async function checkReply(
	core: SessionCore,
	heard: Pick<PendingActionRow, "readBack" | "toolName">,
	text: string,
	confidence: number | undefined,
	signal?: AbortSignal,
): Promise<ReplyCheck> {
	const { limits } = core.services.config;
	let check: ReplyCheck;
	let failure_kind: ReplyJudgeFailure | undefined;
	const plain = classifyPlainReply(text);
	if (isLowConfidence(confidence, limits.low_confidence_threshold))
		check = { verdict: "unclear", failed: false, via: "low_confidence" };
	else if (plain !== undefined)
		check = { verdict: plain, failed: false, via: "plain" };
	else if (core.modelCalls >= limits.max_model_calls_per_call)
		check = { verdict: "unclear", failed: true, via: "cap_reached" };
	else {
		core.modelCalls++;
		const judged = await askJudge(
			core,
			{ read_back: heard.readBack, reply: text },
			signal,
		);
		if (judged.failed) {
			check = { verdict: "unclear", failed: true, via: "judge_failed" };
			failure_kind = judged.failure_kind;
		} else if (judged.verdict === "agreed" && isHedgedAgreement(text))
			check = { verdict: "unclear", failed: false, via: "judge_hedged" };
		else check = { verdict: judged.verdict, failed: false, via: "judge" };
	}
	await core.audit("reply_checked", {
		tool_name: heard.toolName,
		verdict: check.verdict,
		failed: check.failed,
		via: check.via,
		...(failure_kind !== undefined ? { failure_kind } : {}),
	});
	return check;
}
