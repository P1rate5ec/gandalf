import type { OutputEvent } from "../../receptionist/types.js";

/**
 * BR-1: a turn's events as a transport reads them. A stream that is given up before its end (the
 * caller cut in, the socket closed) is not unwound where it stands: `cut` aborts the turn's model
 * request, and the turn is run to its own end with its events dropped. So the turn row is stored
 * with the words already sent (the heard prefix can still be reported), the caller's words are
 * kept, and the lock is released by the turn's own clean-up, all without waiting for the model.
 *
 * `return()` answers once the turn has ended. After the last event it does nothing, so closing a
 * stream that was read to its end never touches a later turn.
 */
export function turnStream(
	inner: AsyncGenerator<OutputEvent>,
	cut: () => void,
): AsyncGenerator<OutputEvent> {
	let finished = false;
	const next = async (): Promise<IteratorResult<OutputEvent>> => {
		try {
			const step = await inner.next();
			if (step.done === true) finished = true;
			return step;
		} catch (error) {
			finished = true;
			throw error;
		}
	};
	const giveUp = async (): Promise<IteratorResult<OutputEvent>> => {
		if (!finished) {
			cut();
			try {
				while ((await next()).done !== true) {
					// dropped: nobody is reading
				}
			} catch {
				// the turn failed while nobody was reading; its own clean-up has run
			}
		}
		return { done: true, value: undefined };
	};
	return {
		next,
		return: giveUp,
		throw: async (error: unknown) => {
			await giveUp();
			throw error;
		},
		[Symbol.asyncIterator]() {
			return this;
		},
		async [Symbol.asyncDispose]() {
			await giveUp();
		},
	};
}
