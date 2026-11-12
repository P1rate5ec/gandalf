import type { Env } from "../../config/env.js";
import { AnthropicLlmClient } from "./anthropic.js";
import type { LlmClient } from "./port.js";

/**
 * Choose the language-model client from explicit configuration. A key alone
 * selects nothing; LLM_PROVIDER decides.
 */
export function createLlmClient(env: Env): LlmClient {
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
			return new AnthropicLlmClient({
				apiKey: env.ANTHROPIC_API_KEY,
				model: env.LLM_MODEL,
				timeoutMs: env.LLM_TIMEOUT_MS,
			});
		}
	}
}
