/**
 * The typed failures of the brain transport client. None of them carries a request or response
 * body, a header or the bearer token, and none carries text the server chose: a message holds a
 * reason, a status, and a code only when that code is one the contract lists (wire.ts); anything
 * else is named `unknown_code`. So any of them is safe to print.
 */

/** What stands in a message where the server sent a code the contract does not list. */
export const UNKNOWN_CODE = "unknown_code";

/** Why a response broke the documented contract (src/http/brain/app.ts, the route comment). */
export type ContractReason =
	| "malformed_json"
	/** An object that names the same key twice: which value was meant cannot be known. */
	| "duplicate_key"
	| "invalid_utf8"
	| "truncated_line"
	| "line_too_long"
	| "response_too_large"
	| "unknown_event"
	| "invalid_event"
	| "unexpected_event"
	/** A turn's stream ended without `turn_end` (and without the brain's `error` line): it was cut. */
	| "missing_turn_end"
	| "missing_call_line"
	| "unexpected_content_type"
	| "invalid_body"
	| "unexpected_status";

/** The brain answered, and the answer is not one the contract documents. The client fails closed. */
export class BrainContractError extends Error {
	constructor(
		readonly reason: ContractReason,
		/** Field paths, a byte count or a status: never the offending text. */
		readonly detail?: string,
	) {
		super(
			detail === undefined
				? `brain contract: ${reason}`
				: `brain contract: ${reason} (${detail})`,
		);
		this.name = "BrainContractError";
	}
}

/** Every documented refusal, by what a transport does about it. */
export type RefusalKind =
	| "unauthorized"
	| "rate_limited"
	| "too_many_calls"
	| "call_not_found"
	/** 404 `not_found`: the brain has no such route (a transport built against another version). */
	| "route_not_found"
	| "turn_not_found"
	| "turn_in_progress"
	| "spoken_not_a_prefix"
	| "spoken_not_shorter"
	/** 202: the call had ended; the input was screened and kept, nothing will be spoken. */
	| "late_input_kept"
	/** 410: the call ended longer ago than the grace; the input was refused. */
	| "call_ended"
	| "invalid_request"
	| "not_ready"
	| "server_error";

/** The brain refused the request with a documented status and code. */
export class BrainRefusedError extends Error {
	constructor(
		readonly kind: RefusalKind,
		readonly status: number,
		readonly code: string,
		/** The `retry-after` of a 429, in seconds, when the brain sent one. */
		readonly retry_after_s?: number,
	) {
		super(`brain refused: ${kind} (${status} ${code})`);
		this.name = "BrainRefusedError";
	}
}

/** No usable answer arrived: the connection failed, the deadline passed or the caller aborted. */
export class BrainTransportError extends Error {
	constructor(
		readonly kind: "network" | "timeout" | "aborted",
		/** The class name of the underlying error; never its message (it may hold a URL). */
		readonly cause_class?: string,
	) {
		super(
			cause_class === undefined
				? `brain transport: ${kind}`
				: `brain transport: ${kind} (${cause_class})`,
		);
		this.name = "BrainTransportError";
	}
}
