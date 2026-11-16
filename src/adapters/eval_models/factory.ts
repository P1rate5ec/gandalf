import type { Env } from "../../config/env.js";
import type {
	CallerModel,
	CallerTurnInput,
	JudgeInput,
	JudgeModel,
	RequestShape,
	SpendGuard,
} from "../../evals/ports.js";
import { overallDeadlineMs } from "./anthropic_request.js";
import { AnthropicCallerModel } from "./caller.js";
import { AnthropicJudgeModel } from "./judge.js";

/**
 * Build the evaluation harness's caller and judge from validated configuration
 * (src/config/env.ts). A key alone selects nothing; EVAL_CALLER_PROVIDER and
 * EVAL_JUDGE_PROVIDER decide. Errors name variables, never values.
 *
 * NEVER YET RUN AGAINST THE REAL PROVIDER: what this builds has met only a local fake server.
 */

export interface DescribedCaller extends CallerModel {
	readonly model: string;
	describe(input: CallerTurnInput): RequestShape;
}
export interface DescribedJudge extends JudgeModel {
	readonly model: string;
	describe(input: JudgeInput): RequestShape;
}

export interface EvalModelsOptions {
	spend: SpendGuard;
	/** The API origin (default: the provider's official origin; never ANTHROPIC_BASE_URL). */
	baseURL?: string;
}

type EvalEnv = Pick<
	Env,
	| "ANTHROPIC_API_KEY"
	| "EVAL_CALLER_PROVIDER"
	| "EVAL_CALLER_MODEL"
	| "EVAL_CALLER_TIMEOUT_MS"
	| "EVAL_JUDGE_PROVIDER"
	| "EVAL_JUDGE_MODEL"
	| "EVAL_JUDGE_TIMEOUT_MS"
>;

function keyFor(env: EvalEnv, variable: string): string {
	if (env.ANTHROPIC_API_KEY === undefined)
		throw new Error(
			`ANTHROPIC_API_KEY is required when ${variable} is anthropic`,
		);
	return env.ANTHROPIC_API_KEY;
}

export function createEvalCaller(
	env: EvalEnv,
	options: EvalModelsOptions,
): { model: DescribedCaller; deadline_ms: number } {
	if (env.EVAL_CALLER_PROVIDER !== "anthropic")
		throw new Error(
			"EVAL_CALLER_PROVIDER must be set to a supported provider (anthropic)",
		);
	const requester = {
		apiKey: keyFor(env, "EVAL_CALLER_PROVIDER"),
		timeoutMs: env.EVAL_CALLER_TIMEOUT_MS,
		...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
	};
	return {
		model: new AnthropicCallerModel({
			...requester,
			model: env.EVAL_CALLER_MODEL,
			spend: options.spend,
		}),
		deadline_ms: overallDeadlineMs(requester),
	};
}

export function createEvalJudge(
	env: EvalEnv,
	options: EvalModelsOptions,
): { model: DescribedJudge; deadline_ms: number } {
	if (env.EVAL_JUDGE_PROVIDER !== "anthropic")
		throw new Error(
			"EVAL_JUDGE_PROVIDER must be set to a supported provider (anthropic)",
		);
	const requester = {
		apiKey: keyFor(env, "EVAL_JUDGE_PROVIDER"),
		timeoutMs: env.EVAL_JUDGE_TIMEOUT_MS,
		...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
	};
	return {
		model: new AnthropicJudgeModel({
			...requester,
			model: env.EVAL_JUDGE_MODEL,
			spend: options.spend,
		}),
		deadline_ms: overallDeadlineMs(requester),
	};
}
