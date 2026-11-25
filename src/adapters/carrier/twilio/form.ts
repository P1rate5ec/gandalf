import type { FormParams } from "../port.js";

/** More fields than any Twilio webhook carries: refused. */
export const MAX_FORM_FIELDS = 200;

function decoded(text: string): string | undefined {
	try {
		return decodeURIComponent(text.replaceAll("+", " "));
	} catch {
		return undefined;
	}
}

/**
 * An application/x-www-form-urlencoded body, strictly: a bad escape, a nameless field or too
 * many fields is undefined (nothing is repaired, because the signature covers every value).
 */
export function parseForm(body: string): FormParams | undefined {
	const out = new Map<string, string[]>();
	if (body === "") return out;
	const parts = body.split("&");
	if (parts.length > MAX_FORM_FIELDS) return undefined;
	for (const part of parts) {
		if (part === "") return undefined;
		const at = part.indexOf("=");
		const name = decoded(at === -1 ? part : part.slice(0, at));
		const value = decoded(at === -1 ? "" : part.slice(at + 1));
		if (name === undefined || value === undefined || name === "")
			return undefined;
		const known = out.get(name);
		if (known === undefined) out.set(name, [value]);
		else known.push(value);
	}
	return out;
}

/** The one value of a field; undefined when it is absent or repeated. */
export function single(params: FormParams, name: string): string | undefined {
	const values = params.get(name);
	return values?.length === 1 ? values[0] : undefined;
}
