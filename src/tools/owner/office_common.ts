import { z } from "zod";
import { maskContactData } from "../../domain/safety/mask_contact_data.js";
import type { OwnerResult } from "../../services/follow_ups/owner_common.js";
import type { Origin } from "../../services/office/owner_words.js";
import type {
	OwnerToolContext,
	OwnerToolResult,
	UntrustedText,
} from "./types.js";

/** Shared by the back-office tools. Every parameter is required: "" where nothing is meant. */

export const uuid = z
	.string()
	.regex(
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
		"an id from a search result",
	);
export const uuidOrBlank = z.union([uuid, z.literal("")]);
export const amount = z
	.string()
	.max(20)
	.describe("a plain amount such as 1250.00, in the business currency");
export const ownerWords = z
	.string()
	.max(300)
	.describe(
		"the owner's own words that state the amount, copied exactly from their request or answer",
	);

export const blankToUndefined = (value: string): string | undefined =>
	value === "" ? undefined : value;

export const originOf = (ctx: OwnerToolContext): Origin => ({
	kind: "agent",
	task_id: ctx.task_id,
});

const MAX_FIELD = 8000;
/** Text a person or a file wrote, with contact data masked, for the registry's fence. */
export function outside(
	source: string,
	id: string,
	parts: Record<string, string | null | undefined>,
): UntrustedText[] {
	const text = Object.entries(parts)
		.filter(
			([, value]) => value !== null && value !== undefined && value !== "",
		)
		.map(
			([name, value]) =>
				`${name}: ${maskContactData((value ?? "").slice(0, MAX_FIELD)).text}`,
		)
		.join("\n");
	return text === "" ? [] : [{ source, id, text, max_chars: 2000 }];
}

export const found = (
	data: Record<string, unknown>,
	untrusted: UntrustedText[][] = [],
): OwnerToolResult => ({
	status: "ok",
	data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>,
	untrusted: untrusted.flat(),
});

/** A refusal's message is a fixed sentence of the service, so the agent may read it out. */
export async function settle(
	work: Promise<OwnerResult<object>>,
): Promise<OwnerToolResult> {
	const done = await work;
	return done.ok
		? found({ ...done.value })
		: {
				status: "refused",
				code: done.error.code,
				data: { message: done.error.message },
			};
}
