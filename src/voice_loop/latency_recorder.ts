import type { TurnMetrics } from "./wire.js";

/**
 * What a transport measured during a run, and nothing else: it holds samples and counts, takes
 * no clock and does no I/O. Whoever drives the brain (the robot caller today, an audio
 * transport later) measures its own durations on its own clock and records them here; the
 * report (latency_report.ts) is computed from a snapshot.
 */

/** Who started the turn: the call itself, a caller input, or the answer to a transfer. */
export type TurnKind = "greeting" | "input" | "transfer_result";

export interface TurnSample {
	readonly script: string;
	readonly kind: TurnKind;
	/** Request sent to the first `say` line read, on the transport's clock; null when nothing was said. */
	readonly client_first_say_ms: number | null;
	/** Request sent to `turn_end` read; null when the turn was not read to its end. */
	readonly client_turn_ms: number | null;
	/** The brain's own figures from `turn_end` (they exclude the network and the transport). */
	readonly brain: TurnMetrics | null;
}

/**
 * How a barge-in ended: the report was accepted, refused with that code, or never answered; or
 * `not_interrupted`, when the caller had in fact heard the whole turn, so nothing was cut.
 */
export type BargeInOutcome =
	| "accepted"
	| "turn_not_found"
	| "spoken_not_a_prefix"
	| "spoken_not_shorter"
	| "failed"
	| "not_interrupted";

/**
 * When the interrupted report was sent: `idle`, after the turn had streamed to its end (nothing
 * holds the call, so the report is one round trip); or `mid_stream`, while the turn was still
 * coming (the brain answers it only when the turn is over, so it waits for the rest of it).
 */
export type BargeInWhen = "idle" | "mid_stream";

export interface BargeInSample {
	readonly outcome: BargeInOutcome;
	/**
	 * From sending the interrupted report until the transport may send the caller's words: the
	 * report answered AND the interrupted turn's stream read to its end, on the transport's
	 * clock. Null when it failed or nothing was interrupted. The two kinds of `when` are two
	 * different quantities and are never pooled.
	 */
	readonly report_ms: number | null;
	readonly when: BargeInWhen;
}

/**
 * One call. `call_limited`: the brain answered it on its call-limit path, so the script was not
 * played; `cut_short`: it ended before every step of its script was played. Neither is completed,
 * and neither is a failed call.
 */
export interface CallRecord {
	readonly script: string;
	readonly completed: boolean;
	readonly call_limited?: boolean;
	readonly cut_short?: boolean;
}

/** One read-back the caller checked: how many came back wrong before it was confirmed, if it was. */
export interface ReadBackSample {
	readonly mismatches: number;
	readonly confirmed: boolean;
}

export interface RecorderData {
	readonly calls: readonly CallRecord[];
	readonly turns: readonly TurnSample[];
	readonly barge_ins: readonly BargeInSample[];
	readonly false_interruptions: number;
	readonly read_backs: readonly ReadBackSample[];
	readonly distortions: readonly string[];
	/** Distortions a script asked for that found nowhere to apply, by kind. */
	readonly distortions_skipped: readonly string[];
	/** Each hang-up a script asked for mid-turn, and whether the turn was in fact cut. */
	readonly hangups: readonly { mid_turn: boolean }[];
	readonly contract_errors: readonly string[];
	/**
	 * Each turn's time to first audio, every kind of turn. Present only when a voice
	 * synthesized something: a text run has none.
	 */
	readonly first_audio_ms?: readonly number[];
}

/** A duration is a finite number of milliseconds, zero or more: anything else is a broken clock. */
function duration(value: number | null, name: string): void {
	if (value !== null && !(Number.isFinite(value) && value >= 0))
		throw new RangeError(`${name} is a finite duration, zero or more`);
}

