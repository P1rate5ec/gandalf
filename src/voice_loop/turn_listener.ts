import { BrainContractError } from "./errors.js";
import type { ReportResult } from "./robot_types.js";
import type { TurnStream } from "./transport.js";
import type { CallAction, TurnMetrics, WireEvent } from "./wire.js";

/**
 * Hearing one streamed turn, and holding it to the order the brain keeps: one stream is one
 * turn; its sentences and actions come first; it ends with exactly one `turn_end` for that turn
 * (or with the brain's `error` line) and nothing follows. A stream that ends any other way was
 * cut or mixed up somewhere, and is a BrainContractError, never a short turn. It only listens;
 * what to report and what to do next is the robot's (robot_caller.ts).
 */
export interface HeardTurn {
	turn_id: string;
	says: string[];
}

export interface Heard {
	/** The turn of this stream, once it said something. */
	turn: HeardTurn | null;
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
	turn: null,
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

const outOfOrder = (what: string): BrainContractError =>
	new BrainContractError("unexpected_event", what);

export interface ListenOptions {
	readonly now: () => number;
	/** The clock's reading when the request was sent. */
	readonly sent: number;
	/** Whether the request carried a report: only then may the stream begin by refusing one. */
	readonly carried_report: boolean;
	/**
	 * Told once, when `after_says` sentences have arrived and the turn is still coming, with the
	 * turn as heard so far. The stream is read on to its end whatever the hook does: the brain
	 * keeps the call locked until the turn ends, so a transport never walks away from a stream.
	 */
	readonly interrupt?: {
		readonly after_says: number;
		readonly run: (turn: HeardTurn) => void;
	};
	readonly onEvent: (event: WireEvent) => void;
}

/** Reads `stream` into `into`, which holds whatever was heard even when the stream fails. */
export async function listen(
	stream: TurnStream,
	into: Heard,
	options: ListenOptions,
): Promise<void> {
	let lines = 0;
	let ended = false;
	for await (const event of stream) {
		options.onEvent(event);
		const first = lines === 0;
		lines += 1;
		if (ended) throw outOfOrder("after turn_end");
		switch (event.type) {
			case "say": {
				if (into.turn !== null && into.turn.turn_id !== event.turn_id)
					throw outOfOrder("a second turn");
				into.first_say_ms ??= options.now() - options.sent;
				into.turn ??= { turn_id: event.turn_id, says: [] };
				into.turn.says.push(event.text);
				if (into.turn.says.length === options.interrupt?.after_says)
					options.interrupt.run(into.turn);
				break;
			}
			case "action":
				into.actions.push(event.action);
				break;
			case "turn_end":
				if (into.turn !== null && into.turn.turn_id !== event.turn_id)
					throw outOfOrder("turn_end for another turn");
				into.turn_ms = options.now() - options.sent;
				into.metrics = event.metrics;
				ended = true;
				break;
			case "spoken_report_refused":
				if (!options.carried_report) throw outOfOrder("no report was carried");
				if (!first) throw outOfOrder("spoken_report_refused not first");
				into.carried = REFUSED_LINE[event.code] ?? "failed";
				break;
			case "error":
				throw new BrainStreamFailed(event.code);
			case "call":
				throw outOfOrder("call inside a turn");
		}
	}
	if (!ended) throw new BrainContractError("missing_turn_end");
}
