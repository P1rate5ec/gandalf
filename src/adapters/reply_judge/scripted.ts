/**
 * Scripted ReplyJudge for tests and the simulator: one queued step per judgement.
 * `{ throw: true }` breaks the port's contract on purpose (it rejects), so the
 * session can be shown to survive it. `{ hang: true }` never answers until the
 * signal aborts, then resolves failed with "aborted", as the real adapter does.
 * Failure kinds: `{ fail }` provider_error; an out-of-set `{ answer }` bad_answer;
 * `{ hang }` and an aborted delay aborted.
 */
import {
	parseReplyVerdict,
	type ReplyVerdict,
} from "../../domain/confirmation/index.js";
import {
	failedJudgement,
	type ReplyJudge,
	type ReplyJudgement,
} from "./port.js";

export type ReplyJudgeStep =
	| ReplyVerdict
	| { answer: string }
	| { fail: true }
	| { throw: true }
	| { hang: true }
	| { delay_ms: number; then: ReplyJudgeStep };

export interface ReplyJudgeRequest {
	read_back: string;
	reply: string;
}

export class ScriptedReplyJudge implements ReplyJudge {
	readonly requests: ReplyJudgeRequest[] = [];
	private readonly steps: ReplyJudgeStep[];

	constructor(steps: readonly ReplyJudgeStep[]) {
		this.steps = [...steps];
	}

	remaining(): number {
		return this.steps.length;
	}

	async judge(
		input: { read_back: string; reply: string },
		signal: AbortSignal,
	): Promise<ReplyJudgement> {
		// Recorded before the exhaustion check, so a run-out call is visible in `requests`.
		this.requests.push({ read_back: input.read_back, reply: input.reply });
		const step = this.steps.shift();
		if (step === undefined) throw new Error("reply judge script ran out");
		return this.run(step, signal);
	}

	private async run(
		step: ReplyJudgeStep,
		signal: AbortSignal,
	): Promise<ReplyJudgement> {
		if (typeof step === "string") return { verdict: step, failed: false };
		if ("answer" in step) {
			const verdict = parseReplyVerdict(step.answer);
			return verdict === undefined
				? failedJudgement("bad_answer")
				: { verdict, failed: false };
		}
		if ("fail" in step) return failedJudgement("provider_error");
		if ("throw" in step) throw new Error("scripted reply judge threw");
		if ("hang" in step) {
			return new Promise<ReplyJudgement>((resolve) => {
				if (signal.aborted) {
					resolve(failedJudgement("aborted"));
					return;
				}
				signal.addEventListener(
					"abort",
					() => resolve(failedJudgement("aborted")),
					{ once: true },
				);
			});
		}
		// Like the real adapter, an abort during the wait is a failed judgement.
		if (!(await wait(step.delay_ms, signal))) return failedJudgement("aborted");
		return this.run(step.then, signal);
	}
}

/** Resolves true after `ms`, or false as soon as the signal aborts. */
function wait(ms: number, signal: AbortSignal): Promise<boolean> {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve(false);
			return;
		}
		const onAbort = (): void => {
			clearTimeout(timer);
			resolve(false);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve(true);
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}