export class LatencyRecorder {
	private readonly calls: CallRecord[] = [];
	private readonly turns: TurnSample[] = [];
	private readonly bargeIns: BargeInSample[] = [];
	private falseInterruptions = 0;
	private readonly readBacks: ReadBackSample[] = [];
	private readonly distortions: string[] = [];
	private readonly distortionsSkipped: string[] = [];
	private readonly hangups: { mid_turn: boolean }[] = [];
	private readonly contractErrors: string[] = [];
	private readonly firstAudio: number[] = [];

	/** Throws a RangeError for a duration that is negative or not finite; nothing is recorded. */
	recordFirstAudio(ms: number): void {
		duration(ms, "first_audio_ms");
		this.firstAudio.push(ms);
	}

	recordCall(call: CallRecord): void {
		this.calls.push({ ...call });
	}

	/** Throws a RangeError for a duration that is negative or not finite; nothing is recorded. */
	recordTurn(sample: TurnSample): void {
		duration(sample.client_first_say_ms, "client_first_say_ms");
		duration(sample.client_turn_ms, "client_turn_ms");
		this.turns.push({ ...sample });
	}

	/** Throws a RangeError for a duration that is negative or not finite; nothing is recorded. */
	recordBargeIn(sample: BargeInSample): void {
		duration(sample.report_ms, "report_ms");
		this.bargeIns.push({ ...sample });
	}

	/**
	 * The transport stopped speaking for something that was not the caller (noise, its own
	 * echo). Only an audio transport can see one; the text robot never records any.
	 */
	recordFalseInterruption(): void {
		this.falseInterruptions += 1;
	}

	recordReadBack(sample: ReadBackSample): void {
		this.readBacks.push({ ...sample });
	}

	/** A distortion the speech channel applied, by kind. */
	recordDistortion(kind: string): void {
		this.distortions.push(kind);
	}

	/** A distortion a script asked for that found nowhere to apply, by kind. */
	recordSkippedDistortion(kind: string): void {
		this.distortionsSkipped.push(kind);
	}

	/** A hang-up a script asked for mid-turn; `mid_turn` false when the turn had already ended. */
	recordHangup(hangup: { mid_turn: boolean }): void {
		this.hangups.push({ ...hangup });
	}

	/** A response that broke the contract, by reason (errors.ts). */
	recordContractError(reason: string): void {
		this.contractErrors.push(reason);
	}

	snapshot(): RecorderData {
		return {
			calls: this.calls.map((c) => ({ ...c })),
			turns: [...this.turns],
			barge_ins: [...this.bargeIns],
			false_interruptions: this.falseInterruptions,
			read_backs: [...this.readBacks],
			distortions: [...this.distortions],
			distortions_skipped: [...this.distortionsSkipped],
			hangups: this.hangups.map((h) => ({ ...h })),
			contract_errors: [...this.contractErrors],
			...(this.firstAudio.length === 0
				? {}
				: { first_audio_ms: [...this.firstAudio] }),
		};
	}
}

/**
 * The nearest-rank percentile: the smallest sample with at least `quantile` of the samples at
 * or below it. It is always one of the samples (no interpolation), so small runs give exact,
 * explainable values: the p95 of 20 samples is the 19th smallest. Null when there are none.
 */
export function percentile(
	values: readonly number[],
	quantile: number,
): number | null {
	if (!(quantile > 0 && quantile <= 1))
		throw new RangeError("a quantile is above 0 and at most 1");
	if (values.some((value) => !Number.isFinite(value)))
		throw new RangeError("a sample is a finite number");
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.max(1, Math.ceil(quantile * sorted.length));
	return sorted[rank - 1] as number;
}

export interface MetricSummary {
	readonly count: number;
	readonly p50: number | null;
	readonly p95: number | null;
	readonly max: number | null;
}

export function summarize(values: readonly number[]): MetricSummary {
	return {
		count: values.length,
		p50: percentile(values, 0.5),
		p95: percentile(values, 0.95),
		max: percentile(values, 1),
	};
}
