import {
	type MetricSummary,
	type RecorderData,
	summarize,
} from "./latency_recorder.js";

/**
 * The run report: per-metric p50, p95 and max, the counts, and a verdict against pass bars.
 * It is a pure function of a recorder snapshot. Invariant 9 (claim only the layer observed) is
 * written into the output itself: every report names the layer it measured, and a run against
 * a scripted model says its latency figures are no evidence about a real one.
 */
export const REPORT_SCHEMA_VERSION = 1;

export const SCRIPTED_NOTICE =
	"scripted model: latency figures are not evidence about a real model";
const UNDECLARED_NOTICE =
	"the brain's model was not declared (--brain-model): the latency figures are evidence about no particular model";
const LAYER_NOTICE =
	"layer observed: text over HTTP to the brain API; no audio, no speech recognition or synthesis, no telephony and no carrier network is in any figure";
const BARGE_IN_NOTICE =
	"barge_in_report_ms is the brain's share of a barge-in (the interrupted report sent to its answer); the time for audio to stop is the transport's and is not measured here";

/** What kind of model the brain under test ran, as declared by whoever started the run. */
export type ModelKind = "scripted" | "live" | "undeclared";

/** Upper limits in milliseconds. A value equal to its limit passes. */
export interface PassBars {
	/** Caller input sent to the first sentence received, 95th percentile. */
	readonly first_say_p95_ms: number;
	/** The interrupted report sent to its answer, 95th percentile. */
	readonly barge_in_p95_ms: number;
	/** Optional: the same measure as the first, at the median. */
	readonly first_say_p50_ms?: number;
}

/**
 * docs/runbooks/staging_call.md section 6 (proposed, from ADR 0001): 95% of responses within
 * 1.5 seconds, and assistant audio stops within 0.5 seconds of a barge-in. Here they are applied
 * to the text layer only, which is necessary for the spoken bar and far from sufficient.
 */
export const DEFAULT_BARS: PassBars = {
	first_say_p95_ms: 1500,
	barge_in_p95_ms: 500,
};

export interface Check {
	readonly name: string;
	readonly limit: number;
	readonly observed: number | null;
	/** `no_data`: nothing was measured, so the bar is not shown to hold. */
	readonly result: "pass" | "fail" | "no_data";
}

export const METRIC_NAMES = [
	"client_first_say_ms",
	"client_turn_ms",
	"brain_first_sentence_ms",
	"brain_llm_ttft_ms",
	"brain_tool_ms",
	"brain_total_ms",
	"barge_in_report_ms",
] as const;
export type MetricName = (typeof METRIC_NAMES)[number];

export interface VoiceLoopReport {
	readonly schema_version: typeof REPORT_SCHEMA_VERSION;
	/** UTC, ISO 8601. */
	readonly generated_at: string;
	readonly model_kind: ModelKind;
	readonly notices: readonly string[];
	readonly calls: { total: number; completed: number; failed: number };
	/** Every turn read; the latency metrics below are over `input` turns (a caller spoke). */
	readonly turns: {
		total: number;
		greeting: number;
		input: number;
		transfer_result: number;
	};
	readonly metrics: Readonly<Record<MetricName, MetricSummary>>;
	readonly barge_ins: { total: number; outcomes: Record<string, number> };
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
	readonly distortions: { total: number; by_kind: Record<string, number> };
	readonly contract_errors: {
		total: number;
		by_reason: Record<string, number>;
	};
	readonly bars: PassBars;
	readonly verdict: { pass: boolean; checks: readonly Check[] };
}

function tally(values: readonly string[]): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
	return counts;
}

const present = (values: readonly (number | null)[]): number[] =>
	values.filter((value): value is number => value !== null);

function upTo(name: string, limit: number, observed: number | null): Check {
	const result =
		observed === null ? "no_data" : observed <= limit ? "pass" : "fail";
	return { name, limit, observed, result };
}

