/**
 * Text helpers of the esbuild reader (split out of esbuild_reader.ts, sweep SB-3; no change of
 * behaviour): esbuild's error messages, its line numbering, and blanking the located arguments
 * of a source text. See esbuild_reader.ts.
 */
import type { Location, Message } from "./esbuild_types.js";

/** A `#!` line is not code; it is blanked (same length, so offsets keep) before the word scan. */
export function withoutHashbang(code: string): string {
	return code.startsWith("#!")
		? code.replace(/^#![^\n]*/, (line) => " ".repeat(line.length))
		: code;
}

export function errorsOf(error: unknown): Message[] {
	const errors = (error as { errors?: unknown }).errors;
	return Array.isArray(errors) ? (errors as Message[]) : [];
}

/** esbuild's lines (1-based; \n, \r\n, \r, U+2028, U+2029) as [start, end) offsets. */
function lineSpans(text: string): Array<[number, number]> {
	const spans: Array<[number, number]> = [];
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029") {
			spans.push([start, i]);
			if (c === "\r" && text[i + 1] === "\n") i++;
			start = i + 1;
		}
	}
	spans.push([start, text.length]);
	return spans;
}

/** Replace each located argument (bytes on its line) by `_` plus its line breaks. */
export function blankSpans(
	text: string,
	locations: readonly Location[],
): string | undefined {
	const lines = lineSpans(text);
	const cuts: Array<[number, number]> = [];
	for (const loc of locations) {
		const span = lines[loc.line - 1];
		if (span === undefined) return undefined;
		const lineText = text.slice(span[0], span[1]);
		if (lineText !== loc.lineText) return undefined;
		const from = span[0] + charsIn(lineText, loc.column);
		let to = from;
		let bytes = 0;
		while (to < text.length && bytes < loc.length) {
			const cp = text.codePointAt(to) as number;
			bytes += Buffer.byteLength(String.fromCodePoint(cp));
			to += cp > 0xffff ? 2 : 1;
		}
		if (bytes !== loc.length) return undefined;
		cuts.push([from, to]);
	}
	let out = text;
	for (const [from, to] of cuts.sort((a, b) => b[0] - a[0])) {
		const breaks = out.slice(from, to).replace(/[^\n\r\u2028\u2029]/g, "");
		out = `${out.slice(0, from)}_${breaks}${out.slice(to)}`;
	}
	return out;
}

/** The number of UTF-16 units in the first `bytes` UTF-8 bytes of `line`. */
function charsIn(line: string, bytes: number): number {
	let used = 0;
	let i = 0;
	while (i < line.length && used < bytes) {
		const cp = line.codePointAt(i) as number;
		used += Buffer.byteLength(String.fromCodePoint(cp));
		i += cp > 0xffff ? 2 : 1;
	}
	return i;
}
