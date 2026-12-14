import { AnthropicEstimateDrafter } from "../adapters/estimate_drafter/anthropic.js";
import type { EstimateDrafter } from "../adapters/estimate_drafter/port.js";

/**
 * "Draft it for me" on the phone (lane quotes, D-166), off unless switched on:
 *   OWNER_ESTIMATE_DRAFTER        "anthropic" sends the owner's words and the price book's codes,
 *                                 descriptions and units (never a price, a cost or a customer) to the
 *                                 model provider each time the owner asks; needs ANTHROPIC_API_KEY
 *   OWNER_ESTIMATE_DRAFTER_MODEL  the model asked (default claude-opus-5-5)
 */
const TIMEOUT_MS = 60_000;

export function estimateDrafterOf(
	env: Readonly<Record<string, string | undefined>>,
): { drafter: EstimateDrafter | undefined; note: string } {
	const wanted = env.OWNER_ESTIMATE_DRAFTER === "anthropic";
	const apiKey = env.ANTHROPIC_API_KEY ?? "";
	if (!wanted)
		return {
			drafter: undefined,
			note: "off: set OWNER_ESTIMATE_DRAFTER=anthropic",
		};
	if (apiKey === "")
		return { drafter: undefined, note: "off: ANTHROPIC_API_KEY is not set" };
	return {
		drafter: new AnthropicEstimateDrafter({
			apiKey,
			model: env.OWNER_ESTIMATE_DRAFTER_MODEL || "claude-opus-5-5",
			timeoutMs: TIMEOUT_MS,
		}),
		note: "on: the owner's words and the price book's codes go to the model provider",
	};
}
