/**
 * What each Claude model accepts, as the provider's current reference states it (claude-api
 * skill, bundled copy 2.1.325: shared/model-migration.md "Migrating to Claude Opus 5.5",
 * "Migrating to Claude Sonnet 5.5", "Migrating to Claude Haiku 5.5", "Migrating to Claude Opus 5",
 * "Migrating to Claude Fable 5.2"; shared/models.md; shared/tool-use-concepts.md "Structured
 * Outputs", "Tool choice"; typescript/claude-api/README.md "Server-side fallbacks").
 * Shared by the receptionist's adapter and the reply judge (ME-2, ME-6, ME-10).
 *
 * Nothing here has been checked against the real API: the table is the reference, read on
 * 2026-11-16. A model that is not in the table gets the most conservative request (no thinking
 * field, no effort, no strict tools or schema output, no fallbacks), which every Messages model
 * accepts, and the adapter logs a warning naming the id.
 */
import {
	MODEL_EFFORTS,
	type ModelEffort,
	type RefusalCategory,
} from "./port.js";

/** The beta that enables `fallbacks` on the Messages API. */
export const SERVER_FALLBACK_BETA = "server-side-fallback-2026-07-01";

export interface ModelCapabilities {
	/**
	 * Send `thinking: {type: "adaptive"}`. On Opus 5.5 thinking is always on and `disabled` is a
	 * 400; on Sonnet 5.5 `disabled` is a 400; on Haiku 5.5 adaptive is the only mode. Sending it
	 * explicitly states the choice instead of leaning on a default. No `display` is sent: the
	 * receptionist never shows reasoning to anyone.
	 */
	readonly adaptive_thinking: boolean;
	/** `output_config.effort` is accepted. */
	readonly effort: boolean;
	/** `strict: true` tools and `output_config.format` (structured outputs) are supported. */
	readonly structured_outputs: boolean;
	/**
	 * `fallbacks: "default"` is accepted. Haiku 5.5 has no server-side fallback: a list is a 400
	 * and "default" leaves a decline declined, so it is never sent there.
	 */
	readonly server_fallbacks: boolean;
	/** The `output_config.effort` values the model accepts (item 7). */
	readonly efforts: readonly ModelEffort[];
	/**
	 * The models `fallbacks: "default"` may run after this one declines, each billed at its own
	 * rate (MR-5); empty when the model has no server-side fallback.
	 */
	readonly fallback_models: readonly string[];
}

const ALL_EFFORTS: readonly ModelEffort[] = [...MODEL_EFFORTS];

const CURRENT: Omit<ModelCapabilities, "fallback_models"> = {
	adaptive_thinking: true,
	effort: true,
	structured_outputs: true,
	server_fallbacks: true,
	efforts: ALL_EFFORTS,
};

/**
 * Every current model id the repository names (MR-13: evals/model_prices.yaml and the adapters'
 * own defaults). Per the reference: all five take adaptive thinking (Opus 5.5, Fable 5.2: always
 * on; Sonnet 5.5, Haiku 5.5, Opus 5: on by default, `{type: "adaptive"}` equivalent), all five
 * effort levels, strict tools and `output_config.format`. Fallback targets: Opus 5.5's permitted
 * targets are "Claude Opus 5 / claude-opus-4-8"; Sonnet 5.5 retries on Sonnet 5; Opus 5 routes
 * cyber declines to Opus 4.8; Fable 5.2's permitted targets are claude-opus-4-8 and claude-opus-5;
 * Haiku 5.5 has none.
 */
const KNOWN: ReadonlyMap<string, ModelCapabilities> = new Map([
	[
		"claude-opus-5-5",
		{ ...CURRENT, fallback_models: ["claude-opus-5", "claude-opus-4-8"] },
	],
	["claude-sonnet-5-5", { ...CURRENT, fallback_models: ["claude-sonnet-5"] }],
	[
		"claude-haiku-5-5",
		{ ...CURRENT, server_fallbacks: false, fallback_models: [] },
	],
	["claude-opus-5", { ...CURRENT, fallback_models: ["claude-opus-4-8"] }],
	[
		"claude-fable-5-2",
		{ ...CURRENT, fallback_models: ["claude-opus-4-8", "claude-opus-5"] },
	],
]);

const CONSERVATIVE: ModelCapabilities = {
	adaptive_thinking: false,
	effort: false,
	structured_outputs: false,
	server_fallbacks: false,
	// No effort field is sent to an unknown model, so no configured value is refused for one.
	efforts: ALL_EFFORTS,
	fallback_models: [],
};

/** The capabilities of a model id, and whether the id is one the table knows. */
export function capabilitiesOf(model: string): {
	known: boolean;
	capabilities: ModelCapabilities;
} {
	const found = KNOWN.get(model);
	return found === undefined
		? { known: false, capabilities: CONSERVATIVE }
		: { known: true, capabilities: found };
}

/** The efforts a model id accepts (an id outside the table: every value, since none is sent). */
export function effortsOf(model: string): readonly ModelEffort[] {
	return capabilitiesOf(model).capabilities.efforts;
}

/**
 * The models that may serve and bill one request after this one, when refusal fallbacks are on
 * and the model has them (MR-5). Empty otherwise.
 */
export function fallbackChainOf(
	model: string,
	refusalFallbacks: boolean,
): readonly string[] {
	const { capabilities } = capabilitiesOf(model);
	return refusalFallbacks && capabilities.server_fallbacks
		? capabilities.fallback_models
		: [];
}

/** The ids the table knows, for reports and tests. */
export function knownModelIds(): string[] {
	return [...KNOWN.keys()];
}

/** The fixed warning both adapters log once for a model id the table does not know. */
export const UNKNOWN_MODEL_EVENT = "model_unknown_conservative_request";
/** The fixed warning logged when a response was served by a fallback model. */
export const SERVED_BY_FALLBACK_EVENT = "model_served_by_fallback";

/** The adapters' only logging need: a structured warning. */
export interface AdapterLogger {
	warn(fields: Record<string, unknown>, message: string): void;
}

const REFUSAL_CATEGORIES: readonly RefusalCategory[] = [
	"cyber",
	"bio",
	"frontier_llm",
	"reasoning_extraction",
	"general_harms",
];

/**
 * A refusal's category (`stop_details.category`), kept only when it is one of the provider's
 * published values (the installed SDK's RefusalStopDetails); anything else is "other". The
 * `explanation` beside it is never read: it can describe the caller's words.
 */
export function refusalCategoryOf(details: unknown): RefusalCategory {
	if (details === null || typeof details !== "object") return null;
	const category: unknown = (details as { category?: unknown }).category;
	if (category === null || category === undefined) return null;
	return REFUSAL_CATEGORIES.find((c) => c === category) ?? "other";
}
