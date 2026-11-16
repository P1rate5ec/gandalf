/**
 * Call text placed inside a prompt is data, and it is never built as free text. Each turn is
 * serialised as one JSON object, `{"speaker": "...", "text": "..."}`, on a line of its own, so
 * no character a turn's text holds (a newline, U+2028, U+0085, quotes, a fence's closing tag, a
 * look-alike bracket) can create a line, end the object or close the fence: it stays inside a
 * JSON string. On top of what JSON.stringify escapes, every character that some reader could
 * take as a line break (CR, NEL, LS, PS, the C1 controls) and "<", ">" and "&" are written as
 * \u escapes, so the text between the fence tags holds no raw line break and no tag at all.
 * JSON.parse of each line gives back the text exactly.
 */

const ESCAPED = /[\u0080-\u009f\u2028\u2029<>&]/g;

/** One JSON value on one line, with nothing in it that reads as a line break or a tag. */
export function jsonLine(value: unknown): string {
	return JSON.stringify(value).replace(
		ESCAPED,
		(ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

export interface Turn {
	speaker: string;
	text: string;
}

/** The turns, one JSON object a line, in order (no trailing newline; empty for no turns). */
export function turnLines(turns: readonly Turn[]): string {
	return turns
		.map((t) => jsonLine({ speaker: t.speaker, text: t.text }))
		.join("\n");
}

/** A fenced block: the tag, the lines (if any), the closing tag. */
export function fence(tag: string, body: string): string {
	return body === "" ? `<${tag}>\n</${tag}>` : `<${tag}>\n${body}\n</${tag}>`;
}
