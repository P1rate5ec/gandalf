import type { BargeInOutcome, LatencyRecorder } from "./latency_recorder.js";
import type { ChannelResult, LetterZ } from "./speech_channel.js";
import type { BrainTransport, CallerInput, SpokenReport } from "./transport.js";
import type { CallEndReason, CallSummary, WireEvent } from "./wire.js";

/** What the robot caller (robot_caller.ts) is given, and what a played call gives back. */

export interface RobotDeps {
	readonly transport: BrainTransport;
	readonly recorder: LatencyRecorder;
	/** A monotonic clock in milliseconds. */
	readonly now: () => number;
}

export interface PlayOptions {
	/** Seeds the speech channel; recorded in the result. */
	readonly seed: number;
	readonly provider: string;
	/** Must be new for every call: the brain resumes a call it already knows. */
	readonly provider_call_id: string;
	/** How reports are sent: their own `/spoken` request (default), or inside the next input. */
	readonly report_via?: "spoken" | "input";
	/** How the caller says Z, for the speech channel's spelled letters (default "zee"). */
	readonly letter_z?: LetterZ;
}

/** What became of one report: accepted, refused with that code, or never answered. */
export type ReportResult = Exclude<BargeInOutcome, "not_interrupted">;

export type TranscriptEntry =
	| {
			kind: "caller";
			step: number;
			input: CallerInput;
			/** Present when the speech channel was applied: the words before it, and what it did. */
			channel?: ChannelResult & { original: string };
	  }
	| { kind: "brain"; event: WireEvent }
	| ({
			kind: "report";
			via: "spoken" | "input";
			result: ReportResult;
	  } & SpokenReport)
	| {
			kind: "read_back_check";
			step: number;
			expected_digits: string;
			heard_digits: string;
			matched: boolean;
	  }
	| { kind: "transfer_result"; result: "connected" | "failed" }
	| {
			kind: "hangup";
			/** False when the caller had heard the whole turn by the time it ended. */
			mid_turn: boolean;
			after_says: number;
	  }
	| { kind: "end"; reason: CallEndReason };

export interface CallResult {
	readonly script: string;
	readonly seed: number;
	readonly provider_call_id: string;
	readonly call_id: string | null;
	readonly outcome: "completed" | "failed";
	/** Why the call failed: the error's name and its message (typed errors carry no caller text). */
	readonly failure?: { step: number | null; error: string; message: string };
	readonly summary: CallSummary | null;
	readonly steps_played: number;
	readonly transcript: readonly TranscriptEntry[];
}

/** The brain already knew the provider call id: the call is someone else's, or an ended one. */
export class CallResumed extends Error {
	constructor() {
		super(
			"the brain already knew this provider call id and resumed it: not this run's call, so nothing was played and nothing was ended",
		);
		this.name = "CallResumed";
	}
}
