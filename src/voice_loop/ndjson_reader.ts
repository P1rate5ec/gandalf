import { BrainContractError } from "./errors.js";
import { parseStrictJson } from "./strict_json.js";

/**
 * Reads a byte stream as NDJSON: one parsed JSON value per line feed-terminated line, as the
 * lines arrive. It works on bytes, so a character split across two chunks is never decoded in
 * halves, and it fails closed with a BrainContractError instead of skipping anything:
 *
 * - a line that is not JSON (an empty line included): `malformed_json`;
 * - a line that ends in a carriage return (CRLF): `malformed_json`. Decided 2026-11-21: the
 *   brain ends every line with a line feed alone (src/http/brain/ndjson.ts), so a carriage
 *   return means something between the brain and the transport rewrote the stream;
 * - a byte-order mark, anywhere: `malformed_json` (it is not skipped);
 * - an object that names a key twice: `duplicate_key` (strict_json.ts);
 * - bytes that are not UTF-8: `invalid_utf8`;
 * - a body that ends inside a line: `truncated_line` (the brain ends every line with a line
 *   feed, so a missing one means the stream was cut);
 * - a line over `max_line_bytes`, refused as soon as that many bytes arrived without a line
 *   feed: `line_too_long`;
 * - a body over `max_response_bytes` in total: `response_too_large`.
 *
 * Lines complete before the failure are delivered first. What a value means is the caller's
 * business (wire.ts).
 */
export interface NdjsonLimits {
	/** The longest line accepted, in bytes, its line feed not counted. */
	readonly max_line_bytes: number;
	/** The most bytes read from one response. */
	readonly max_response_bytes: number;
}

/** A `say` line holds one sentence; a turn holds a few dozen lines at most. */
export const DEFAULT_NDJSON_LIMITS: NdjsonLimits = {
	max_line_bytes: 64 * 1024,
	max_response_bytes: 1024 * 1024,
};

const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;

/** One line as a JSON value; a line that ends in a carriage return is not one the brain wrote. */
function parseLine(line: Uint8Array): unknown {
	if (line.at(-1) === CARRIAGE_RETURN)
		throw new BrainContractError(
			"malformed_json",
			`${line.length} bytes, ending in a carriage return`,
		);
	return parseStrictJson(line);
}

function joined(parts: readonly Uint8Array[], length: number): Uint8Array {
	if (parts.length === 1) return parts[0] as Uint8Array;
	const whole = new Uint8Array(length);
	let at = 0;
	for (const part of parts) {
		whole.set(part, at);
		at += part.length;
	}
	return whole;
}

export async function* readNdjson(
	chunks: AsyncIterable<Uint8Array>,
	limits: NdjsonLimits = DEFAULT_NDJSON_LIMITS,
): AsyncGenerator<unknown> {
	/** The pieces of the line being read, and their total length. */
	let pending: Uint8Array[] = [];
	let pendingBytes = 0;
	let total = 0;
	for await (const received of chunks) {
		// Bytes past the total bound are never looked at; lines that ended before it still count.
		const room = limits.max_response_bytes - total;
		const over = received.length > room;
		const chunk = over ? received.subarray(0, Math.max(0, room)) : received;
		total += received.length;
		let start = 0;
		for (;;) {
			const feed = chunk.indexOf(LINE_FEED, start);
			const end = feed === -1 ? chunk.length : feed;
			if (pendingBytes + (end - start) > limits.max_line_bytes)
				throw new BrainContractError(
					"line_too_long",
					`over ${limits.max_line_bytes} bytes`,
				);
			if (end > start) {
				pending.push(chunk.subarray(start, end));
				pendingBytes += end - start;
			}
			if (feed === -1) break;
			yield parseLine(joined(pending, pendingBytes));
			pending = [];
			pendingBytes = 0;
			start = feed + 1;
		}
		if (over)
			throw new BrainContractError(
				"response_too_large",
				`over ${limits.max_response_bytes} bytes`,
			);
	}
	if (pendingBytes > 0)
		throw new BrainContractError("truncated_line", `${pendingBytes} bytes`);
}
