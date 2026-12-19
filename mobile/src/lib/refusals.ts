import { isApiError } from "../api/client";

/**
 * The computer's refusals, in plain words (contract v1 as built and v2). A refusal always means
 * nothing was done. Where the office sends its own plain sentence (a step that isn't allowed), that
 * sentence is shown instead.
 */
export const REFUSAL_WORDS: Record<string, string> = {
	changed: "It changed since you looked. Nothing was done; look at the new version.",
	not_found: "That isn't on the computer any more. Nothing was done.",
	already_answered: "That was already answered, on the computer or another phone. Nothing was done.",
	unavailable: "The computer can't answer this right now. Nothing was done; try again in a minute.",
	holds_card: "These words hold a card number, so they can't be answered from the phone. Answer it on the computer.",
	expired: "It ran out before you answered. Nothing was done.",
	bad_words: "Those words can't be used: too long, odd characters, or a card number. Nothing was saved.",
	no_address: "This contact has no number or email for that. Nothing was written.",
	has_document: "This message carries a document. Change the document on the computer instead.",
	not_open: "That task isn't open any more.",
	refused: "The computer refused this. Nothing was done. Look at it on the computer.",
	assistant_off: "The assistant is off on the computer. Turn it on there, then ask again.",
	photos_off: "Photos are off on the computer. Nothing was added.",
	too_big: "That photo is over 8 MB even after making it smaller. Try another.",
	not_a_photo: "That isn't a photo the computer can read (JPEG, PNG or WebP). Nothing was added.",
	payments_off: "Online payment isn't set up on the computer, so no pay link can be made. Nothing was done.",
	provider_failed: "The payment provider couldn't make the page just now. Nothing was sent; try again in a minute.",
	unsupported_currency: "The phone can't record a payment in this currency: the office keeps hundredths. Record it on the computer. Nothing was done.",
	invalid_input: "The computer didn't accept those details. Nothing was done.",
	no_hold_end: "Say until when it is held: a time still to come.",
	not_enough: "There aren't that many for sale.",
	offline: "Can't reach your computer. Nothing was sent.",
	no_answer: "The computer didn't answer in time, so the phone can't tell whether it was done. Look again before trying it again.",
	rate_limited: "The computer is getting too many requests from this phone. Wait a few seconds and try again. Nothing was done.",
	wrong_host: "The computer doesn't answer to the name this phone uses. Pair again with the address pnpm phone:pair shows. Nothing was done.",
};

/** Codes where the computer's own sentence says more than ours. */
const SERVER_SAYS = new Set(["invalid_transition", "not_allowed", "invalid_input", "not_enough", "no_hold_end", "urgent_call", "no_number"]);

export function refusalWords(e: unknown): string {
	if (isApiError(e)) {
		if (e.kind === "offline") return e.code === "no_answer" ? REFUSAL_WORDS.no_answer! : REFUSAL_WORDS.offline!;
		if (SERVER_SAYS.has(e.code) && e.message) return `${e.message} Nothing was done.`;
		const ours = REFUSAL_WORDS[e.code];
		if (ours) return ours;
		return `${e.message} Nothing was done.`;
	}
	return "Something went wrong on the phone. Nothing was done.";
}
