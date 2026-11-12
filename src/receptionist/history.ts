import type { LlmMessage } from "../adapters/llm/port.js";

export const INTERRUPTED_MARKER = "[interrupted by caller]";
const CALLER_PREFIX = "(caller said) ";
const MAX_CALLER_TEXT = 4000;

/**
 * Caller text only ever enters the request as a user message (R-16). Code-generated
 * system events start with "[", so caller text that starts with "[" (after trimming)
 * is prefixed and can never pass for one; line breaks are flattened.
 */
export function neutralizeCallerText(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim().slice(0, MAX_CALLER_TEXT);
	return flat.startsWith("[") ? `${CALLER_PREFIX}${flat}` : flat;
}

interface AssistantEntry {
	turn_id: string;
	index: number;
	/** What was emitted in this message, before any interruption rewrite. */
	text: string;
}

/** The model's view of the call. Assistant text is exactly what was emitted. */
export class History {
	private readonly messages: LlmMessage[] = [];
	private readonly assistant: AssistantEntry[] = [];

	addCaller(text: string): void {
		this.messages.push({ role: "user", text: neutralizeCallerText(text) });
	}

	/** Only code may call this, with a line that starts with "[". */
	addEvent(line: string): void {
		if (!line.startsWith("[")) throw new Error("system events start with [");
		this.messages.push({ role: "user", text: line });
	}

	addAssistant(
		turn_id: string,
		text: string,
		tool_calls: { id: string; name: string; arguments: unknown }[] = [],
	): void {
		if (text === "" && tool_calls.length === 0) return;
		this.assistant.push({ turn_id, index: this.messages.length, text });
		this.messages.push({ role: "assistant", text, tool_calls });
	}

	addTool(
		tool_call_id: string,
		name: string,
		content: string,
		is_error: boolean,
	): void {
		this.messages.push({
			role: "tool",
			tool_call_id,
			name,
			content,
			is_error,
		});
	}

	/**
	 * R-14: the turn's assistant messages are rewritten to the words the caller
	 * heard, distributed over the turn's messages in order; the last message that
	 * received words carries the interruption marker.
	 */
	rewriteTurn(turn_id: string, spoken: string, was_interrupted: boolean): void {
		const entries = this.assistant.filter((e) => e.turn_id === turn_id);
		if (entries.length === 0) return;
		let remaining = spoken.split(/\s+/).filter((w) => w !== "");
		let lastWithWords: AssistantEntry | undefined;
		for (const entry of entries) {
			const count = entry.text.split(/\s+/).filter((w) => w !== "").length;
			const taken = remaining.slice(0, count);
			remaining = remaining.slice(count);
			this.setText(entry.index, taken.join(" "));
			if (taken.length > 0) lastWithWords = entry;
		}
		const target = lastWithWords ?? entries[0];
		if (target === undefined) return;
		const current = this.textAt(target.index);
		const extra = remaining.length > 0 ? ` ${remaining.join(" ")}` : "";
		const marker = was_interrupted ? ` ${INTERRUPTED_MARKER}` : "";
		this.setText(target.index, `${current}${extra}${marker}`.trim());
	}

	snapshot(): LlmMessage[] {
		return structuredClone(this.messages);
	}

	private textAt(index: number): string {
		const message = this.messages[index];
		return message !== undefined && message.role === "assistant"
			? message.text
			: "";
	}

	private setText(index: number, text: string): void {
		const message = this.messages[index];
		if (message !== undefined && message.role === "assistant") {
			this.messages[index] = { ...message, text };
		}
	}
}
