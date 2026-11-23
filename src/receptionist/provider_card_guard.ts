import type { LlmMessage } from "../adapters/llm/port.js";
import { CardDigitTrail } from "../domain/safety/card_stream.js";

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
	messages.forEach((message, index) => {
		if (message.role !== "user") return;
		if (message.text.startsWith("[") && !message.text.startsWith("[keypad:"))
			return;
		const result = trail.push(index, message.text);
		if (result.text !== message.text) replaced.set(index, result.text);
		for (const burned of result.burned) replaced.set(burned.seq, burned.text);
	});
	if (replaced.size === 0) return messages.slice();
	return messages.map((message, index) => {
		const text = replaced.get(index);
		return text === undefined || message.role !== "user"
			? message
			: { ...message, text };
	});
}
