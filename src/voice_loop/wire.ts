import { z } from "zod";
import {
	BrainContractError,
	type RefusalKind,
	UNKNOWN_CODE,
} from "./errors.js";

/**
 * The brain API as a transport sees it on the wire: every line and body the contract documents
 * (src/http/brain/app.ts, the route comment), as zod schemas. This file is the client's own
 * copy of the contract and imports nothing from the brain, as a transport in another process or
 * language would have it; tests/unit/voice_loop/wire.test.ts holds the copy to the brain's own types.
 * Objects are strict: a field the contract does not name is a contract error, not ignored.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const duration = z.number().nonnegative();

export const turnMetrics = z.strictObject({
	llm_ttft_ms: duration.nullable(),
	first_sentence_ms: duration.nullable(),
	tool_ms: duration,
	llm_calls: z.number().int().nonnegative(),
	total_ms: duration,
	// The turn's token counts: optional here, so a brain without them is still understood.
	input_tokens: z.number().int().nonnegative().optional(),
	output_tokens: z.number().int().nonnegative().optional(),
	cache_read_tokens: z.number().int().nonnegative().optional(),
	cache_write_tokens: z.number().int().nonnegative().optional(),
});
export type TurnMetrics = z.infer<typeof turnMetrics>;

export const callAction = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("transfer"), target_e164: z.string() }),
	z.strictObject({ kind: z.literal("hangup") }),
	z.strictObject({ kind: z.literal("voicemail") }),
	z.strictObject({
		kind: z.literal("collect_dtmf"),
		terminator: z.literal("#"),
		max_digits: z.number().int().positive(),
	}),
]);
export type CallAction = z.infer<typeof callAction>;

export const REPORT_REFUSAL_CODES = [
	"unknown_turn",
	"not_a_prefix",
	"not_shorter",
	"error",
] as const;

/** The codes an `error` line may carry (src/http/brain/ndjson.ts writes this one). */
export const ERROR_LINE_CODES = ["internal_error"] as const;
type ErrorLineCode = (typeof ERROR_LINE_CODES)[number];

const turnId = z.string().min(1);

export const wireEvent = z.discriminatedUnion("type", [
	/** The first line of POST /v1/calls. `resumed` is present, and true, only for a known call. */
	z.strictObject({
		type: z.literal("call"),
		call_id: z.string().regex(UUID),
		resumed: z.literal(true).optional(),
	}),
	z.strictObject({ type: z.literal("say"), turn_id: turnId, text: z.string() }),
	z.strictObject({ type: z.literal("action"), action: callAction }),
	z.strictObject({
		type: z.literal("turn_end"),
		turn_id: turnId,
		/** What kind of answer was asked for: a hint for the end-of-turn pause; absent is open. */
		expect: z
			.enum(["open", "yes_no", "digits", "spelled", "address", "name"])
			.default("open"),
		metrics: turnMetrics,
	}),
	/** The first line of an input whose carried report was dropped. */
	z.strictObject({
		type: z.literal("spoken_report_refused"),
		code: z.enum(REPORT_REFUSAL_CODES),
	}),
	/**
	 * The last line of a stream that failed after it had begun. Its code is kept only when it is
	 * one the brain documents; any other text becomes `unknown_code`, so nothing the server
	 * chose travels on into a message, a transcript or a report.
	 */
	z.strictObject({
		type: z.literal("error"),
		code: z
			.string()
			.min(1)
			.transform((code): ErrorLineCode | typeof UNKNOWN_CODE =>
				(ERROR_LINE_CODES as readonly string[]).includes(code)
					? (code as ErrorLineCode)
					: UNKNOWN_CODE,
			),
	}),
]);
export type WireEvent = z.infer<typeof wireEvent>;
export type WireEventType = WireEvent["type"];

const EVENT_TYPES: ReadonlySet<string> = new Set<WireEventType>([
	"call",
	"say",
	"action",
	"turn_end",
	"spoken_report_refused",
	"error",
]);

/** Field paths and zod issue codes only: never a value. */
function issuesOf(error: z.ZodError): string {
	return error.issues
		.slice(0, 5)
		.map((issue) => `${issue.path.map(String).join(".")}:${issue.code}`)
		.join(", ");
}

