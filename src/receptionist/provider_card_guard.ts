import type { LlmMessage } from "../adapters/llm/port.js";
import { CardDigitTrail } from "../domain/safety/card_stream.js";
import { normalizeSpokenText } from "../domain/safety/normalize_text.js";

/** A keypad event line: what stands before the keys, the keys, and what follows them. */
const KEYPAD_EVENT = /^(\[keypad: caller pressed )([0-9*#]+)(.*)$/s;

/**
 * The last check before a model request. Caller speech and keypad events are joined
 * across the whole call. A card number that completes anywhere in that sequence is
 * replaced in every user message that contributed digits. System events other than
 * keypad are left alone (they are code, and a year or a timer must not start the buffer).
 * The copy is what is sent. History is also rewritten at input time; this pass does
 * not trust that every path went through it.
 */
export function guardCallerCardTexts(
	messages: readonly LlmMessage[],
): LlmMessage[] {
	const trail = new CardDigitTrail();
	const replaced = new Map<number, string>();
	const keypad = new Map<number, { before: string; after: string }>();
	const place = (index: number, text: string): void => {
		const event = keypad.get(index);
		replaced.set(
			index,
			event === undefined ? text : `${event.before}${text}${event.after}`,
		);
	};
	messages.forEach((message, index) => {
		if (message.role !== "user") return;
		if (message.text.startsWith("[") && !message.text.startsWith("[keypad:"))
			return;
		const [, before, keys, after] = KEYPAD_EVENT.exec(message.text) ?? [];
		if (before !== undefined) keypad.set(index, { before, after: after ?? "" });
		// The normal form the redactor reads (full-width digits become ASCII), so a card or the digits
		// that continue a mark are seen whatever digits they were written in (D-126).
		const pushed = normalizeSpokenText(keys ?? message.text);
		const result = trail.push(index, pushed, keys !== undefined);
		if (result.text !== pushed) place(index, result.text);
		for (const burned of result.burned) place(burned.seq, burned.text);
	});
	if (replaced.size === 0) return messages.slice();
	return messages.map((message, index) => {
		const text = replaced.get(index);
		return text === undefined || message.role !== "user"
			? message
			: { ...message, text };
	});
}
