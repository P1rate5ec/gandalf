import { EVENTS } from "./lines.js";
import { type SessionCore, type TurnState, wordCount } from "./session_core.js";

/*
 * BR-1: a turn the caller (or a transport that went away) cut short. The turn runs to its end so
 * that its caller words, tool results and row are stored, but from the cut on nothing is said, no
 * further model request is made, and no transfer or hang-up it decided takes effect: the caller is
 * still talking, or is gone and `/end` follows.
 */

/** Passes the model's events through until the turn is cut; a stream that never answers is left. */
export async function* untilCut<T>(
	events: AsyncIterable<T>,
	signal: AbortSignal | undefined,
): AsyncGenerator<T> {
	if (signal === undefined) {
		yield* events;
		return;
	}
	const iterator = events[Symbol.asyncIterator]();
	let onAbort: () => void = () => {};
	const cut = new Promise<"cut">((resolve) => {
		onAbort = () => resolve("cut");
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) resolve("cut");
	});
	try {
		for (;;) {
			const step = await Promise.race([iterator.next(), cut]);
			if (step === "cut" || step.done === true) return;
			yield step.value;
		}
	} finally {
		signal.removeEventListener("abort", onAbort);
		const closing = Promise.resolve(iterator.return?.());
		if (signal.aborted) closing.catch(() => undefined);
		else await closing;
	}
}

/**
 * Settles a cut turn, once: its text is what was sent, its pending hang-up or transfer is undone,
 * a prompt that was not sent whole is no prompt, and the model is told.
 */
export function settleCutTurn(core: SessionCore, turn: TurnState): void {
	if (!turn.interrupted || turn.settledCut) return;
	turn.settledCut = true;
	turn.texts.length = Math.min(turn.texts.length, turn.delivered);
	if (
		!core.ended &&
		turn.actions.some((a) => a.kind === "hangup" || a.kind === "transfer")
	) {
		core.hungUp = turn.before.hungUp;
		core.awaitingTransfer = turn.before.awaitingTransfer;
		core.endReasonOverride = turn.before.endReasonOverride;
	}
	turn.actions.splice(0, turn.actions.length);
	const text = turn.texts.join(" ");
	if (
		turn.promptFor !== undefined &&
		wordCount(text) < turn.promptFor.content_end
	)
		turn.promptFor = undefined;
	if (turn.delivered === 0 && !core.hungUp && !core.awaitingTransfer)
		core.unanswered = true;
	if (core.mode !== "normal") return;
	core.history.rewriteTurn(turn.id, text, true);
	core.history.addEvent(EVENTS.cut_in);
}