export function buildReport(
	data: RecorderData,
	options: {
		readonly model_kind: ModelKind;
		readonly generated_at: Date;
		readonly bars?: PassBars;
	},
): VoiceLoopReport {
	const bars = options.bars ?? DEFAULT_BARS;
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
		barge_in_report_ms: summarize(
			present(data.barge_ins.map((b) => b.report_ms)),
		),
	};
	const failedCalls = data.calls.filter((call) => !call.completed).length;
	const checks: Check[] = [
		upTo(
			"first_say_p95_ms",
			bars.first_say_p95_ms,
			metrics.client_first_say_ms.p95,
		),
		...(bars.first_say_p50_ms === undefined
			? []
			: [
					upTo(
						"first_say_p50_ms",
						bars.first_say_p50_ms,
						metrics.client_first_say_ms.p50,
					),
				]),
		upTo(
			"barge_in_p95_ms",
			bars.barge_in_p95_ms,
			metrics.barge_in_report_ms.p95,
		),
		upTo("contract_errors", 0, data.contract_errors.length),
		upTo("failed_calls", 0, failedCalls),
	];
	const count = (kind: string): number =>
		data.turns.filter((turn) => turn.kind === kind).length;
	const confirmed = data.read_backs.filter((r) => r.confirmed);
	return {
		schema_version: REPORT_SCHEMA_VERSION,
		generated_at: options.generated_at.toISOString(),
		model_kind: options.model_kind,
		notices: [
			...(options.model_kind === "scripted" ? [SCRIPTED_NOTICE] : []),
			...(options.model_kind === "undeclared" ? [UNDECLARED_NOTICE] : []),
			LAYER_NOTICE,
			BARGE_IN_NOTICE,
		],
		calls: {
			total: data.calls.length,
			completed: data.calls.length - failedCalls,
			failed: failedCalls,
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
		false_interruptions: data.false_interruptions,
		read_backs: {
			checked: data.read_backs.length,
			digit_errors: data.read_backs.reduce((sum, r) => sum + r.mismatches, 0),
			right_first_time: confirmed.filter((r) => r.mismatches === 0).length,
			recovered: confirmed.filter((r) => r.mismatches > 0).length,
			unrecovered: data.read_backs.length - confirmed.length,
		},
		distortions: {
			total: data.distortions.length,
			by_kind: tally(data.distortions),
		},
		contract_errors: {
			total: data.contract_errors.length,
			by_reason: tally(data.contract_errors),
		},
		bars,
		verdict: {
			pass: checks.every((check) => check.result === "pass"),
			checks,
		},
	};
}

const ms = (value: number | null): string =>
	value === null ? "-" : value.toFixed(1);
const counts = (record: Record<string, number>): string =>
	Object.entries(record)
		.map(([name, n]) => `${name} ${n}`)
		.join(", ") || "none";

/** A short table for a person; the JSON report is the record. */
export function renderTable(report: VoiceLoopReport): string {
	const lines: string[] = [];
	for (const notice of report.notices) lines.push(`NOTE ${notice}`);
	lines.push(
		`calls ${report.calls.total} (completed ${report.calls.completed}, failed ${report.calls.failed}); turns ${report.turns.total} (caller input ${report.turns.input}, greeting ${report.turns.greeting}, transfer result ${report.turns.transfer_result})`,
	);
	lines.push(
		`${"metric (caller-input turns)".padEnd(28)}${["count", "p50", "p95", "max"].map((h) => h.padStart(10)).join("")}`,
	);
	for (const name of METRIC_NAMES) {
		const m = report.metrics[name];
		lines.push(
			`${name.padEnd(28)}${[String(m.count), ms(m.p50), ms(m.p95), ms(m.max)].map((cell) => cell.padStart(10)).join("")}`,
		);
	}
	lines.push(
		`barge-ins ${report.barge_ins.total}: ${counts(report.barge_ins.outcomes)}; false interruptions ${report.false_interruptions}`,
	);
	const r = report.read_backs;
	lines.push(
		`read-backs checked ${r.checked}: digit errors ${r.digit_errors}, right first time ${r.right_first_time}, recovered ${r.recovered}, unrecovered ${r.unrecovered}; distortions applied ${report.distortions.total}: ${counts(report.distortions.by_kind)}`,
	);
	lines.push(
		`contract errors ${report.contract_errors.total}: ${counts(report.contract_errors.by_reason)}`,
	);
	for (const check of report.verdict.checks)
		lines.push(
			`${check.result.toUpperCase().padEnd(8)}${check.name}: observed ${check.observed === null ? "nothing" : check.name.endsWith("_ms") ? ms(check.observed) : check.observed}, limit ${check.limit}`,
		);
	lines.push(`verdict: ${report.verdict.pass ? "PASS" : "FAIL"}`);
	return `${lines.join("\n")}\n`;
}
