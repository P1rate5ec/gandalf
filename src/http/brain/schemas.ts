import { z } from "zod";
import { CALL_END_REASONS } from "../../domain/shared/enums.js";
import { BrainHttpError } from "./errors.js";

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_SPEECH_CHARS = 2000;
export const MAX_DTMF_DIGITS = 32;

export const startCallBody = z.strictObject({
	provider: z.string().min(1).max(64),
	provider_call_id: z.string().min(1).max(256),
	/**
	 * Any string a transport sends (a carrier may legitimately send "anonymous", a SIP
	 * URI, or nothing). The brain accepts it and normalises it to null unless it is a
	 * valid E.164 number (H-1, services/caller_id.ts); it is never an identity otherwise.
	 */
	from_e164: z.string().max(256).nullable().optional(),
	to_e164: z.string().max(256).nullable().optional(),
});

/** What the caller heard of a turn (K-07). The 16 000-character cap is a transport bound. */
export const spokenBody = z.strictObject({
	turn_id: z.string().min(1).max(64),
	text: z.string().max(16_000),
	was_interrupted: z.boolean(),
});

/**
 * Every variant may carry the previous turn's report, applied first under the turn lock.
 * `interrupt` (BR-1): the caller spoke over the running turn; it is cut and this input answered.
 */
export const callerInputBody = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("speech"),
		text: z.string().min(1).max(MAX_SPEECH_CHARS),
		confidence: z.number().min(0).max(1).optional(),
		spoken: spokenBody.optional(),
		interrupt: z.boolean().optional(),
	}),
	z.strictObject({
		kind: z.literal("dtmf"),
		digits: z
			.string()
			.min(1)
			.max(MAX_DTMF_DIGITS)
			.regex(/^[0-9*#]+$/),
		spoken: spokenBody.optional(),
		interrupt: z.boolean().optional(),
	}),
	z.strictObject({
		kind: z.literal("silence"),
		spoken: spokenBody.optional(),
		interrupt: z.boolean().optional(),
	}),
]);

export const transferResultBody = z.strictObject({
	result: z.enum(["connected", "failed"]),
});

export const endBody = z.strictObject({ reason: z.enum(CALL_END_REASONS) });

/** Validates a request body; failures name field paths and zod issue codes only, never the values. */
export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
	const result = schema.safeParse(body);
	if (result.success) return result.data;
	throw new BrainHttpError(400, "invalid_request", {
		issues: result.error.issues.slice(0, 10).map((issue) => ({
			path: issue.path.map(String).join("."),
			code: issue.code,
		})),
	});
}
