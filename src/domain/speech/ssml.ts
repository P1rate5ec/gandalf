import type { PauseStrength, SpeechRendering } from "./types.js";

/**
 * ONE example of a serialiser, kept apart from the core: the rendering as SSML, with each
 * abstract pause as a `<break>`. The core knows no vendor format; a transport adapter for a
 * particular speech engine writes its own serialiser over `segments[].pieces` the same way.
 *
 * With `marks`, a `<mark name="s<index>"/>` follows each segment that holds a letter or digit.
 * An engine that reports the last mark it played gives the transport a segment index `i`;
 * `sourcePrefixForSegments(result, i + 1)` is then the written text to report as heard.
 */

const BREAK_STRENGTH: Readonly<Record<PauseStrength, string>> = {
	short: "medium",
	long: "strong",
};
const ESCAPES: ReadonlyMap<string, string> = new Map([
	["&", "&amp;"],
	["<", "&lt;"],
	[">", "&gt;"],
	['"', "&quot;"],
	["'", "&apos;"],
]);

function escapeXml(text: string): string {
	return text.replace(/[&<>"']/g, (char) => ESCAPES.get(char) ?? char);
}

export function toSsml(
	result: SpeechRendering,
	{ marks = false }: { readonly marks?: boolean } = {},
): string {
	let body = "";
	for (const [index, segment] of result.segments.entries()) {
		for (const piece of segment.pieces) {
			body +=
				piece.kind === "words"
					? escapeXml(piece.text)
					: `<break strength="${BREAK_STRENGTH[piece.strength]}"/>`;
		}
		if (marks && segment.spokenContentEnd > segment.spokenStart)
			body += `<mark name="s${index}"/>`;
	}
	return `<speak>${body}</speak>`;
}
