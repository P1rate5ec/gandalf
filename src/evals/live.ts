import { ANTHROPIC_API_ORIGIN } from "../adapters/eval_models/anthropic_request.js";
import {
	createEvalCaller,
	createEvalJudge,
	type DescribedCaller,
	type DescribedJudge,
} from "../adapters/eval_models/factory.js";
import type { LlmClient } from "../adapters/llm/port.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import { type Env, EnvError, EVAL_PROVIDERS, loadEnv } from "../config/env.js";
import { MeteredLlmClient, MeteredReplyJudge } from "./metered.js";
import { NO_SPEND_GUARD, type SpendGuard } from "./ports.js";
import { loadPrices, missingPrices, type PriceTable } from "./pricing.js";

/**
 * What a live run needs: the receptionist's real model (resolved by the CLI from the process
 * environment exactly as `eval:live` and the brain server resolve it, and passed in, so this
 * module imports nothing from src/cli), a caller model and a judge model (built here from
 * configuration through src/config/env.ts), and a price for every model involved. Anything
 * missing is named (variable names and model ids only, never values). No `.env*` file is read.
 *
 * A model id is checked against MODEL_ID before it is printed, priced or sent; anything else is
 * named by its variable only (someone may have pasted a key into the wrong variable).
 */

/** What a model id looks like; anything else is never printed. */
export const MODEL_ID = /^[a-z0-9][a-z0-9.-]{2,63}$/;

type RawEnv = Readonly<Record<string, string | undefined>>;

/** The receptionist's model as the CLI resolved it (the shape of src/cli/live_model.ts). */
export type ReceptionistResolution =
	| {
			ok: true;
			client: LlmClient;
			timeout_ms: number;
			reply_judge: ReplyJudge;
			reply_judge_timeout_ms: number;
	  }
	| { ok: false; missing: readonly string[] };

export interface LiveModels {
	caller: string;
	judge: string;
	receptionist: string;
	reply_judge: string;
}

export type LiveEvalProviders =
	| {
			ok: true;
			receptionist: LlmClient;
			/** The receptionist model's configured time limit per call. */
			receptionist_timeout_ms: number;
			reply_judge: ReplyJudge;
			reply_judge_timeout_ms: number;
			caller: DescribedCaller;
			judge: DescribedJudge;
			/** The most one caller turn or one judgement may take, retries included. */
			caller_deadline_ms: number;
			judge_deadline_ms: number;
			models: LiveModels;
			prices: PriceTable;
			/** Where the caller's and judge's requests (and the key) go. */
			eval_origin: string;
			/** True when the origin is not the provider's official one (an explicit --base-url). */
			eval_origin_overridden: boolean;
	  }
	| { ok: false; missing: string[] };

export interface LiveEvalOptions {
	/** Every model request of every role asks this first (the run's budget). */
	spend?: SpendGuard;
	/** The caller's and judge's API origin: a test's fake server or the owner's explicit --base-url. Never taken from the environment. */
	baseURL?: string;
	prices?: PriceTable;
}

export function resolveLiveEvalProviders(
	raw: RawEnv,
	receptionist: ReceptionistResolution,
	options: LiveEvalOptions = {},
): LiveEvalProviders {
	const missing: string[] = [];
	if (!receptionist.ok)
		missing.push(
			...receptionist.missing.map((m) => `receptionist model: ${m}`),
		);
	let env: Env | undefined;
	try {
		env = loadEnv(raw);
	} catch (error) {
		if (!(error instanceof EnvError)) throw error;
		missing.push(...error.problems.map((p) => `configuration: ${p}`));
	}
	const supported = EVAL_PROVIDERS.join(", ");
	if (env !== undefined && env.EVAL_CALLER_PROVIDER === undefined)
		missing.push(
			`caller model: EVAL_CALLER_PROVIDER (unset; supported: ${supported})`,
		);
	if (env !== undefined && env.EVAL_JUDGE_PROVIDER === undefined)
		missing.push(
			`judge model: EVAL_JUDGE_PROVIDER (unset; supported: ${supported})`,
		);
	if (env === undefined) return { ok: false, missing };

	const receptionistModel = env.LLM_MODEL ?? "";
	const models: LiveModels = {
		caller: env.EVAL_CALLER_MODEL,
		judge: env.EVAL_JUDGE_MODEL,
		receptionist: receptionistModel,
		reply_judge: env.REPLY_JUDGE_MODEL ?? receptionistModel,
	};
	const ids: [string, string | undefined][] = [
		["EVAL_CALLER_MODEL", env.EVAL_CALLER_MODEL],
		["EVAL_JUDGE_MODEL", env.EVAL_JUDGE_MODEL],
		["LLM_MODEL", env.LLM_MODEL],
		["REPLY_JUDGE_MODEL", env.REPLY_JUDGE_MODEL],
	];
	const badIds = new Set<string>();
	for (const [variable, value] of ids)
		if (value !== undefined && !MODEL_ID.test(value)) {
			badIds.add(value);
			missing.push(
				`model id: ${variable} is not a model id (expected lower-case letters, digits, "." and "-", 3 to 64 characters)`,
			);
		}
	const prices = options.prices ?? loadPrices();
	const priced = (
		receptionist.ok ? Object.values(models) : [models.caller, models.judge]
	).filter((m) => !badIds.has(m));
	for (const model of missingPrices(prices, priced))
		missing.push(
			`price: no entry for model ${model === "" ? "(unset)" : model} in evals/model_prices.yaml (taken ${prices.taken}); a run is never costed as free`,
		);
	if (missing.length > 0 || !receptionist.ok) return { ok: false, missing };

	const spend = options.spend ?? NO_SPEND_GUARD;
	const origin = new URL(options.baseURL ?? ANTHROPIC_API_ORIGIN).origin;
	const build = { spend, baseURL: options.baseURL ?? ANTHROPIC_API_ORIGIN };
	const caller = createEvalCaller(env, build);
	const judge = createEvalJudge(env, build);
	return {
		ok: true,
		// MR-5, MR-9: the meters know the adapters' effort and fallback setting.
		receptionist: new MeteredLlmClient(
			receptionist.client,
			models.receptionist,
			spend,
			{
				effort: env.LLM_EFFORT,
				refusalFallbacks: env.LLM_REFUSAL_FALLBACKS,
				prices,
			},
		),
		receptionist_timeout_ms: receptionist.timeout_ms,
		reply_judge: new MeteredReplyJudge(
			receptionist.reply_judge,
			models.reply_judge,
			spend,
			{
				effort: env.REPLY_JUDGE_EFFORT,
				refusalFallbacks: env.LLM_REFUSAL_FALLBACKS,
				prices,
			},
		),
		reply_judge_timeout_ms: receptionist.reply_judge_timeout_ms,
		caller: caller.model,
		judge: judge.model,
		caller_deadline_ms: caller.deadline_ms,
		judge_deadline_ms: judge.deadline_ms,
		models,
		prices,
		eval_origin: origin,
		eval_origin_overridden: origin !== ANTHROPIC_API_ORIGIN,
	};
}
