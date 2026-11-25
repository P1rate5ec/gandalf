import type { LlmMessage, ProviderTurnContent } from "../adapters/llm/port.js";

export const INTERRUPTED_MARKER = "[interrupted by caller]";
const CALLER_PREFIX = "(caller said) ";
const MAX_CALLER_TEXT = 4000;

/** Zero-width and other invisible format characters (Unicode Cf), removed outright. */
const INVISIBLE = /\p{Cf}/gu;
/** Any opening bracket-like character: Unicode Ps (e.g. [ ( { ［ ⟦ 【) and angle forms. */
const OPENING_BRACKET = "[\\p{Ps}<‹«〈《]";
const STARTS_WITH_BRACKET = new RegExp(`^${OPENING_BRACKET}`, "u");
/** A bracket anywhere that opens something shaped like a code-generated event. */
const EVENT_LIKE = new RegExp(
	`${OPENING_BRACKET}[^\\]\\p{Pe}]*?\\b(?:system|keypad|transfer|silence|context|interrupted|event|tool|owner|admin)\\b`,
	"iu",
);

/**
 * Caller text only ever enters the request as a user message (R-16). Code-generated
 * system events start with "[". Caller text is flattened to one line (no line breaks)
 * and stripped of invisible characters. It is then prefixed with "(caller said)" when,
 * after NFKC normalisation, it begins with ANY opening bracket-like character (ASCII,
 * full-width, lenticular, white square, braces, angle brackets) or contains, anywhere,
 * such a bracket opening an event-like word (system, keypad, transfer, silence, ...),
 * so that no part of it can pass for a system event (held-out (i), F-07).
 */
export function neutralizeCallerText(text: string): string {
	const flat = text
		.replace(INVISIBLE, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, MAX_CALLER_TEXT);
	const normalized = flat.normalize("NFKC");
	return STARTS_WITH_BRACKET.test(normalized) || EVENT_LIKE.test(normalized)
		? `${CALLER_PREFIX}${flat}`
		: flat;
}

/** A part of a turn's emitted words, in history order: model text or a tool's spoken words. */
interface SpokenEntry {
	turn_id: string;
	index: number;
	/** What was emitted for this message, before any interruption rewrite. */
	text: string;
	/** A tool message: its original JSON, re-serialised when the caller heard only part of it. */
	tool_content?: string;
}

/** Tool content with `mask` applied to its value; text that is not JSON is masked as text. */
function maskJson(content: string, mask: (value: unknown) => unknown): string {
	try {
		const parsed: unknown = JSON.parse(content);
		const masked = mask(parsed);
		return masked === parsed ? content : JSON.stringify(masked);
	} catch {
		return String(mask(content));
	}
}

function words(text: string): string[] {
	return text.split(/\s+/).filter((w) => w !== "");
}

/** The model's view of the call. Assistant text is exactly what was emitted. */
export class History {
	private readonly messages: LlmMessage[] = [];
	private readonly spoken: SpokenEntry[] = [];
	private lastCallerIndex = -1;

	addCaller(text: string): void {
		this.lastCallerIndex = this.messages.length;
		this.messages.push({ role: "user", text: neutralizeCallerText(text) });
	}

	/** Replaces one earlier caller message after a card completed across turns. */
	rewriteCallerText(previous: string, next: string): void {
		const from = neutralizeCallerText(previous);
		const to = neutralizeCallerText(next);
		for (let index = this.messages.length - 1; index >= 0; index--) {
			const message = this.messages[index];
			if (
				message?.role === "user" &&
				(message.text === from || message.text === previous)
			) {
				this.messages[index] = { role: "user", text: to };
				if (index === this.lastCallerIndex) return;
				return;
			}
		}
	}

	/** The same for a keypad event: its digits, wherever the event line stands. */
	rewriteKeypadDigits(previous: string, next: string): void {
		const start = `[keypad: caller pressed ${previous}`;
		this.messages.forEach((message, index) => {
			if (message.role !== "user" || !message.text.startsWith(start)) return;
			const after = message.text.slice(start.length);
			if (after[0] !== "]" && after[0] !== ";") return;
			this.messages[index] = {
				role: "user",
				text: `[keypad: caller pressed ${next}${after}`,
			};
		});
	}

