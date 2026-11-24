/**
 * The exact text of a payload. An approval is for these bytes and no others: the text is
 * stored, shown to the owner, hashed, and compared again when the act runs (OW-31).
 */
const MAX_DEPTH = 32;

function write(value: unknown, depth: number): string {
	if (depth > MAX_DEPTH) throw new TypeError("payload is nested too deeply");
	if (value === null) return "null";
	switch (typeof value) {
		case "string":
			return JSON.stringify(value);
		case "boolean":
			return value ? "true" : "false";
		case "number":
			if (!Number.isFinite(value))
				throw new TypeError("payload holds a number JSON cannot carry");
			return JSON.stringify(value);
		case "object":
			break;
		default:
			throw new TypeError("payload holds a value JSON cannot carry");
	}
	if (Array.isArray(value))
		return `[${value.map((item) => write(item, depth + 1)).join(",")}]`;
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null)
		throw new TypeError("payload holds an object that is not plain");
	const record = value as Record<string, unknown>;
	const parts = Object.keys(record)
		.filter((key) => record[key] !== undefined)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${write(record[key], depth + 1)}`);
	return `{${parts.join(",")}}`;
}

/** Sorted keys, no spaces; throws a TypeError on anything JSON would drop or change. */
export function canonicalJson(value: unknown): string {
	return write(value, 0);
}

/** Control, format, surrogate, private-use and unassigned characters, and odd spaces. */
const INVISIBLE =
	/(?![\n ])[\p{C}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}]/gu;

/**
 * The payload as the owner reads it: every invisible or direction-changing character is
 * written as `\u{...}`, so what is shown cannot differ from what runs.
 */
export function visibleJson(text: string): string {
	return text.replace(
		INVISIBLE,
		(char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`,
	);
}
