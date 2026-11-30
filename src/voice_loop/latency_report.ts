import {
	type BargeInWhen,
	type MetricSummary,
	type RecorderData,
	summarize,
} from "./latency_recorder.js";
import {
	atMost,
	type Check,
	cutShortCheck,
	type Expected,
	expectedOf,
	tally,
	totalsChecks,
} from "./report_checks.js";
import type { PlanTotals } from "./run_plan.js";

export type { Check, Expected } from "./report_checks.js";

/**
 * The run report: per-metric p50, p95 and max, the counts, and a verdict against pass bars.
 * It is a pure function of a recorder snapshot. Invariant 9 (claim only the layer observed) is
 * written into the output itself: every report names the layer it measured, and a run against
 * a scripted model says its latency figures are no evidence about a real one.
 */
export const REPORT_SCHEMA_VERSION = 4;

export const SCRIPTED_NOTICE =
	"scripted model: latency figures are not evidence about a real model";
const UNDECLARED_NOTICE =
	"the brain's model was not declared (--brain-model): the latency figures are evidence about no particular model, and the run does not pass";
const LAYER_NOTICE =
	"layer observed: text over HTTP to the brain API; no audio, no speech recognition or synthesis, no telephony and no carrier network is in any figure";
const AUDIO_LAYER_NOTICE =
	"layer observed: text over HTTP to the brain API, plus the synthesis time of the voice given to the run, taken beside the stream; no audio is played or heard, no speech recognition, telephony or carrier network is in any figure; first_audio_ms is over every turn, the greeting included";
const BARGE_IN_NOTICE =
	"barge_in_report_idle_ms is the round trip of an interrupted report sent when nothing is streaming; barge_in_mid_stream_wait_ms runs from an interrupted report sent while its turn is still streaming until that turn's turn_end, when the caller's words may be sent; this is not the time for audio to stop, which is the transport's and is not measured here";
const MID_STREAM_NOTICE =
	"barge_in_mid_stream_wait_ms is expected to exceed its limit against a live model until the brain's interrupted-turn fix lands (BR-1): the brain answers the report only when the model's turn is over; it is not judged unless --judge-mid-stream-wait is given";
const callLimitNotice = (calls: number): string =>
	`brain_call_limit_reached: ${calls} call(s) were answered on the brain's call-limit path and their scripts were not played: the brain under test is over limits.max_withheld_calls_per_day (calls with no caller id), limits.max_calls_per_day or limits.max_calls_per_number_per_day, each counted over a rolling 24 hours; that is this run's or an earlier run's doing, not a fault in the conversation (docs/runbooks/voice_loop.md)`;
const SAMPLES_NOTICE =
	"percentiles are nearest rank: below 20 samples a p95 is the largest sample, so a bar with fewer samples than the minimum is no_data, not a pass";

/** What kind of model the brain under test ran, as declared by whoever started the run. */
export type ModelKind = "scripted" | "live" | "undeclared";

/** Upper limits in milliseconds. A latency bar is "under": a value equal to its limit fails. */
export interface PassBars {
	/** Caller input sent to the first sentence received, 95th percentile. */
	readonly first_say_p95_ms: number;
	/**
	 * The round trip of an interrupted report sent when nothing is streaming, 95th percentile.
	 * NOT the time for audio to stop.
	 */
	readonly barge_in_report_idle_p95_ms: number;
	/**
	 * An interrupted report sent mid-stream until the cut turn's `turn_end`, 95th percentile:
	 * today the rest of the model's turn (BR-1). Judged only when asked for.
	 */
	readonly barge_in_mid_stream_wait_p95_ms: number;
	/** Optional: the same measure as the first, at the median. */
	readonly first_say_p50_ms?: number;
	/**
	 * Request sent to the first line synthesized, 95th percentile (default 2000). Judged only
	 * when a voice recorded samples.
	 */
	readonly first_audio_p95_ms?: number;
}

/**
 * docs/runbooks/staging_call.md section 6 (proposed, from ADR 0001): p95 response under 1.5
 * seconds; and assistant audio stops within 0.5 seconds of a barge-in. The first is applied here
 * to the text layer, which is necessary for the spoken bar and far from sufficient. The second
 * is about audio and cannot be measured here: 0.5 seconds is borrowed as the limit for the
 * two report measures, different quantities, each under its own name.
 */
