import { Readable } from "node:stream";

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
): Promise<Readable> {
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
			for (const item of head()) yield `${JSON.stringify(item)}\n`;
			let current = first;
			while (current.done !== true) {
				yield `${JSON.stringify(current.value)}\n`;
				try {
					current = await events.next();
				} catch (error) {
					hooks.onError(error);
					yield `${JSON.stringify({ type: "error", code: "internal_error" })}\n`;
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
