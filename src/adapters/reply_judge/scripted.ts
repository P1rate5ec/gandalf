/**
 * Scripted ReplyJudge for tests and the simulator: one queued step per judgement.
 * `{ throw: true }` and `{ hang: true }` break the port's contract on purpose, so
 * the session can be shown to survive a judge that rejects or never answers.
 */
import {
	parseReplyVerdict,
	type ReplyVerdict,
} from "../../domain/confirmation/index.js";
import type { ReplyJudge, ReplyJudgement } from "./port.js";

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

function failed(): ReplyJudgement {
	return { verdict: "unclear", failed: true };
}

function abortError(signal: AbortSignal): Error {
	return new Error("reply judge aborted", { cause: signal.reason });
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
			return verdict === undefined ? failed() : { verdict, failed: false };
		}
		if ("fail" in step) return failed();
		if ("throw" in step) throw new Error("scripted reply judge threw");
		if ("hang" in step) {
			return new Promise<ReplyJudgement>((_resolve, reject) => {
				if (signal.aborted) {
					reject(abortError(signal));
					return;
				}
				signal.addEventListener("abort", () => reject(abortError(signal)), {
					once: true,
				});
			});
		}
		// Like the real adapter, an abort during the wait is a failed judgement.
		if (!(await wait(step.delay_ms, signal))) return failed();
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