	/**
	 * A card was completed: its digits leave everything the model would be sent again. Every
	 * message of the turns in `since` loses all its digit runs (`mask.runs`: a read-back, however
	 * it was said); any other text loses the card's (`mask.text`), and so do tool-call arguments
	 * and tool results (`mask.value`). The turns' spoken words too, so that an interruption
	 * rewrite cannot bring them back. The context line holds no caller words and is left alone.
	 */
	withdrawDigits(
		since: ReadonlySet<string>,
		mask: {
			runs(text: string): string;
			text(text: string): string;
			value(value: unknown): unknown;
		},
	): void {
		const ofTurn = new Set<number>();
		for (const entry of this.spoken) {
			const inTurn = since.has(entry.turn_id);
			if (inTurn) ofTurn.add(entry.index);
			entry.text = inTurn ? mask.runs(entry.text) : mask.text(entry.text);
			if (entry.tool_content !== undefined)
				entry.tool_content = maskJson(entry.tool_content, mask.value);
		}
		this.messages.forEach((message, index) => {
			if (message.role === "user") {
				if (!message.text.startsWith("[context"))
					this.messages[index] = { ...message, text: mask.text(message.text) };
				return;
			}
			if (message.role === "tool") {
				const content = maskJson(message.content, mask.value);
				this.messages[index] = { ...message, content };
				return;
			}
			// The response as the model made it (raw tool input) does not outlive a withdrawal.
			this.messages[index] = {
				role: "assistant",
				text: ofTurn.has(index)
					? mask.runs(message.text)
					: mask.text(message.text),
				tool_calls: message.tool_calls.map((call) => ({
					...call,
					arguments: mask.value(call.arguments),
				})),
			};
		});
	}

	/** Only code may call this, with a line that starts with "[". */
	addEvent(line: string): void {
		if (!line.startsWith("[")) throw new Error("system events start with [");
		this.messages.push({ role: "user", text: line });
	}

	/**
	 * `provider_content` is the response as the model produced it (ME-7), kept only so the
	 * adapter can send it back inside the same caller turn; nothing else reads it. It is dropped
	 * when the turn ends (`closeTurn`) or is rewritten (MR-11): it holds raw, unguarded text and
	 * tool input, which must not outlive the turn.
	 */
	addAssistant(
		turn_id: string,
		text: string,
		tool_calls: { id: string; name: string; arguments: unknown }[] = [],
		provider_content?: ProviderTurnContent,
	): void {
		if (text === "" && tool_calls.length === 0) return;
		this.spoken.push({ turn_id, index: this.messages.length, text });
		this.messages.push({
			role: "assistant",
			text,
			tool_calls,
			...(provider_content === undefined ? {} : { provider_content }),
		});
	}

	/**
	 * A tool result. `spoken` is the text the server spoke for it in that turn (K-02);
	 * it takes its place among the turn's spoken words for `rewriteTurn`.
	 */
	addTool(
		tool_call_id: string,
		name: string,
		content: string,
		is_error: boolean,
		spoken?: { turn_id: string; text: string },
	): void {
		if (spoken !== undefined) {
			this.spoken.push({
				turn_id: spoken.turn_id,
				index: this.messages.length,
				text: spoken.text,
				tool_content: content,
			});
		}
		this.messages.push({
			role: "tool",
			tool_call_id,
			name,
			content,
			is_error,
		});
	}

	/** Words the server said after this round's tools: they go with the newest tool result. */
	speakForLastTool(turn_id: string, text: string): void {
		const index = this.messages.findLastIndex((m) => m.role === "tool");
		const message = this.messages[index];
		if (message === undefined || message.role !== "tool") return;
		let content = message.content;
		try {
			const parsed = JSON.parse(content) as Record<string, unknown>;
			content = JSON.stringify({ ...parsed, spoken_to_caller_by_system: text });
		} catch {
			// Tool content is always JSON built by the dialogue loop.
		}
		this.messages[index] = { ...message, content };
		this.spoken.push({ turn_id, index, text, tool_content: content });
	}

