import type { LlmClient, LlmEvent, LlmRequest } from "../adapters/llm/port.js";
import { ScriptedLlmClient } from "../adapters/llm/scripted.js";

/**
 * Wraps any LlmClient (the receptionist's stand-in script or, later, a real model) and records
 * every request and the text of every response, so the graders can see what the model was
 * shown and what it said itself. It extends ScriptedLlmClient only because the simulator's
 * runner takes that type for an injected model (as `eval:live` does).
 */
export class TappedLlmClient extends ScriptedLlmClient {
	/** The text the model produced, one entry per call, in order. */
	readonly texts: string[] = [];

	constructor(private readonly inner: LlmClient) {
		super([]);
	}

	override stream(
		request: LlmRequest,
		signal: AbortSignal,
	): AsyncIterable<LlmEvent> {
		(this.requests as LlmRequest[]).push(structuredClone(request));
		const index = this.texts.push("") - 1;
		// Called now, not lazily, so a client that throws at call time still throws at call time.
		const events = this.inner.stream(request, signal);
		const texts = this.texts;
		return (async function* () {
			for await (const event of events) {
				if (event.type === "text_delta") texts[index] += event.text;
				yield event;
			}
		})();
	}
}
