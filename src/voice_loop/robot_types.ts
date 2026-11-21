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
	/**
	 * The caller id the call carries (`from_e164`). Absent or null: the number is withheld, and
	 * the call counts in the brain's withheld-caller bucket (run_plan.ts).
	 */
	readonly from_e164?: string | null;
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
	/** The greeting was the brain's call-limit path: no step of the script was played. */
	| { kind: "call_limited" }
	| { kind: "end"; reason: CallEndReason };

export interface CallResult {
	readonly script: string;
	readonly seed: number;
	readonly provider_call_id: string;
	readonly call_id: string | null;
	/**
	 * `call_limited`: the brain answered on its call-limit path (call_limit.ts); the greeting was
	 * reported, the call was ended, and no step was played. Not a failure of the call.
	 */
	/**
	 * `cut_short`: the call ended before every step of the script was played, so the script did
	 * not reach its point (script.ts, ScriptPoint). Not completed, and not a failure of the call.
	 */
	readonly outcome: "completed" | "failed" | "call_limited" | "cut_short";
	/** Why the call failed: the error's name and its message (typed errors carry no caller text). */
	readonly failure?: { step: number | null; error: string; message: string };
	/**
	 * Present when the outcome is `cut_short`: the steps played of the script's steps, and the
	 * reason the robot ended the call with (a closed code: the brain's action, or the script's
	 * own hang-up; the brain's own end reason is in `summary`).
	 */
	readonly cut_short?: {
		readonly steps_played: number;
		readonly steps: number;
		readonly end_reason: CallEndReason;
	};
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
