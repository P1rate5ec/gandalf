/** Practice calls, run apart from the owner's process and from the receptionist. */

export interface PracticeRequest {
	/** Names of calls to run; none means every one. */
	readonly only: readonly string[];
	/** A real model answers the calls; it needs its key in the environment. */
	readonly real_model: boolean;
	/** The most a real model may spend, in whole US dollars; 0 with the scripted one. */
	readonly max_usd: number;
}

/** One practice call's lines, in order (D-164). */
export interface PracticeTranscript {
	readonly name: string;
	readonly question: string;
	readonly lines: readonly {
		readonly who: "caller" | "receptionist" | "event";
		readonly text: string;
	}[];
}

export interface PracticeResult {
	readonly ok: boolean;
	readonly code?: string;
	/** The page of results in plain words. */
	readonly page: string;
	readonly calls: number;
	readonly wrong: number;
	readonly missing: number;
	/** Where the page was written. */
	readonly file: string | null;
	/** Each call's lines; empty when the child said none. */
	readonly transcripts?: readonly PracticeTranscript[];
}

export interface PracticeRunner {
	/** Why a real model cannot be used, or undefined. */
	readonly real_off: string | undefined;
	run(request: PracticeRequest, signal: AbortSignal): Promise<PracticeResult>;
}
