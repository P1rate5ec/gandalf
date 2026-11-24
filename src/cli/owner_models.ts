import type { LlmClient } from "../adapters/llm/port.js";
import { resolveLiveModel } from "./live_model.js";

/**
 * The owner assistant's models (Bobby's ruling, 2026-11-24): Sonnet thinks, Haiku does the cheap
 * steps. Both can be changed by name in the environment. The real Claude client only: there is
 * no stand-in. Settings of the receptionist's model (LLM_MODEL, LLM_EFFORT) are not used here.
 */
export const OWNER_MODEL = "claude-sonnet-5-5";
export const OWNER_CHEAP_MODEL = "claude-haiku-5-5";
const DEFAULT_TIMEOUT_MS = "120000";

type Source = Readonly<Record<string, string | undefined>>;

export interface OwnerModels {
	readonly model: string;
	readonly llm?: LlmClient;
	readonly cheap_llm?: LlmClient;
	/** Names of what is missing, never a value. */
	readonly off_reason?: string;
}

export function ownerModelSettings(source: Source, model: string): Source {
	return {
		LLM_PROVIDER: "anthropic",
		ANTHROPIC_API_KEY: source.ANTHROPIC_API_KEY,
		LLM_MODEL: model,
		LLM_TIMEOUT_MS: source.OWNER_AGENT_LLM_TIMEOUT_MS || DEFAULT_TIMEOUT_MS,
	};
}

export function resolveOwnerModels(source: Source): OwnerModels {
	const model = source.OWNER_AGENT_MODEL || OWNER_MODEL;
	const cheap = source.OWNER_AGENT_CHEAP_MODEL || OWNER_CHEAP_MODEL;
	const main = resolveLiveModel(ownerModelSettings(source, model));
	if (!main.ok)
		return {
			model,
			off_reason: `The assistant is off. Missing: ${main.missing.join(", ")}`,
		};
	const small = resolveLiveModel(ownerModelSettings(source, cheap));
	return {
		model,
		llm: main.client,
		...(small.ok ? { cheap_llm: small.client } : {}),
	};
}