export const DEFAULT_BARS: PassBars = {
	first_say_p95_ms: 1500,
	barge_in_report_idle_p95_ms: 500,
	barge_in_mid_stream_wait_p95_ms: 500,
	first_audio_p95_ms: 2000,
};

/** Why a latency bar was reported and not judged. */
export const NOT_JUDGED = {
	scripted: "scripted model",
	carried:
		"reports carried inside the next input have no round trip of their own (--report-via input)",
	mid_stream:
		"expected over its limit until the brain's interrupted-turn fix (BR-1); --judge-mid-stream-wait judges it",
} as const;

/** Which latency bars count towards the verdict, beyond what the model kind decides. */
export interface Judged {
	/** The idle report bar (default true). False when no report makes a round trip of its own. */
	readonly idle_report?: boolean;
	/** The mid-stream wait bar (default false: see NOT_JUDGED.mid_stream). */
	readonly mid_stream_wait?: boolean;
}

/** The fewest samples a latency bar is judged on: with 20, a p95 is no longer just the maximum. */
export const DEFAULT_MIN_SAMPLES = 20;

export const METRIC_NAMES = [
	"client_first_say_ms",
	"client_turn_ms",
	"brain_first_sentence_ms",
	"brain_llm_ttft_ms",
	"brain_tool_ms",
	"brain_total_ms",
	"barge_in_report_idle_ms",
	"barge_in_mid_stream_wait_ms",
	"first_audio_ms",
] as const;
export type MetricName = (typeof METRIC_NAMES)[number];

export interface VoiceLoopReport {
	readonly schema_version: typeof REPORT_SCHEMA_VERSION;
	/** UTC, ISO 8601. */
	readonly generated_at: string;
	readonly model_kind: ModelKind;
	readonly notices: readonly string[];
	/**
	 * `call_limited`: answered on the brain's call-limit path, so not played (not `failed`).
	 * `cut_short`: ended before every step of its script was played (not `failed` either).
	 */
	readonly calls: {
		total: number;
		completed: number;
		failed: number;
		call_limited: number;
		cut_short: number;
	};
	/** Every turn read; the latency metrics below are over `input` turns (a caller spoke). */
	readonly turns: {
		total: number;
		greeting: number;
		input: number;
		transfer_result: number;
	};
	readonly metrics: Readonly<Record<MetricName, MetricSummary>>;
	/** `not_interrupted`: the caller had heard the whole turn, so nothing was cut (no sample). */
	readonly barge_ins: { total: number; outcomes: Record<string, number> };
	/** Hang-ups a script asked for mid-turn, and how many found the turn already over. */
	readonly hangups: { total: number; mid_turn: number; not_mid_turn: number };
	readonly false_interruptions: number;
	readonly read_backs: {
		checked: number;
		/** Read-backs whose digits were not the caller's. */
		digit_errors: number;
		right_first_time: number;
		/** Wrong at least once, then corrected and confirmed. */
		recovered: number;
		unrecovered: number;
	};
	readonly distortions: {
		/** Applied. */
		total: number;
		by_kind: Record<string, number>;
		/** Asked for by a script and not applicable to its text. */
		skipped: number;
		skipped_by_kind: Record<string, number>;
	};
	readonly contract_errors: {
		total: number;
		by_reason: Record<string, number>;
	};
	/** What the plan asked the scripts to reach (null when no plan was given, so none is judged). */
	readonly expected: Expected | null;
	readonly bars: PassBars;
	readonly min_samples: number;
	readonly verdict: {
		pass: boolean;
		/** Repeated here so that a verdict is never read without it. */
		model_kind: ModelKind;
		checks: readonly Check[];
	};
}

const present = (values: readonly (number | null)[]): number[] =>
	values.filter((value): value is number => value !== null);

const reportMs = (data: RecorderData, when: BargeInWhen): number[] =>
	present(
		data.barge_ins.filter((b) => b.when === when).map((b) => b.report_ms),
	);

/**
 * A latency bar: the percentile must be under its limit, on at least `min` samples. With
 * `notJudged` it is reported with the same numbers and judged not at all.
 */
