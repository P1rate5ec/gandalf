import type { LlmClient } from "../adapters/llm/port.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import type { CallerModel, JudgeModel } from "./ports.js";

/**
 * What a live run needs: the receptionist's real model (resolved by the CLI from the process
 * environment exactly as `eval:live` and the brain server resolve it, and passed in, so this
 * module imports nothing from src/cli), a caller model and a judge model.
 * No caller or judge provider is implemented yet (a later task adds them behind the ports in
 * ./ports.ts), so today a live run is always blocked. No `.env*` file is read here.
 */

type Env = Readonly<Record<string, string | undefined>>;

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

/** Caller-model providers a live run can use. None exists yet. */
const CALLER_PROVIDERS: Readonly<Record<string, (env: Env) => CallerModel>> =
	{};
/** Judge-model providers a live run can use. None exists yet. */
const JUDGE_PROVIDERS: Readonly<Record<string, (env: Env) => JudgeModel>> = {};

export type LiveEvalProviders =
	| {
			ok: true;
			receptionist: LlmClient;
			/** The receptionist model's configured time limit per call. */
			receptionist_timeout_ms: number;
			reply_judge: ReplyJudge;
			reply_judge_timeout_ms: number;
			caller: CallerModel;
			judge: JudgeModel;
	  }
	| { ok: false; missing: string[] };

function provider<T>(
	registry: Readonly<Record<string, (env: Env) => T>>,
	variable: string,
	role: string,
	env: Env,
	missing: string[],
): ((env: Env) => T) | undefined {
	const name = env[variable] ?? "";
	const build = Object.hasOwn(registry, name) ? registry[name] : undefined;
	if (build === undefined) {
		const supported = Object.keys(registry);
		missing.push(
			`${role}: ${variable} (${name === "" ? "unset" : "unsupported value"}; ${
				supported.length === 0
					? "no provider is implemented yet"
					: `supported: ${supported.join(", ")}`
			})`,
		);
	}
	return build;
}

/** Names what is missing (variable names only, never values). */
export function resolveLiveEvalProviders(
	env: Env,
	receptionist: ReceptionistResolution,
): LiveEvalProviders {
	const missing: string[] = [];
	const caller = provider(
		CALLER_PROVIDERS,
		"EVAL_CALLER_PROVIDER",
		"caller model",
		env,
		missing,
	);
	const judge = provider(
		JUDGE_PROVIDERS,
		"EVAL_JUDGE_PROVIDER",
		"judge model",
		env,
		missing,
	);
	if (!receptionist.ok)
		missing.unshift(
			...receptionist.missing.map((m) => `receptionist model: ${m}`),
		);
	if (!receptionist.ok || caller === undefined || judge === undefined)
		return { ok: false, missing };
	return {
		ok: true,
		receptionist: receptionist.client,
		receptionist_timeout_ms: receptionist.timeout_ms,
		reply_judge: receptionist.reply_judge,
		reply_judge_timeout_ms: receptionist.reply_judge_timeout_ms,
		caller: caller(env),
		judge: judge(env),
	};
}
