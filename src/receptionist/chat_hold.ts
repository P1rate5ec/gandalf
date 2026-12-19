import { settleCardWithdrawals } from "./card_withdrawal.js";
import { EVENTS } from "./lines.js";
import { buildTurnContext } from "./prompt.js";
import type { SessionCore } from "./session_core.js";

/*
 * D-175: a web chat the owner holds, across a brain restart. Who holds a chat is durable in the
 * call's own rows (the take-over and hand-back requests the brain carried out); a session's
 * `ownerHolds` is only this process's copy of it.
 *
 * - suspend (shutdown): a held chat with nothing owed to storage is dropped without ending its
 *   call row, so the next process can take it up. Everything else is ended as before.
 * - resume (start-up): a new session takes up that open call row instead of greeting. It says
 *   nothing, makes no row, and starts held, so the model stays quiet until the owner hands back.
 *   What only memory held is gone (the model's history, the fact ledger, an open read-back: the
 *   start-up orphan pass closes those); the stored words are still in the call's turns.
 */

/** True once this fresh session stands in for the held chat `call_id`; false changes nothing. */
export async function resumeHeldChat(
	core: SessionCore,
	call_id: string,
): Promise<boolean> {
	const port = core.deps.live_requests;
	if (!core.isText || core.greeted || port?.held === undefined) return false;
	const chat = await port.held(call_id);
	if (
		chat === undefined ||
		chat.call_id !== call_id ||
		chat.provider !== core.params.provider ||
		chat.provider_call_id !== core.params.provider_call_id
	)
		return false;
	const { services } = core;
	core.greeted = true;
	core.callId = chat.call_id;
	core.callerId = chat.from_e164;
	core.fallback.setCallerId(chat.from_e164);
	core.startedAtMs = chat.started_at.getTime();
	// The disclosure was this call's own; one that was never spoken is still owed.
	core.disclosureSpoken = chat.ai_disclosed;
	core.history.addEvent(
		buildTurnContext(services.config, services.clock.now()),
	);
	core.ownerHolds = true;
	core.history.addEvent(EVENTS.owner_joined);
	await core.audit("chat_hold_resumed", {});
	return true;
}

/** Whether this session may be dropped at a shutdown with its call row left open. */
export async function suspendHeldChat(core: SessionCore): Promise<boolean> {
	if (
		!core.isText ||
		!core.ownerHolds ||
		core.mode !== "normal" ||
		core.callId === "" ||
		core.hungUp ||
		core.ended ||
		core.pendingSpool ||
		core.awaitingTransfer ||
		core.numberNotKept ||
		core.deps.live_requests?.held === undefined
	)
		return false;
	try {
		// A card's digits leave storage now: the next process does not know what is owed.
		await settleCardWithdrawals(core);
		if (core.owedWithdrawals.length > 0) return false;
		// The record must agree, or the next process would not take the chat up.
		if ((await core.deps.live_requests.held(core.callId)) === undefined)
			return false;
		await core.audit("chat_hold_suspended", {});
		return true;
	} catch {
		return false;
	}
}