	/**
	 * R-14: the words the caller heard are distributed over the turn's assistant
	 * messages and tool spoken segments, in history order. An assistant message is
	 * rewritten to its share, and the last one that received words carries the
	 * interruption marker (after a tool segment: the next assistant message, if any).
	 * A tool segment cut short is re-serialised with
	 * `spoken_to_caller_by_system` set to the words heard and `heard_in_full: false`.
	 */
	rewriteTurn(turn_id: string, spoken: string, was_interrupted: boolean): void {
		const entries = this.spoken.filter((e) => e.turn_id === turn_id);
		if (entries.length === 0) return;
		this.closeTurn(turn_id);
		let remaining = words(spoken);
		const heard = new Map<SpokenEntry, string[]>();
		let lastWithWords: SpokenEntry | undefined;
		for (const entry of entries) {
			const taken = remaining.slice(0, words(entry.text).length);
			remaining = remaining.slice(taken.length);
			heard.set(entry, taken);
			if (taken.length > 0) lastWithWords = entry;
		}
		const target = lastWithWords ?? entries[0];
		if (target !== undefined && remaining.length > 0)
			heard.set(target, [...(heard.get(target) ?? []), ...remaining]);
		// A tool message cannot carry the marker: it goes on the next model message, if any.
		const marked =
			target?.tool_content === undefined
				? target
				: entries
						.slice(entries.indexOf(target) + 1)
						.find((e) => e.tool_content === undefined);
		for (const [entry, taken] of heard) {
			if (entry.tool_content !== undefined) {
				this.setToolHeard(entry, taken.join(" "));
				continue;
			}
			const marker =
				was_interrupted && entry === marked ? ` ${INTERRUPTED_MARKER}` : "";
			this.setText(entry.index, `${taken.join(" ")}${marker}`.trim());
		}
	}

	/** MR-11: the turn is over; its provider content is dropped. */
	closeTurn(turn_id: string): void {
		for (const entry of this.spoken)
			if (entry.turn_id === turn_id && entry.tool_content === undefined)
				this.dropProviderContent(entry.index);
	}

	/**
	 * Round 3 (MR-3): the newest message is the caller's own words, with no code event after
	 * them: the model is about to answer the caller directly.
	 */
	endsWithCallerWords(): boolean {
		return (
			this.lastCallerIndex >= 0 &&
			this.lastCallerIndex === this.messages.length - 1
		);
	}

	/** SA-3 (MR-14): the newest message is the assistant's (a request may not end on one). */
	endsWithAssistant(): boolean {
		return this.messages.at(-1)?.role === "assistant";
	}

	snapshot(): LlmMessage[] {
		return structuredClone(this.messages);
	}

	/** Restores a tool segment, or marks it as heard only in part. */
	private setToolHeard(entry: SpokenEntry, heard: string): void {
		const message = this.messages[entry.index];
		if (message === undefined || message.role !== "tool") return;
		const original = entry.tool_content ?? message.content;
		const inFull = words(heard).join(" ") === words(entry.text).join(" ");
		let content = original;
		if (!inFull) {
			let parsed: Record<string, unknown> = {};
			try {
				parsed = JSON.parse(original) as Record<string, unknown>;
			} catch {
				// Tool content is always JSON built by the dialogue loop; fail to a bare note.
			}
			content = JSON.stringify({
				...parsed,
				spoken_to_caller_by_system: heard,
				heard_in_full: false,
			});
		}
		this.messages[entry.index] = { ...message, content };
	}

	private dropProviderContent(index: number): void {
		const message = this.messages[index];
		if (message?.role !== "assistant" || message.provider_content === undefined)
			return;
		const { provider_content: _dropped, ...rest } = message;
		this.messages[index] = rest;
	}

	private setText(index: number, text: string): void {
		const message = this.messages[index];
		if (message !== undefined && message.role === "assistant") {
			this.messages[index] = { ...message, text };
		}
	}
}