/** One NDJSON value as a documented event, or a BrainContractError. */
export function parseEvent(value: unknown): WireEvent {
	const type = (value as { type?: unknown } | null)?.type;
	if (typeof type !== "string" || !EVENT_TYPES.has(type))
		throw new BrainContractError("unknown_event");
	const parsed = wireEvent.safeParse(value);
	if (!parsed.success)
		throw new BrainContractError(
			"invalid_event",
			`${type}: ${issuesOf(parsed.error)}`,
		);
	return parsed.data;
}

export const CALL_END_REASONS = [
	"caller_hangup",
	"assistant_hangup",
	"transferred",
	"voicemail",
	"limit_reached",
	"provider_failure",
	"internal_failure",
] as const;
export type CallEndReason = (typeof CALL_END_REASONS)[number];

const ids = z.array(z.string());

/** The answer of POST /v1/calls/:id/end. */
export const callSummary = z.strictObject({
	call_id: z.string().regex(UUID),
	end_reason: z.enum(CALL_END_REASONS),
	contact_id: z.string().nullable(),
	lead_ids: ids,
	appointment_ids: ids,
	task_ids: ids,
	product_request_ids: ids,
	is_urgent: z.boolean(),
	turn_count: z.number().int().nonnegative(),
	metrics: z.array(turnMetrics),
	/** Present, and true, when the brain no longer held the call's session (a restart). */
	session_lost: z.literal(true).optional(),
});
export type CallSummary = z.infer<typeof callSummary>;

export const readiness = z.strictObject({
	status: z.enum(["ready", "unavailable"]),
	database: z.enum(["ok", "unavailable"]),
	llm_configured: z.boolean(),
});
export type Readiness = z.infer<typeof readiness>;

export const health = z.strictObject({ status: z.literal("ok") });

/** A refusal's body: a code, and for a 400 the field paths the brain names. */
export const refusalBody = z.looseObject({ code: z.string().min(1).max(64) });

/** A body checked against its schema, or a BrainContractError naming paths only. */
export function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
	const parsed = schema.safeParse(value);
	if (!parsed.success)
		throw new BrainContractError("invalid_body", issuesOf(parsed.error));
	return parsed.data;
}

/**
 * Every refusal the brain documents, by status and code, and what kind it is for a transport.
 * It is also the list of codes that may be named in an error message (`namedCode`).
 */
const REFUSALS: Readonly<Record<string, RefusalKind>> = {
	"202 call_ended": "late_input_kept",
	"400 invalid_request": "invalid_request",
	"400 invalid_json": "invalid_request",
	"401 unauthorized": "unauthorized",
	"404 call_not_found": "call_not_found",
	"404 not_found": "route_not_found",
	"404 turn_not_found": "turn_not_found",
	"409 turn_in_progress": "turn_in_progress",
	"410 call_ended": "call_ended",
	"413 payload_too_large": "invalid_request",
	"415 unsupported_media_type": "invalid_request",
	"422 spoken_not_a_prefix": "spoken_not_a_prefix",
	"422 spoken_not_shorter": "spoken_not_shorter",
	"429 rate_limited": "rate_limited",
	"429 too_many_calls": "too_many_calls",
	"500 internal_error": "server_error",
	"503 database_unavailable": "server_error",
	"503 llm_not_configured": "not_ready",
};

/** The documented refusal a status and code name; undefined for a pair the contract does not hold. */
export function refusalKind(
	status: number,
	code: string,
): RefusalKind | undefined {
	const key = `${status} ${code}`;
	return Object.hasOwn(REFUSALS, key) ? REFUSALS[key] : undefined;
}

const LISTED_CODES: ReadonlySet<string> = new Set(
	Object.keys(REFUSALS).map((key) => key.slice(key.indexOf(" ") + 1)),
);

/** `code` when the contract lists it under any status, otherwise `unknown_code`: safe to print. */
export function namedCode(code: string): string {
	return LISTED_CODES.has(code) ? code : UNKNOWN_CODE;
}
