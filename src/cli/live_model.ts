import { createLlmClient } from "../adapters/llm/factory.js";
import type { LlmClient } from "../adapters/llm/port.js";
import type { Env } from "../config/env.js";

/** Providers the factory can build for a live run. `scripted` is for tests and the simulator only. */
const REAL_PROVIDERS = ["anthropic"] as const;

export type LiveModel =
	| { ok: true; client: LlmClient; provider: string; timeout_ms: number }
	| { ok: false; missing: string[] };

const isSet = (value: string | undefined): boolean =>
	value !== undefined && value !== "";

/**
 * Resolve a REAL model for chat, eval:live and the brain server from the environment.
 * There is no fake fallback: when the provider or its key is missing the result lists
 * exactly which variables are missing (names only, never values).
 */
export function resolveLiveModel(
	source: Readonly<Record<string, string | undefined>>,
): LiveModel {
	const provider = source.LLM_PROVIDER ?? "";
	if (provider === "" || provider === "scripted") {
		return {
			ok: false,
			missing: [
				`LLM_PROVIDER (unset or "scripted"; a real provider is required: ${REAL_PROVIDERS.join(", ")})`,
			],
		};
	}
	if (!(REAL_PROVIDERS as readonly string[]).includes(provider)) {
		return {
			ok: false,
			missing: [
				`LLM_PROVIDER (unsupported value; supported: ${REAL_PROVIDERS.join(", ")})`,
			],
		};
	}
	const missing: string[] = [];
	if (!isSet(source.ANTHROPIC_API_KEY)) missing.push("ANTHROPIC_API_KEY");
	if (!isSet(source.LLM_MODEL)) missing.push("LLM_MODEL");
	if (missing.length > 0) return { ok: false, missing };
	const timeout = Number(source.LLM_TIMEOUT_MS);
	const timeout_ms =
		isSet(source.LLM_TIMEOUT_MS) && Number.isInteger(timeout) && timeout > 0
			? timeout
			: 8000;
	// The factory reads only these four fields; the rest of Env (BRAIN_API_TOKEN, ...) is not needed here.
	const env = {
		LLM_PROVIDER: provider,
		ANTHROPIC_API_KEY: source.ANTHROPIC_API_KEY,
		LLM_MODEL: source.LLM_MODEL,
		LLM_TIMEOUT_MS: timeout_ms,
	} as unknown as Env;
	return {
		ok: true,
		client: createLlmClient(env),
		provider,
		timeout_ms,
	};
}

export function describeMissing(missing: readonly string[]): string {
	return `not run: no model provider configured. Missing: ${missing.join("; ")}.`;
}
