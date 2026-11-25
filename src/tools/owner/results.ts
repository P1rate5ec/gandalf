import { z } from "zod";
import { maskContactData } from "../../domain/safety/mask_contact_data.js";
import type { OwnerToolResult, UntrustedText } from "./types.js";

/** What the owner's record tools share. */

export const uuid = z
	.string()
	.regex(
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
		"an id from a search result",
	);
/** An id, or an empty string for none: no optional parameter is spent (PROVIDER_TOOL_LIMITS). */
export const uuidOrNone = z.union([uuid, z.literal("")]);
export const instant = z.iso.datetime({ offset: true });

/** OW-37: one field is bounded before masking (normalisation is quadratic on mark runs). */
const MAX_FIELD = 8000;

/** Text of a record, masked, ready for the registry's fence. */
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
	untrusted: UntrustedText[][],
): OwnerToolResult => ({ status: "ok", data, untrusted: untrusted.flat() });

export type Settled =
	| { ok: true; value: object }
	| { ok: false; error: { code: string; message?: string } };

/** A service's answer as a tool result; its message is words code wrote. */
export async function settle(
	work: Promise<Settled> | Settled,
): Promise<OwnerToolResult> {
	const done = await work;
	if (!done.ok)
		return {
			status: "refused",
			code: done.error.code,
			...(done.error.message === undefined
				? {}
				: { data: { message: done.error.message } }),
		};
	return {
		status: "ok",
		data: JSON.parse(JSON.stringify(done.value)) as Record<string, unknown>,
	};
}

/** The stored row no longer says what the owner was shown. */
export const CHANGED: OwnerToolResult = {
	status: "refused",
	code: "changed",
	data: { message: "The record does not say that now. Read it again." },
};
export const NOT_FOUND: OwnerToolResult = {
	status: "refused",
	code: "not_found",
};

/** Two texts as the owner reads them: contact data masked, spaces folded. */
export const sameShown = (stored: string, shown: string): boolean => {
	const seen = (text: string) =>
		maskContactData(text.slice(0, MAX_FIELD)).text.replace(/\s+/g, " ").trim();
	return seen(stored) === seen(shown);
};
