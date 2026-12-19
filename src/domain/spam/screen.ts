import type { EmergencyLexicon } from "../safety/emergency_lexicon.js";
import {
	normalizeForMatching,
	screenForEmergency,
} from "../safety/emergency_screen.js";
import { normalizeSpokenText } from "../safety/normalize_text.js";
import { SPAM_PHRASES } from "./phrases.js";
import type { SpamReason } from "./reasons.js";

/*
 * Is an ended call spam (lane leadintake, D-188)? Pure and deterministic: no model decides it.
 *
 * An emergency always wins: a call that was urgent, that heard the emergency script, or whose
 * caller said anything the emergency lexicon matches is never spam, whatever else is true, a
 * blocked number included.
 *
 *   blocked_number  the owner blocked this caller ID and the call left nothing behind (FL-413: a
 *                   lead, task or request it left is never hidden from the owner's lists).
 *   spam_phrase     a short call that left nothing behind (no contact, lead, visit or request, and
 *                   the caller did not ask for a person) in which the caller said a spam phrase.
 *   repeat_caller   such a call, from a number whose earlier calls in the window also left
 *                   nothing, at least `repeat_calls` of them.
 */

/** A call with more caller turns than this is somebody talking to us (as in L-18). */
export const SPAM_MAX_CALLER_TURNS = 4;

export interface SpamScreenInput {
	readonly caller_texts: readonly string[];
	readonly lexicon: EmergencyLexicon;
	readonly urgent: boolean;
	readonly emergency_delivered: boolean;
	readonly blocked: boolean;
	/** Nothing was recorded for this call and its caller is not a known contact. */
	readonly left_nothing: boolean;
	readonly asked_for_human: boolean;
	/** Earlier calls from this caller ID in the window that left nothing. */
	readonly earlier_empty_calls: number;
	readonly repeat_calls: number;
	readonly extra_phrases?: readonly string[];
}

/** The spam phrases said in a text, each once. */
export function spamPhrasesIn(
	text: string,
	extra: readonly string[] = [],
): string[] {
	const haystack = ` ${normalizeForMatching(normalizeSpokenText(text))} `;
	const found: string[] = [];
	for (const phrase of [...SPAM_PHRASES, ...extra]) {
		const key = normalizeForMatching(phrase);
		if (key !== "" && haystack.includes(` ${key} `) && !found.includes(phrase))
			found.push(phrase);
	}
	return found;
}

export function screenForSpam(input: SpamScreenInput): SpamReason | undefined {
	if (input.urgent || input.emergency_delivered) return undefined;
	if (
		input.caller_texts.some(
			(text) => screenForEmergency(text, input.lexicon).is_emergency,
		)
	)
		return undefined;
	// FL-413: only a call that left nothing; a lead, task or request from a blocked number stays listed.
	if (!input.left_nothing) return undefined;
	if (input.blocked) return "blocked_number";
	if (
		input.asked_for_human ||
		input.caller_texts.length > SPAM_MAX_CALLER_TURNS
	)
		return undefined;
	if (
		input.caller_texts.some(
			(text) => spamPhrasesIn(text, input.extra_phrases).length > 0,
		)
	)
		return "spam_phrase";
	if (
		Number.isSafeInteger(input.repeat_calls) &&
		input.repeat_calls > 0 &&
		input.earlier_empty_calls >= input.repeat_calls
	)
		return "repeat_caller";
	return undefined;
}

/**
 * Tasks the receptionist makes for a call only after it was screened and found not to be spam
 * (src/receptionist/finalize.ts). They are not something the caller left: an earlier call that has
 * only these still counts as empty for `repeat_caller` (FL-414).
 */
export const SCREENED_CALL_TASKS = [
	{
		kind: "follow_up",
		title: "Call ended before the caller's last words were answered",
	},
	{
		kind: "review_unverified",
		title: "Review call: the caller's need was not recorded",
	},
] as const;
