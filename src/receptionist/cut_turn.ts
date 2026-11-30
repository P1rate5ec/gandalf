import { TRANSFER_WITHDRAWN } from "../services/transfers.js";
import { isDatabaseUnavailable } from "./dependency_error.js";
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
	// P6b-1 fix round 1: the carrier never gets this transfer; its request must not stay "under way".
	// P6b-1c: the session itself knows which request rows it withdrew, whatever the database does.
	if (
		turn.actions.some((a) => a.kind === "transfer") ||
		core.decidedTransfers.length > 0
	) {
		turn.transferWithdrawn = true;
		for (const id of core.decidedTransfers.splice(0)) {
			turn.withdrawnRequests.push(id);
			core.withdrawnTransfers.add(id);
		}
	}
	turn.actions.splice(0, turn.actions.length);
	const text = turn.texts.join(" ");
	if (
		turn.promptFor !== undefined &&
		wordCount(text) < turn.promptFor.content_end
	)
		turn.promptFor = undefined;
	if (!turn.saidSomething && !core.hungUp && !core.awaitingTransfer)
		core.unanswered = true;
	if (core.mode !== "normal") return;
	core.history.rewriteTurn(turn.id, text, true);
	core.history.addEvent(EVENTS.cut_in);
}

/**
 * P6b-1 fix round 1: a cut turn whose transfer action was dropped writes `transfer_withdrawn`
 * once, so the call's transfer guard (services/transfers.ts) no longer counts that request as
 * under way and a later transfer_to_human is decided afresh (invariant 7). An outage while
 * writing it is the next turn's (pending spool).
 *
 * P6b-1c: any other failure (a statement timeout, a read-only database) is logged by class
 * only. This session already holds the withdrawn request rows (settleCutTurn), so its own
 * later request is still decided afresh; another session of the call, which cannot know, keeps
 * treating the row as under way. When the session does not know which request it withdrew
 * (its transfer came from a stored tool result), nothing could clear the guard for it, so the
 * call goes to the controlled fallback instead (pending spool), never to "already connecting".
 */
export async function recordWithdrawnTransfer(
	core: SessionCore,
	turn: TurnState,
): Promise<void> {
	if (!turn.transferWithdrawn) return;
	turn.transferWithdrawn = false;
	try {
		await core.audit(TRANSFER_WITHDRAWN, { cause: "turn_cut" });
	} catch (error) {
		if (isDatabaseUnavailable(error)) {
			if (!core.ended) core.pendingSpool = true;
			return;
		}
		core.deps.logger?.warn(
			{
				call_id: core.callId,
				event: "transfer_withdrawn_unrecorded",
				error_class: error instanceof Error ? error.name : typeof error,
			},
			"a cut transfer could not be recorded as withdrawn",
		);
		if (turn.withdrawnRequests.length === 0 && !core.ended)
			core.pendingSpool = true;
	}
}
