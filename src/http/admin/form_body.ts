/*
 * The fields of a plain form, as the pages post them. A field sent twice keeps its last value, as
 * before, and the fields are marked so: an answer that must be exact (the tasks and leads acts,
 * F-03a) refuses a doubled field instead of guessing which value was meant.
 */

const REPEATED: unique symbol = Symbol("a field was sent twice");

export function parseFormBody(text: string): Record<string, string> {
	const fields: Record<string, string> = {};
	let repeated = false;
	for (const [key, value] of new URLSearchParams(text)) {
		if (Object.hasOwn(fields, key)) repeated = true;
		fields[key] = value;
	}
	if (repeated)
		Object.defineProperty(fields, REPEATED, { value: true, enumerable: false });
	return fields;
}

/** True when the body came from parseFormBody with a field sent twice. */
export const hasRepeatedField = (body: unknown): boolean =>
	typeof body === "object" && body !== null && REPEATED in body;
