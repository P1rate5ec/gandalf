import type { DistortionKind } from "./speech_channel.js";

/**
 * A caller script: what the robot caller (robot_caller.ts) says, presses and does, step by
 * step. It is the caller's side only. What the brain answers is the brain's business, so a
 * script holds no expected wording; what a run proves is read from its transcript and report.
 */
export type CallerStep =
	/** The caller speaks. `distort` passes the text through the speech-channel stub first. */
	| {
			kind: "speech";
			text: string;
			/** Speech-recognition confidence, 0 to 1, as a vendor would report it. */
			confidence?: number;
			distort?: readonly DistortionKind[];
	  }
	/** The caller presses keys. */
	| { kind: "dtmf"; digits: string }
	/** The caller says nothing until the transport's silence timer fires. */
	| { kind: "silence" }
	/**
	 * The caller cuts in on the assistant's last turn, already streamed to its end, after hearing
	 * only its first `heard_words` words, and says `text`. The turn is reported as interrupted at
	 * that point; when that is the whole turn it is reported in full and was no barge-in.
	 */
	| { kind: "barge_in"; heard_words: number; text: string; confidence?: number }
	/**
	 * The caller listens to a read-back and answers it as a person would: when the digits heard
	 * in the assistant's last turn contain `expect_digits` the caller says `yes`; otherwise the
	 * caller says `correction` and listens again, up to `max_corrections` times (default 2).
	 * Each wrong read-back is counted as a digit error.
	 */
	| {
			kind: "confirm_read_back";
			expect_digits: string;
			yes: string;
			correction: string;
			max_corrections?: number;
	  }
	/**
	 * The caller says `text` and cuts in on the answer WHILE it is still coming: when `after_says`
	 * sentences have arrived, having heard only their first `heard_words` words (all of them when
	 * absent). The robot does what a transport can do today: it reports that prefix as
	 * interrupted at once, by `/spoken`, and keeps reading the turn to its end. What the caller
	 * says on cutting in is the next step.
	 */
	| {
			kind: "barge_in_mid_stream";
			text: string;
			after_says: number;
			heard_words?: number;
	  }
	/**
	 * The caller says `text` and hangs up while the answer is still coming, after `after_says`
	 * sentences. Report, then end: the robot reports those sentences as interrupted at once,
	 * reads the turn to its end (the brain answers the report only then), and ends the call.
	 */
	| { kind: "hangup_mid_turn"; text: string; after_says: number };

export interface CallerScript {
	/** Lower case with underscores; it becomes part of the provider call id. */
	readonly name: string;
	readonly description: string;
	readonly steps: readonly CallerStep[];
	/**
	 * `withheld`: the call sends no caller id, as a caller who withholds the number. Every other
	 * script's call carries a fictional number of its own (run_plan.ts). One harness script
	 * withholds, so that path is driven once per pass and no more: such calls count against the
	 * brain's small withheld-caller allowance.
	 */
	readonly caller_id?: "withheld";
	/** What the transport reports when the brain asks for a transfer (default: failed). */
	readonly transfer_result?: "connected" | "failed";
}
