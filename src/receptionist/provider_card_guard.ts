import type { LlmMessage } from "../adapters/llm/port.js";
import { renderMasked, screenItems } from "../domain/safety/card_windows.js";
import { normalizeSpokenText } from "../domain/safety/normalize_text.js";
import { redactCodesBesideCard } from "../domain/safety/redact_card_numbers.js";

/** A keypad event line: what stands before the keys, the keys, and the closing bracket. */
const KEYPAD_EVENT = /^(\[keypad: caller pressed )(.*)(\])$/s;

/**
 * The last check before a model request (RD-2: the same rule set as every other path). Caller
 * speech and keypad events are screened as one sequence across the whole call
 * (card_windows.ts), so a card that completes anywhere in it, or a phone that later digits turn
 * into a window, is replaced in every user message that holds its digits. System events other
 * than keypad are left alone (they are code, and a year or a timer must not join a run). The copy
 * is what is sent. History is also rewritten at input time; this pass does not trust that every
 * path went through it.
 */
export function guardCallerCardTexts(
	messages: readonly LlmMessage[],
): LlmMessage[] {
	const items: {
		index: number;
		text: string;
		before: string;
		after: string;
		kind: "speech" | "keypad";
	}[] = [];
	messages.forEach((message, index) => {
		if (message.role !== "user") return;
		if (message.text.startsWith("[") && !message.text.startsWith("[keypad:"))
			return;
		const [, before, keys, after] = KEYPAD_EVENT.exec(message.text) ?? [];
		if (before !== undefined && keys !== undefined)
			items.push({
				index,
				text: normalizeSpokenText(keys),
				before,
				after: after ?? "",
				kind: "keypad",
			});
		else
			items.push({
				index,
				text: normalizeSpokenText(message.text),
				before: "",
				after: "",
				kind: "speech",
			});
	});
	const screen = screenItems(items.map(({ text, kind }) => ({ text, kind })));
	const replaced = new Map<number, string>();
	items.forEach((item, at) => {
		const out = screen.items[at];
		if (out === undefined || out.spans.length === 0) return;
		const masked = renderMasked(item.text, out.spans);
		const text = out.windowed ? redactCodesBesideCard(masked) : masked;
		replaced.set(item.index, `${item.before}${text}${item.after}`);
	});
	if (replaced.size === 0) return messages.slice();
	return messages.map((message, index) => {
		const text = replaced.get(index);
		return text === undefined || message.role !== "user"
			? message
			: { ...message, text };
	});
}
