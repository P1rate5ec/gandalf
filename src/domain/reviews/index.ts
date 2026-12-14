import { redactCardNumbers } from "../safety/index.js";

/*
 * Google reviews (D-167): which ratings are low, the reply code writes for the owner to check, and
 * the gate every reply passes before it may wait for his yes. Pure. The reply is written by code,
 * never by a model: it thanks, it never repeats the reviewer's words, names no price, offer or
 * discount, admits nothing, and for a low rating asks the reviewer to get in touch.
 */

/** A rating at or below this is a low rating: the owner is told about it. */
export const LOW_RATING_MAX = 2;
/** Google's limit for a reply (ReviewReply.comment, 4096 bytes). */
export const MAX_REPLY_BYTES = 4096;

export const isLowRating = (rating: number | null): boolean =>
	rating !== null && rating <= LOW_RATING_MAX;

/** The reviewer's first name when it is plainly one (letters, an apostrophe or a hyphen). */
export function reviewerFirstName(reviewer: string | null): string | null {
	if (reviewer === null) return null;
	const first = reviewer.trim().split(/\s+/)[0] ?? "";
	return /^\p{L}[\p{L}'-]{0,29}$/u.test(first) ? first : null;
}

const oneLine = (value: string, max: number): string =>
	value.replace(/\s+/g, " ").trim().slice(0, max);

/** The reply code writes for one review, for the owner to check and change. */
export function draftReply(input: {
	readonly rating: number | null;
	readonly reviewer: string | null;
	readonly business_name: string | null;
}): string {
	const first = reviewerFirstName(input.reviewer);
	const hello = first === null ? "Hello," : `Hi ${first},`;
	const business =
		input.business_name === null || input.business_name.trim() === ""
			? null
			: oneLine(input.business_name, 80);
	const us = business ?? "us";
	const body =
		input.rating === null
			? `Thank you for taking the time to leave a review of ${us}.`
			: input.rating >= 4
				? `Thank you for the kind review. We're glad you chose ${us}, and we'd be happy to help again any time.`
				: input.rating === 3
					? "Thank you for the honest review. We'd like to know what we could have done better, so please get in touch with us directly."
					: "Thank you for telling us. We're sorry it wasn't what you expected. Please get in touch with us directly so we can talk it through.";
	return [hello, "", body, ...(business === null ? [] : ["", business])].join(
		"\n",
	);
}

export type ReplyProblem = "empty" | "too_long" | "card_number" | "control";

/** The words that may wait for the owner's yes, exactly; or why not. Nothing is repaired. */
export function checkReply(
	text: string,
): { ok: true; text: string } | { ok: false; problem: ReplyProblem } {
	if (text.trim() === "") return { ok: false, problem: "empty" };
	if (new TextEncoder().encode(text).length > MAX_REPLY_BYTES)
		return { ok: false, problem: "too_long" };
	// Line breaks and tabs are words' own; other control characters are not.
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 0;
		if (
			(code < 0x20 || code === 0x7f) &&
			ch !== "\n" &&
			ch !== "\r" &&
			ch !== "\t"
		)
			return { ok: false, problem: "control" };
	}
	if (redactCardNumbers(text).redactions > 0)
		return { ok: false, problem: "card_number" };
	return { ok: true, text };
}

export const REPLY_PROBLEM_WORDS: Readonly<Record<ReplyProblem, string>> = {
	empty: "Write the reply first.",
	too_long: "Google takes at most 4096 bytes in a reply. Make it shorter.",
	card_number: "A card number can't go in a public reply. Take it out.",
	control: "The reply holds characters that can't be shown. Type it again.",
};

/** The stars as words, for a screen reader and the brief. */
export function starsWords(rating: number | null): string {
	if (rating === null) return "No star rating";
	return `${rating} star${rating === 1 ? "" : "s"}`;
}
