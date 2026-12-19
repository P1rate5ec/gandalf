import { holdsCardNumber, mayBeCardAddress } from "./card_address.js";
import { DRAFT_FLAGGED, type DraftFlag } from "./draft_check.js";
import type { Verdict } from "./judge.js";

/*
 * The last look before a message to a customer is handed to a provider (FL-339, D-180), by the
 * one rule that decides what the owner is shown (card_address.ts): words, a subject or an address
 * that may hold a card number never go (invariant 6). It is asked only of a message that would
 * otherwise go, and of exactly what would be handed over. A check that cannot be made refuses
 * (invariant 7).
 */

/** Why it did not go; kept on the delivery's row and the message's. */
export const MAY_HOLD_CARD = "may_hold_card";

export interface Leaving {
	readonly address: string;
	readonly body: string;
	readonly subject?: string | undefined;
}

export function leavesWithCard(message: Leaving): boolean {
	try {
		return (
			mayBeCardAddress(message.address) ||
			holdsCardNumber(message.subject ?? null, message.body)
		);
	} catch {
		return true;
	}
}

/** The verdict after the last look: a `send` that may carry a card number is a `block`. */
export function lastLook(verdict: Verdict, message: Leaving): Verdict {
	if (verdict.kind !== "send") return verdict;
	return leavesWithCard(message)
		? { kind: "block", reason: MAY_HOLD_CARD }
		: verdict;
}

/** What the owner is told when the worker stops a message; no name, no address, no words of it. */
export function stoppedWords(
	reason: string,
	channel: string,
	flags: readonly DraftFlag[] = [],
): { title: string; body: string } | undefined {
	if (reason === MAY_HOLD_CARD)
		return {
			title: "A message was not sent: it may hold a card number",
			body: `A message by ${channel} was about to go, and its words or its address may hold a card number. It was stopped and will not be sent; nothing of it is shown here. If this person still needs an answer, write a new message.`,
		};
	if (reason === DRAFT_FLAGGED)
		return {
			title: "An automatic message was not sent: look at its words",
			body: `An automatic message by ${channel} was stopped and will not be sent. ${flags.map((flag) => flag.why).join(" ")} Change the words of its template, or allow the address or number in config/business (messaging).`,
		};
	return undefined;
}