function under(
	name: string,
	limit: number,
	{ p95, p50, count }: MetricSummary,
	min: number,
	notJudged: string | undefined,
	at: "p95" | "p50" = "p95",
): Check {
	const observed = at === "p95" ? p95 : p50;
	const head = { name, limit, limit_is: "under" as const, observed, count };
	if (notJudged !== undefined)
		return { ...head, result: "not_judged", not_judged_because: notJudged };
	const result =
		observed === null || count < min
			? "no_data"
			: observed < limit
				? "pass"
				: "fail";
	return { ...head, result };
}

export function buildReport(
	data: RecorderData,
	options: {
		readonly model_kind: ModelKind;
		readonly generated_at: Date;
		readonly bars?: PassBars;
		/** The fewest samples a latency bar is judged on (default 20). */
		readonly min_samples?: number;
		readonly judge?: Judged;
		/**
		 * What the run's plan asks the scripts to reach (run_plan.ts, expectedTotals). Without it
		 * no total is judged and `expected` is null; `pnpm voice:loop` always gives it, and a
		 * transport that builds its own report should too.
		 */
		readonly plan?: PlanTotals;
	},
): VoiceLoopReport {
	const bars = options.bars ?? DEFAULT_BARS;
	const min = options.min_samples ?? DEFAULT_MIN_SAMPLES;
	if (!(Number.isInteger(min) && min >= 1))
		throw new RangeError("min_samples is a whole number, one or more");
	const inputs = data.turns.filter((turn) => turn.kind === "input");
	const brain = inputs.flatMap((turn) =>
		turn.brain === null ? [] : [turn.brain],
	);
	const metrics: Record<MetricName, MetricSummary> = {
		client_first_say_ms: summarize(
			present(inputs.map((t) => t.client_first_say_ms)),
		),
		client_turn_ms: summarize(present(inputs.map((t) => t.client_turn_ms))),
		brain_first_sentence_ms: summarize(
			present(brain.map((m) => m.first_sentence_ms)),
		),
		brain_llm_ttft_ms: summarize(present(brain.map((m) => m.llm_ttft_ms))),
		brain_tool_ms: summarize(brain.map((m) => m.tool_ms)),
		brain_total_ms: summarize(brain.map((m) => m.total_ms)),
		barge_in_report_idle_ms: summarize(reportMs(data, "idle")),
		barge_in_mid_stream_wait_ms: summarize(reportMs(data, "mid_stream")),
		first_audio_ms: summarize(data.first_audio_ms ?? []),
	};
	const heardAudio = metrics.first_audio_ms.count > 0;
	const limited = data.calls.filter((call) => call.call_limited === true);
	const callLimited = limited.length;
	const cutShort = data.calls.filter((call) => call.cut_short === true).length;
	const failedCalls =
		data.calls.filter((call) => !call.completed).length -
		callLimited -
		cutShort;
	const expected =
		options.plan === undefined ? null : expectedOf(data, options.plan);
	// A scripted model's timings are Fastify and the database on this machine: load alone could
	// fail them and a quiet machine pass them, so they are reported and never judged.
	const scripted =
		options.model_kind === "scripted" ? NOT_JUDGED.scripted : undefined;
	const judge = options.judge ?? {};
	const confirmed = data.read_backs.filter((r) => r.confirmed);
	const unrecovered = data.read_backs.length - confirmed.length;
	const skipped = data.distortions_skipped.length;
	const notInterrupted = data.barge_ins.filter(
		(b) => b.outcome === "not_interrupted",
	).length;
	const notMidTurn = data.hangups.filter((h) => !h.mid_turn).length;
	const first = metrics.client_first_say_ms;
	const checks: Check[] = [
		atMost("model_undeclared", 0, options.model_kind === "undeclared" ? 1 : 0),
		under("first_say_p95_ms", bars.first_say_p95_ms, first, min, scripted),
		...(bars.first_say_p50_ms === undefined
			? []
			: [
					under(
						"first_say_p50_ms",
						bars.first_say_p50_ms,
						first,
						min,
						scripted,
						"p50",
					),
				]),
		under(
			"barge_in_report_idle_p95_ms",
			bars.barge_in_report_idle_p95_ms,
			metrics.barge_in_report_idle_ms,
			min,
			scripted ??
				(judge.idle_report === false ? NOT_JUDGED.carried : undefined),
		),
		under(
			"barge_in_mid_stream_wait_p95_ms",
			bars.barge_in_mid_stream_wait_p95_ms,
			metrics.barge_in_mid_stream_wait_ms,
			min,
			scripted ??
				(judge.mid_stream_wait === true ? undefined : NOT_JUDGED.mid_stream),
		),
		...(heardAudio
			? [
					under(
						"first_audio_p95_ms",
						bars.first_audio_p95_ms ??
							(DEFAULT_BARS.first_audio_p95_ms as number),
						metrics.first_audio_ms,
						min,
						scripted,
					),
				]
			: []),
		atMost("contract_errors", 0, data.contract_errors.length),
		atMost("failed_calls", 0, failedCalls),
		// A call ended before its script's last step did not exercise what the script is for.
		cutShortCheck(data),
		// Its own name: a capped call is the run's allowance used up, not a conversation gone wrong.
		atMost("brain_call_limit_reached", 0, callLimited),
		// The point of a script: a value dictated through a distortion is read back right in the end.
		atMost("read_backs_unrecovered", 0, unrecovered),
		// A distortion that could not be applied measured nothing: no data, never a pass.
		{
			...atMost("distortions_skipped", 0, skipped),
			result: skipped === 0 ? "pass" : "no_data",
		},
		// An interruption a script asked for that cut nothing did not test an interruption.
		atMost("barge_ins_not_interrupted", 0, notInterrupted),
		atMost("hangups_not_mid_turn", 0, notMidTurn),
		// The second line of defence: the totals the plan asks for, never "0 of 0" as a pass.
		...(expected === null ? [] : totalsChecks(data, expected)),
	];
	const count = (kind: string): number =>
		data.turns.filter((turn) => turn.kind === kind).length;
	return {
		schema_version: REPORT_SCHEMA_VERSION,
		generated_at: options.generated_at.toISOString(),
		model_kind: options.model_kind,
		notices: [
			...(options.model_kind === "scripted" ? [SCRIPTED_NOTICE] : []),
			...(options.model_kind === "undeclared" ? [UNDECLARED_NOTICE] : []),
			heardAudio ? AUDIO_LAYER_NOTICE : LAYER_NOTICE,
			BARGE_IN_NOTICE,
			MID_STREAM_NOTICE,
			SAMPLES_NOTICE,
			...(callLimited === 0 ? [] : [callLimitNotice(callLimited)]),
		],
		calls: {
			total: data.calls.length,
			completed: data.calls.length - failedCalls - callLimited - cutShort,
			failed: failedCalls,
			call_limited: callLimited,
			cut_short: cutShort,
		},
		turns: {
			total: data.turns.length,
			greeting: count("greeting"),
			input: count("input"),
			transfer_result: count("transfer_result"),
		},
		metrics,
		barge_ins: {
			total: data.barge_ins.length,
			outcomes: tally(data.barge_ins.map((b) => b.outcome)),
		},
		hangups: {
			total: data.hangups.length,
			mid_turn: data.hangups.length - notMidTurn,
			not_mid_turn: notMidTurn,
		},
		false_interruptions: data.false_interruptions,
		read_backs: {
			checked: data.read_backs.length,
			digit_errors: data.read_backs.reduce((sum, r) => sum + r.mismatches, 0),
			right_first_time: confirmed.filter((r) => r.mismatches === 0).length,
			recovered: confirmed.filter((r) => r.mismatches > 0).length,
			unrecovered,
		},
		distortions: {
			total: data.distortions.length,
			by_kind: tally(data.distortions),
			skipped,
			skipped_by_kind: tally(data.distortions_skipped),
		},
		contract_errors: {
			total: data.contract_errors.length,
			by_reason: tally(data.contract_errors),
		},
		expected,
		bars,
		min_samples: min,
		verdict: {
			// A bar that is not judged counts in neither direction; no_data is never a pass.
			pass: checks.every(
				(check) => check.result === "pass" || check.result === "not_judged",
			),
			model_kind: options.model_kind,
			checks,
		},
	};
}

export { renderTable } from "./report_table.js";
