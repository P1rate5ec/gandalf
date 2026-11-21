import { capabilitiesOf } from "../adapters/llm/anthropic_models.js";
import { createLlmClient } from "../adapters/llm/factory.js";
import type { LlmClient } from "../adapters/llm/port.js";
import { createReplyJudge } from "../adapters/reply_judge/factory.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import type { Env } from "../config/env.js";

/** Providers the factory can build for a live run. `scripted` is for tests and the simulator only. */
const REAL_PROVIDERS = ["anthropic"] as const;

export type LiveModel =
	| {
			ok: true;
			client: LlmClient;
			provider: string;
			timeout_ms: number;
			/** K-04: the reply judge, built from the same provider and key. */
			reply_judge: ReplyJudge;
			reply_judge_timeout_ms: number;
	  }
	| { ok: false; missing: string[] };

const isSet = (value: string | undefined): boolean =>
	value !== undefined && value !== "";

/** A positive integer from the environment, else the default. */
function positiveIntOr(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return isSet(value) && Number.isInteger(parsed) && parsed > 0
		? parsed
		: fallback;
}

/**
 * What a live model lacks in this environment (names only, never values); [] when nothing.
 * Pure: it builds no client and logs nothing, so `pnpm preflight` can ask it (review DR2-2).
 */
export function liveModelMissing(
	source: Readonly<Record<string, string | undefined>>,
): string[] {
	const provider = source.LLM_PROVIDER ?? "";
	if (provider === "" || provider === "scripted") {
		return [
			`LLM_PROVIDER (unset or "scripted"; a real provider is required: ${REAL_PROVIDERS.join(", ")})`,
		];
	}
	if (!(REAL_PROVIDERS as readonly string[]).includes(provider)) {
		return [
			`LLM_PROVIDER (unsupported value; supported: ${REAL_PROVIDERS.join(", ")})`,
		];
	}
	const missing: string[] = [];
	if (!isSet(source.ANTHROPIC_API_KEY)) missing.push("ANTHROPIC_API_KEY");
	if (!isSet(source.LLM_MODEL)) missing.push("LLM_MODEL");
	return missing;
}

/**
 * The model VARIABLES whose id the adapters' capability table does not know (such an id gets
 * the conservative request). Names of variables only, never an id (review DR2-2).
 */
export function unknownModelVariables(
	source: Readonly<Record<string, string | undefined>>,
): string[] {
	return (["LLM_MODEL", "REPLY_JUDGE_MODEL"] as const).filter((name) => {
		const id = source[name];
		return id !== undefined && id !== "" && !capabilitiesOf(id).known;
	});
}

/**
 * Resolve a REAL model for chat, eval:live and the brain server from the environment.
 * There is no fake fallback: when the provider or its key is missing the result lists
 * exactly which variables are missing (names only, never values).
 */
export function resolveLiveModel(
	source: Readonly<Record<string, string | undefined>>,
): LiveModel {
	const provider = source.LLM_PROVIDER ?? "";
	const missing = liveModelMissing(source);
	if (missing.length > 0) return { ok: false, missing };
	const timeout_ms = positiveIntOr(source.LLM_TIMEOUT_MS, 8000);
	const reply_judge_timeout_ms = positiveIntOr(
		source.REPLY_JUDGE_TIMEOUT_MS,
		1500,
	);
	// The factories read only these fields; the rest of Env (BRAIN_API_TOKEN, ...) is not needed here.
	const env = {
		LLM_PROVIDER: provider,
		ANTHROPIC_API_KEY: source.ANTHROPIC_API_KEY,
		LLM_MODEL: source.LLM_MODEL,
		LLM_TIMEOUT_MS: timeout_ms,
		REPLY_JUDGE_MODEL: isSet(source.REPLY_JUDGE_MODEL)
			? source.REPLY_JUDGE_MODEL
			: undefined,
		REPLY_JUDGE_TIMEOUT_MS: reply_judge_timeout_ms,
		// ME-2, ME-10: passed through as given; unset takes the default and a bad value is
		// refused by name in the factories.
		...(isSet(source.LLM_EFFORT) ? { LLM_EFFORT: source.LLM_EFFORT } : {}),
		...(isSet(source.REPLY_JUDGE_EFFORT)
			? { REPLY_JUDGE_EFFORT: source.REPLY_JUDGE_EFFORT }
			: {}),
		...(isSet(source.LLM_REFUSAL_FALLBACKS)
			? { LLM_REFUSAL_FALLBACKS: source.LLM_REFUSAL_FALLBACKS }
			: {}),
	} as unknown as Env;
	return {
		ok: true,
		client: createLlmClient(env),
		provider,
		timeout_ms,
		reply_judge: createReplyJudge(env),
		reply_judge_timeout_ms,
	};
}

export function describeMissing(missing: readonly string[]): string {
	return `not run: no model provider configured. Missing: ${missing.join("; ")}.`;
}
