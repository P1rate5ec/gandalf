import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { FastifyReply } from "fastify";

const NDJSON = "application/x-ndjson; charset=utf-8";

/** A 200 NDJSON answer: no caching, no proxy buffering (moved from app.ts, unchanged). */
export function ndjsonReply(reply: FastifyReply): FastifyReply {
	return reply
		.code(200)
		.header("content-type", NDJSON)
		.header("cache-control", "no-store")
		.header("x-accel-buffering", "no");
}

/**
 * One NDJSON line: JSON.stringify never emits a raw line feed or carriage return
 * inside a value, and U+2028 / U+2029 (line terminators for some readers) are
 * escaped as well, so caller text or tool output can never produce an extra line.
 */
export function ndjsonLine(value: unknown): string {
	return `${JSON.stringify(value)
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029")}\n`;
}

/**
 * Turns an async sequence of events into a flushed NDJSON byte stream. The first event
 * is awaited before the response starts, so a failure before any output becomes a
 * normal error response. A failure after output ends the stream with an error line.
 * `onDone` always runs (finished, failed or the client went away).
 */
export async function ndjsonStream(
	head: () => readonly unknown[],
	events: AsyncIterator<unknown>,
	hooks: {
		onError(error: unknown): void;
		onDone(): void;
	},
	/** The response's socket: a client gone before the first event gives the turn up (BR-1). */
	socket?: Pick<ServerResponse, "once" | "writableEnded">,
): Promise<Readable> {
	socket?.once("close", () => {
		if (!socket.writableEnded)
			void Promise.resolve(events.return?.()).catch(() => undefined);
	});
	let first: IteratorResult<unknown>;
	try {
		first = await events.next();
	} catch (error) {
		hooks.onDone();
		throw error;
	}
	let released = false;
	const release = async (): Promise<void> => {
		if (released) return;
		released = true;
		try {
			await events.return?.();
		} catch {
			// the iterator is being abandoned; nothing useful to do
		}
		hooks.onDone();
	};
	async function* lines(): AsyncGenerator<string> {
		try {
			for (const item of head()) yield ndjsonLine(item);
			let current = first;
			while (current.done !== true) {
				yield ndjsonLine(current.value);
				try {
					current = await events.next();
				} catch (error) {
					hooks.onError(error);
					yield ndjsonLine({ type: "error", code: "internal_error" });
					return;
				}
			}
		} finally {
			await release();
		}
	}
	const stream = Readable.from(lines(), { objectMode: false });
	// A client that disconnects before the generator starts never reaches its finally.
	stream.once("close", () => {
		void release();
	});
	return stream;
}
