import type { PauseStrength, SpeechRendering } from "./types.js";

/**
 * ONE example of a serialiser, kept apart from the core: the rendering as SSML, with each
 * abstract pause as a `<break>`. The core knows no vendor format; a transport adapter for a
 * particular speech engine writes its own serialiser over `segments[].pieces` the same way.
 */

const BREAK_STRENGTH: Readonly<Record<PauseStrength, string>> = {
	short: "medium",
	long: "strong",
};
const ESCAPES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&apos;",
};

function escapeXml(text: string): string {
	return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

export function toSsml(result: SpeechRendering): string {
	let body = "";
	for (const segment of result.segments) {
		for (const piece of segment.pieces) {
			body +=
				piece.kind === "words"
					? escapeXml(piece.text)
					: `<break strength="${BREAK_STRENGTH[piece.strength]}"/>`;
		}
	}
	return `<speak>${body}</speak>`;
}
