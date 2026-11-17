/**
 * Failure mapping for the Anthropic adapters (ME-9), split out of anthropic.ts (MR-10).
 *
 * Most specific first; every message is fixed text and no provider error is kept as `cause`:
 *   caller abort ............................ aborted
 *   connection timeout, HTTP 408 ............ timeout
 *   other connection failure ................ unavailable / connection
 *   HTTP 400, 401, 403, 404, 413, other 4xx . invalid_response / bad_request, authentication, ...
 *   HTTP 429 ................................ rate_limit
 *   HTTP 529 ................................ unavailable / overloaded
 *   other HTTP 5xx .......................... unavailable / server_error
 *   SSE `error` event ....................... rate_limit or unavailable / stream_error
 *   malformed JSON on the stream ............ invalid_response / malformed_data
 *   anything else ........................... unavailable
 *
 * The reply judge shares only what is truly the same: which SDK errors are a timeout
 * (`isProviderTimeout`). Its own failure kinds are coarser (src/adapters/reply_judge/anthropic.ts).
 */
import Anthropic from "@anthropic-ai/sdk";
import { LlmError, type LlmFailureDetail } from "./port.js";

/** The SDK's connection timeout, or the provider's HTTP 408. */
export function isProviderTimeout(error: unknown): boolean {
	return (
		error instanceof Anthropic.APIConnectionTimeoutError ||
		error instanceof Anthropic.RequestTimeoutError
	);
}

export function abortedError(signal: AbortSignal): LlmError {
	return new LlmError("aborted", "model call aborted", {
		cause: signal.reason,
	});
}

const STATUS_DETAILS: readonly [
	new (...args: never[]) => Error,
	LlmFailureDetail,
][] = [
	[Anthropic.BadRequestError, "bad_request"],
	[Anthropic.AuthenticationError, "authentication"],
	[Anthropic.PermissionDeniedError, "permission"],
	[Anthropic.NotFoundError, "not_found"],
	[Anthropic.ContentTooLargeError, "request_too_large"],
];

/** Map any failure to an LlmError (ME-9). Fixed messages; no provider error kept as cause. */
export function toLlmError(error: unknown, signal: AbortSignal): LlmError {
	if (error instanceof LlmError) return error;
	if (signal.aborted || error instanceof Anthropic.APIUserAbortError)
		return abortedError(signal);
	if (error instanceof Anthropic.APIConnectionTimeoutError)
		return new LlmError("timeout", "model call timed out", {
			detail: "timeout",
		});
	if (error instanceof Anthropic.APIConnectionError)
		return new LlmError("unavailable", "model provider connection failed", {
			detail: "connection",
		});
	for (const [type, detail] of STATUS_DETAILS)
		if (error instanceof type)
			return new LlmError(
				"invalid_response",
				`model request refused (${detail})`,
				{
					detail,
				},
			);
	if (error instanceof Anthropic.RequestTimeoutError)
		return new LlmError("timeout", "model call timed out (HTTP 408)", {
			detail: "timeout",
		});
	if (error instanceof Anthropic.RateLimitError)
		return new LlmError("rate_limit", "model provider rate limit (HTTP 429)", {
			detail: "rate_limit",
		});
	if (error instanceof Anthropic.OverloadedError)
		return new LlmError("unavailable", "model provider overloaded (HTTP 529)", {
			detail: "overloaded",
		});
	if (error instanceof Anthropic.InternalServerError)
		return new LlmError("unavailable", "model provider failure (HTTP 5xx)", {
			detail: "server_error",
		});
	if (error instanceof Anthropic.APIError) {
		if (error.status === undefined)
			return error.type === "rate_limit_error"
				? new LlmError("rate_limit", "model provider stream error event", {
						detail: "stream_error",
					})
				: new LlmError("unavailable", "model provider stream error event", {
						detail: "stream_error",
					});
		if (error.status >= 500)
			return new LlmError("unavailable", "model provider failure (HTTP 5xx)", {
				detail: "server_error",
			});
		return new LlmError(
			"invalid_response",
			"model request refused (HTTP 4xx)",
			{
				detail: "client_error",
			},
		);
	}
	if (error instanceof SyntaxError)
		return new LlmError(
			"invalid_response",
			"model provider sent malformed data",
			{
				detail: "malformed_data",
			},
		);
	return new LlmError("unavailable", "model stream failed");
}
