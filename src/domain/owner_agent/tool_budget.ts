/**
 * The provider's limits on strict tools in one request. A specialist may hold fewer tools than
 * the registry has, so the limits are held for the orchestrator and for each subset.
 */
export const PROVIDER_TOOL_LIMITS = Object.freeze({
	strict_tools: 20,
	/** Optional parameters over every strict tool of the request. */
	optional_parameters: 24,
});
