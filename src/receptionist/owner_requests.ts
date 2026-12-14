import { ownerLineProblem } from "../domain/safety/owner_line.js";
import type { PendingLiveRequest } from "../services/live_requests.js";
import { hangUp } from "./fallback_flow.js";
import { EVENTS, LINES } from "./lines.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { OutputEvent } from "./types.js";

/*
 * The owner's word into this live call (D-165, invariant 1 and 3). The owner's side writes a
 * request row; this reads the call's open requests at a turn (deps.live_requests, a services port
 * over the database: no owner code is imported) and acts on each one by fixed rules:
 *
 * - say: the owner's line, text only, at most 300 characters, said as a message from the team
 *   after the same checks every model sentence passes (the spoken-claims guard against this call's
 *   ledger), with no card number and no control character. A line that fails is not said: refused
 *   with a code the owner sees.
 * - wrap_up: "I'll call them back now". A fixed polite close, and the call ends (assistant
 *   hang-up). The callback task is the owner side's, made when he asked.
 * - take_over / hand_back: web chat only. While the owner holds the chat, the assistant answers
 *   nothing (an emergency still gets its safety script first: the screen runs before this).
 *
 * Only in normal mode, with a call row, before the call was hung up: otherwise the requests wait,
 * and the owner's view shows them as not reached when the call ends. A failure to read or write
 * here never costs the caller the turn: it is logged by class and the turn goes on.
 */

export type OwnerTurn = "ended" | "none";

function warn(core: SessionCore, event: string, error: unknown): void {
	core.deps.logger?.warn(
		{
			call_id: core.callId,
			event,
			error_class:
				error instanceof Error ? error.constructor.name : typeof error,
		},
		event,
	);
}

async function settle(
	core: SessionCore,
	request: PendingLiveRequest,
	outcome: "said" | "refused",
	reason?: string,
): Promise<void> {
	try {
		await core.deps.live_requests?.settle(
			request.id,
			core.callId,
			outcome,
			reason,
		);
	} catch (error) {
		warn(core, "owner_request_settle_failed", error);
	}
}

/** Runs the call's open owner requests, oldest first. "ended": the call was wrapped up. */
export async function* ownerRequestsTurn(
	core: SessionCore,
	turn: TurnState,
): AsyncGenerator<OutputEvent, OwnerTurn> {
	const port = core.deps.live_requests;
	if (
		port === undefined ||
		core.mode !== "normal" ||
		core.callId === "" ||
		core.hungUp ||
		core.pendingSpool
	)
		return "none";
	let open: PendingLiveRequest[];
	try {
		open = await port.pending(core.callId);
	} catch (error) {
		warn(core, "owner_requests_unreadable", error);
		return "none";
	}
	for (const request of open) {
		switch (request.kind) {
			case "say": {
				const problem =
					request.text === null
						? "empty"
						: ownerLineProblem(request.text, core.ledger);
				if (problem !== undefined || request.text === null) {
					await settle(core, request, "refused", problem);
					break;
				}
				const line = request.text.trim();
				yield* core.speakCode(turn, [
					core.isText ? LINES.owner_line_text(line) : LINES.owner_line(line),
				]);
				core.history.addEvent(EVENTS.owner_line);
				await settle(core, request, "said");
				break;
			}
			case "wrap_up": {
				yield* core.speakCode(turn, [
					core.isText ? LINES.owner_wrap_up_text : LINES.owner_wrap_up,
				]);
				await settle(core, request, "said");
				hangUp(core, turn);
				return "ended";
			}
			case "take_over": {
				if (!core.isText) {
					await settle(core, request, "refused", "not_chat");
					break;
				}
				if (!core.ownerHolds) {
					core.ownerHolds = true;
					yield* core.speakCode(turn, [LINES.owner_joined]);
					core.history.addEvent(EVENTS.owner_joined);
				}
				await settle(core, request, "said");
				break;
			}
			case "hand_back": {
				if (!core.isText || !core.ownerHolds) {
					await settle(
						core,
						request,
						"refused",
						core.isText ? "not_held" : "not_chat",
					);
					break;
				}
				core.ownerHolds = false;
				yield* core.speakCode(turn, [LINES.owner_left]);
				core.history.addEvent(EVENTS.owner_left);
				await settle(core, request, "said");
				break;
			}
			default:
				await settle(core, request, "refused", "unknown_kind");
		}
	}
	return "none";
}
