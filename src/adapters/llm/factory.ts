import type { Env } from "../../config/env.js";
import { createLogger } from "../logging/logger.js";
import {
	isReplyJudgeEffort,
	REPLY_JUDGE_EFFORTS,
} from "../reply_judge/port.js";
import { AnthropicLlmClient } from "./anthropic.js";
import { type AdapterLogger, effortsOf } from "./anthropic_models.js";
import { OpenAICompatibleLlmClient } from "./openai_compatible.js";
import {
	isLongEffort,
	type LlmClient,
	LONG_EFFORT_MIN_TIMEOUT_MS,
	LONG_EFFORT_TIMEOUT_MESSAGE,
	MODEL_EFFORTS,
	type ModelEffort,
} from "./port.js";

/**
 * The model settings both factories read (ME-2, ME-10), checked here as well as in loadEnv: a
 * caller may hand a partial Env (src/cli/live_model.ts builds one from raw variables). A missing
 * setting takes the documented default; a bad one is refused by name, never echoing its value.
 * Item 7: the effort must be one the configured model accepts (anthropic_models.ts), and the
 * reply check's one of its own three (it is not streamed, MR-9). Round 2: the receptionist's
 * effort above high needs LLM_TIMEOUT_MS of at least LONG_EFFORT_MIN_TIMEOUT_MS (unset: the
 * default 8,000 applies).
 */
export function modelSettings(
	env: Env,
	effortVariable: "LLM_EFFORT" | "REPLY_JUDGE_EFFORT",
	model?: { id: string; variable: string },
): { effort: ModelEffort; refusalFallbacks: boolean } {
	const effort: unknown = env[effortVariable] ?? "low";
	if (!(MODEL_EFFORTS as readonly unknown[]).includes(effort))
		throw new Error(
			`${effortVariable} must be one of ${MODEL_EFFORTS.join(", ")}`,
		);
	if (effortVariable === "REPLY_JUDGE_EFFORT" && !isReplyJudgeEffort(effort))
		throw new Error(
			`REPLY_JUDGE_EFFORT must be one of ${REPLY_JUDGE_EFFORTS.join(", ")} (the reply check is not streamed)`,
		);
	if (
		model !== undefined &&
		!effortsOf(model.id).includes(effort as ModelEffort)
	)
		throw new Error(
			`${effortVariable} is not an effort the model in ${model.variable} accepts`,
		);
	if (effortVariable === "LLM_EFFORT" && isLongEffort(effort as ModelEffort)) {
		const timeout: unknown = env.LLM_TIMEOUT_MS ?? 8000;
		if (typeof timeout !== "number" || !(timeout >= LONG_EFFORT_MIN_TIMEOUT_MS))
			throw new Error(`LLM_EFFORT ${LONG_EFFORT_TIMEOUT_MESSAGE}`);
	}
	const raw: unknown = env.LLM_REFUSAL_FALLBACKS ?? true;
	const refusalFallbacks =
		raw === true || raw === "on"
			? true
			: raw === false || raw === "off"
				? false
				: undefined;
	if (refusalFallbacks === undefined)
		throw new Error("LLM_REFUSAL_FALLBACKS must be on or off");
	return { effort: effort as ModelEffort, refusalFallbacks };
}

/** A configured model id, refused by name when padded (D-031, RE-2). */
export function checkedModel(model: string, variable: string): string {
	if (model !== model.trim())
		throw new Error(`${variable} has surrounding whitespace`);
	return model;
}

/** The adapters' warnings go to the structured logger unless a caller gives one. */
export function adapterLogger(
	env: Env,
	options: { logger?: AdapterLogger },
): AdapterLogger {
	return options.logger ?? createLogger({ level: env.LOG_LEVEL ?? "info" });
}

/**
 * Choose the language-model client from explicit configuration. A key alone
 * selects nothing; LLM_PROVIDER decides.
 */
export function createLlmClient(
	env: Env,
	options: { logger?: AdapterLogger } = {},
): LlmClient {
	switch (env.LLM_PROVIDER) {
		case "scripted":
			throw new Error(
				"LLM_PROVIDER=scripted needs a script and is only available to tests and the simulator; construct ScriptedLlmClient directly",
			);
		case "anthropic": {
			if (env.ANTHROPIC_API_KEY === undefined) {
				throw new Error(
					"ANTHROPIC_API_KEY is required when LLM_PROVIDER is anthropic",
				);
			}
			if (env.LLM_MODEL === undefined) {
				throw new Error("LLM_MODEL is required when LLM_PROVIDER is anthropic");
			}
			const model = checkedModel(env.LLM_MODEL, "LLM_MODEL");
			const { effort, refusalFallbacks } = modelSettings(env, "LLM_EFFORT", {
				id: model,
				variable: "LLM_MODEL",
			});
			return new AnthropicLlmClient({
				apiKey: env.ANTHROPIC_API_KEY,
				model,
				timeoutMs: env.LLM_TIMEOUT_MS,
				maxRetries: 0,
				effort,
				refusalFallbacks,
				logger: adapterLogger(env, options),
			});
		}
		case "openai_compatible": {
			if (env.LOCAL_MODEL_BASE_URL === undefined) {
				throw new Error(
					"LOCAL_MODEL_BASE_URL is required when LLM_PROVIDER is openai_compatible",
				);
			}
			if (env.LLM_MODEL === undefined) {
				throw new Error(
					"LLM_MODEL is required when LLM_PROVIDER is openai_compatible",
				);
			}
			return new OpenAICompatibleLlmClient({
				baseUrl: env.LOCAL_MODEL_BASE_URL,
				model: checkedModel(env.LLM_MODEL, "LLM_MODEL"),
				timeoutMs: env.LLM_TIMEOUT_MS,
				...(env.LOCAL_MODEL_API_KEY === undefined
					? {}
					: { apiKey: env.LOCAL_MODEL_API_KEY }),
			});
		}
	}
}
