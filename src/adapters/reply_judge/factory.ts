import type { Env } from "../../config/env.js";
import type { AdapterLogger } from "../llm/anthropic_models.js";
import { adapterLogger, checkedModel, modelSettings } from "../llm/factory.js";
import { AnthropicReplyJudge } from "./anthropic.js";
import type { ReplyJudge } from "./port.js";

/**
 * Choose the reply judge from explicit configuration, as createLlmClient does: a
 * key alone selects nothing; LLM_PROVIDER decides. The model is REPLY_JUDGE_MODEL,
 * else LLM_MODEL; the timeout is REPLY_JUDGE_TIMEOUT_MS; the effort REPLY_JUDGE_EFFORT;
 * refusal fallbacks LLM_REFUSAL_FALLBACKS. Errors name variables, never their values.
 */
export function createReplyJudge(
	env: Env,
	options: { logger?: AdapterLogger } = {},
): ReplyJudge {
	switch (env.LLM_PROVIDER) {
		case "scripted":
			throw new Error(
				"LLM_PROVIDER=scripted needs a script and is only available to tests and the simulator; construct ScriptedReplyJudge directly",
			);
		case "anthropic": {
			if (env.ANTHROPIC_API_KEY === undefined) {
				throw new Error(
					"ANTHROPIC_API_KEY is required when LLM_PROVIDER is anthropic",
				);
			}
			const variable =
				env.REPLY_JUDGE_MODEL === undefined ? "LLM_MODEL" : "REPLY_JUDGE_MODEL";
			const model = env.REPLY_JUDGE_MODEL ?? env.LLM_MODEL;
			if (model === undefined) {
				throw new Error(
					"REPLY_JUDGE_MODEL or LLM_MODEL is required when LLM_PROVIDER is anthropic",
				);
			}
			const checked = checkedModel(model, variable);
			const { effort, refusalFallbacks } = modelSettings(
				env,
				"REPLY_JUDGE_EFFORT",
				{ id: checked, variable },
			);
			return new AnthropicReplyJudge({
				apiKey: env.ANTHROPIC_API_KEY,
				model: checked,
				timeoutMs: env.REPLY_JUDGE_TIMEOUT_MS,
				effort,
				refusalFallbacks,
				logger: adapterLogger(env, options),
			});
		}
	}
}
