import { BrainContractError } from "./errors.js";

/**
 * JSON as the brain writes it, and nothing more lenient: UTF-8 that decodes without
 * replacement, no byte-order mark, and no object that names a key twice (JSON.parse would keep
 * the last value and hide the other). Used for every NDJSON line and every JSON body, so the
 * two are read alike. It fails closed with a BrainContractError that carries a byte count only.
 */
export function parseStrictJson(bytes: Uint8Array): unknown {
	const size = `${bytes.length} bytes`;
	let text: string;
	try {
		// `ignoreBOM` keeps a byte-order mark in the text, where JSON.parse then refuses it.
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		);
	} catch {
		throw new BrainContractError("invalid_utf8", size);
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new BrainContractError("malformed_json", size);
	}
	if (namesAKeyTwice(text)) throw new BrainContractError("duplicate_key", size);
	return value;
}

const isSpace = (char: string | undefined): boolean =>
	char === " " || char === "\t" || char === "\n" || char === "\r";

/**
 * Whether any object in `text` names the same key twice. `text` is JSON that already parsed, so
 * the scan only has to find the strings: one followed by a colon is a key of the innermost open
 * object. Keys are compared decoded, so "a" and "a" are the same key.
 */
function namesAKeyTwice(text: string): boolean {
	/** One entry per open container: an object's keys so far, or null for an array. */
	const open: (Set<string> | null)[] = [];
	let at = 0;
	while (at < text.length) {
		const char = text[at];
		if (char === "{") open.push(new Set());
		else if (char === "[") open.push(null);
		else if (char === "}" || char === "]") open.pop();
		else if (char === '"') {
			let end = at + 1;
			while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
			let next = end + 1;
			while (isSpace(text[next])) next += 1;
			if (text[next] === ":") {
				const keys = open.at(-1);
				const key = JSON.parse(text.slice(at, end + 1)) as string;
				if (keys?.has(key) === true) return true;
				keys?.add(key);
			}
			at = end;
		}
		at += 1;
	}
	return false;
}
