import type { ReportResult } from "./robot_types.js";
import type { TurnStream } from "./transport.js";
import type { CallAction, TurnMetrics, WireEvent } from "./wire.js";

/**
 * Hearing one streamed turn: which sentences were said under which turn id, what the brain
 * asked the transport to do, and when the first sentence and the end arrived on the caller's
 * clock. It only listens; what to report and what to do next is the robot's (robot_caller.ts).
 */
export interface HeardTurn {
	turn_id: string;
	says: string[];
}

export interface Heard {
	/** The turns that said something, in order (one, unless the brain streams more). */
	turns: HeardTurn[];
	actions: CallAction[];
	/** Request sent to the first `say` line read; null when nothing was said. */
	first_say_ms: number | null;
	/** Request sent to `turn_end` read; null when the turn was not heard to its end. */
	turn_ms: number | null;
	metrics: TurnMetrics | null;
	/** What became of a report carried inside the input: refused when the first line says so. */
	carried: ReportResult;
}

export const newHeard = (): Heard => ({
	turns: [],
	actions: [],
	first_say_ms: null,
	turn_ms: null,
	metrics: null,
	carried: "accepted",
});

/** The brain's stream ended with its error line: the turn failed on the brain's side. */
export class BrainStreamFailed extends Error {
	constructor(readonly code: string) {
		super(`the brain ended the turn with an error line (${code})`);
		this.name = "BrainStreamFailed";
	}
}

const REFUSED_LINE: Readonly<Record<string, ReportResult>> = {
	unknown_turn: "turn_not_found",
	not_a_prefix: "spoken_not_a_prefix",
	not_shorter: "spoken_not_shorter",
	error: "failed",
};

/**
 * Reads `stream` into `into`, which holds whatever was heard even when the stream fails. With
 * `stop_after_says` the stream is given up after that many sentences (a hang-up mid-turn).
 */
export async function listen(
	stream: TurnStream,
	into: Heard,
	options: {
		readonly now: () => number;
		/** The clock's reading when the request was sent. */
		readonly sent: number;
		readonly stop_after_says?: number;
		readonly onEvent: (event: WireEvent) => void;
	},
): Promise<void> {
	let says = 0;
	for await (const event of stream) {
		options.onEvent(event);
		switch (event.type) {
			case "say": {
				into.first_say_ms ??= options.now() - options.sent;
				const turn = into.turns.at(-1);
				if (turn?.turn_id === event.turn_id) turn.says.push(event.text);
				else into.turns.push({ turn_id: event.turn_id, says: [event.text] });
				says += 1;
				// Leaving the loop gives the stream up, which releases its connection.
				if (says === options.stop_after_says) return;
				break;
			}
			case "action":
				into.actions.push(event.action);
				break;
			case "turn_end":
				into.turn_ms = options.now() - options.sent;
				into.metrics = event.metrics;
				break;
			case "spoken_report_refused":
				into.carried = REFUSED_LINE[event.code] ?? "failed";
				break;
			case "error":
				throw new BrainStreamFailed(event.code);
			case "call":
				break;
		}
	}
}
