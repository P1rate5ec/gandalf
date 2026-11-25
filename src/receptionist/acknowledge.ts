import type { SessionCore, TurnState } from "./session_core.js";
import type { OutputEvent } from "./types.js";

// A tool round in which nothing was said is followed by another model request: dead air on a phone.
// Code fills it with one of the configured lines ("One moment."), never the model: at most once a
// turn, never the same line twice in a row, never for a proposal (its read-back ends the turn, so
// no round follows it) and never on a text conversation. The line counts as no answer.

function nextLine(core: SessionCore): string | undefined {
	const lines = core.services.config.voice.acknowledgements;
	const line = lines[core.acknowledgements % Math.max(1, lines.length)];
	if (line === undefined) return undefined;
	if (line !== core.lastAcknowledgement) return line;
	// Only one line is approved and it was the last one said: this silence stays.
	core.lastAcknowledgement = undefined;
	return undefined;
}

function silent(core: SessionCore, turn: TurnState): boolean {
	return (
		!core.isText &&
		core.mode === "normal" &&
		!core.ended &&
		!turn.interrupted &&
		turn.acknowledgement === undefined &&
		turn.texts.length === 0
	);
}

function say(core: SessionCore, turn: TurnState, line: string): OutputEvent {
	core.acknowledgements++;
	core.lastAcknowledgement = line;
	turn.acknowledgement = line;
	const event = core.emit(turn, line);
	// The model is told as of any words the server spoke for a tool (K-02).
	core.history.speakForLastTool(turn.id, line);
	return event;
}

function wait(ms: number): { elapsed: Promise<true>; cancel(): void } {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const elapsed = new Promise<true>((resolve) => {
		timer = setTimeout(() => resolve(true), ms);
	});
	return { elapsed, cancel: () => clearTimeout(timer) };
}

/** A model round that follows a tool round: the line first, or once the delay passed in silence. */
export async function* acknowledged<T>(
	core: SessionCore,
	turn: TurnState,
	round: AsyncGenerator<OutputEvent, T>,
): AsyncGenerator<OutputEvent, T> {
	const line = silent(core, turn) ? nextLine(core) : undefined;
	if (line === undefined) return yield* round;
	const delay = core.services.config.voice.acknowledgement_delay_ms;
	if (delay === 0) {
		yield say(core, turn, line);
		return yield* round;
	}
	const timer = wait(delay);
	let finished = false;
	try {
		const first = round.next();
		const late = await Promise.race([
			first.then(
				() => false,
				() => false,
			),
			timer.elapsed,
		]);
		if (late && silent(core, turn)) yield say(core, turn, line);
		let step = await first;
		while (!step.done) {
			yield step.value;
			step = await round.next();
		}
		finished = true;
		return step.value;
	} finally {
		timer.cancel();
		if (!finished) await round.return(undefined as T);
	}
}
