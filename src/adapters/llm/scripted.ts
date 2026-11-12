import {
	type LlmClient,
	LlmError,
	type LlmEvent,
	type LlmRequest,
} from "./port.js";

/** One scripted model call. `text` events may be given as whole strings via `say()`. */
export type ScriptedStep =
	| { events: LlmEvent[] }
	| { error: LlmError["kind"] }
	| { delay_ms: number; then: ScriptedStep }
	| { respond: (request: LlmRequest) => LlmEvent[] };

/** Split text into word-sized chunks (whitespace stays attached to the word before it). */
export function chunkText(text: string): string[] {
	return text.match(/\S+\s*|\s+/g) ?? [];
}

/** Build events for a reply: chunked text_delta events, then done. */
export function say(text: string): LlmEvent[] {
	return [
		...chunkText(text).map(
			(chunk): LlmEvent => ({ type: "text_delta", text: chunk }),
		),
		{ type: "done" },
	];
}

/**
 * Deterministic stand-in for the model, for tests and the simulator.
 * Each `stream()` call consumes the next step; every request is recorded.
 */
export class ScriptedLlmClient implements LlmClient {
	readonly requests: readonly LlmRequest[];
	private readonly recorded: LlmRequest[] = [];
	private nextStep = 0;

	constructor(private readonly steps: readonly ScriptedStep[]) {
		this.requests = this.recorded;
	}

	stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent> {
		this.recorded.push(structuredClone(request));
		const step = this.steps[this.nextStep];
		if (step === undefined) {
			throw new Error(
				`ScriptedLlmClient: script exhausted; stream() was called ${this.recorded.length} time(s) but the script has ${this.steps.length} step(s)`,
			);
		}
		this.nextStep++;
		return this.run(step, request, signal);
	}

	private async *run(
		step: ScriptedStep,
		request: LlmRequest,
		signal: AbortSignal,
	): AsyncGenerator<LlmEvent> {
		let current = step;
		while ("delay_ms" in current) {
			await sleep(current.delay_ms, signal);
			current = current.then;
		}
		if (signal.aborted) throw abortError(signal);
		if ("error" in current) {
			throw new LlmError(current.error, `scripted ${current.error} failure`);
		}
		const events =
			"respond" in current ? current.respond(request) : current.events;
		for (const event of withDone(events)) {
			if (signal.aborted) throw abortError(signal);
			yield event;
		}
	}
}

function withDone(events: readonly LlmEvent[]): LlmEvent[] {
	return events.some((event) => event.type === "done")
		? [...events]
		: [...events, { type: "done" }];
}

function abortError(signal: AbortSignal): LlmError {
	return new LlmError("aborted", "scripted call aborted", {
		cause: signal.reason,
	});
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(abortError(signal));
			return;
		}
		const onAbort = (): void => {
			clearTimeout(timer);
			reject(abortError(signal));
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}
