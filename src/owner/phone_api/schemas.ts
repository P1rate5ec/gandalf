import { z } from "zod";

/* The bodies the phone sends: strict, bounded, nothing extra (invariant 3). */

export const uuid = z.uuid();
export const sha = z.string().regex(/^[0-9a-f]{64}$/);

export const pairBody = z.strictObject({
	code: z.string().min(1).max(32),
	// The service's own bound (deviceName): 1 to 60 characters once trimmed (review m5).
	device_name: z.string().min(1).max(60),
});
export const decideBody = z.strictObject({
	answer: z.enum(["approve", "decline"]),
	shown_sha256: sha,
});
export const askBody = z.strictObject({
	text: z.string().trim().min(1).max(8000),
	conversation_id: uuid.optional(),
});
export const switchBody = z.strictObject({ on: z.boolean() });
export const numberParam = z.strictObject({
	number: z.coerce.number().int().min(1).max(30),
});
export const idParam = z.strictObject({ id: uuid });
export const afterQuery = z.strictObject({
	after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
});
