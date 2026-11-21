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
	 * The caller cuts in on the assistant's last turn after hearing only its first
	 * `heard_words` words, and says `text`. The turn is reported as interrupted at that point.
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
	 * The caller says `text` and hangs up while the answer is still coming: the robot stops
	 * reading the turn after `after_says` sentences, drops the connection and ends the call.
	 */
	| { kind: "hangup_mid_turn"; text: string; after_says: number };

export interface CallerScript {
	/** Lower case with underscores; it becomes part of the provider call id. */
	readonly name: string;
	readonly description: string;
	readonly steps: readonly CallerStep[];
	/** What the transport reports when the brain asks for a transfer (default: failed). */
	readonly transfer_result?: "connected" | "failed";
}
