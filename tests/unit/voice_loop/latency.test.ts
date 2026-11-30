// The latency recorder and its report: exact percentiles on small fixed inputs, the counts, the
// pass bars, and the sentence that keeps a scripted run from being read as model evidence.
import { describe, expect, test } from "vitest";
import {
	LatencyRecorder,
	percentile,
	summarize,
} from "../../../src/voice_loop/latency_recorder.js";
import {
	buildReport,
	DEFAULT_BARS,
	DEFAULT_MIN_SAMPLES,
	REPORT_SCHEMA_VERSION,
	renderTable,
	SCRIPTED_NOTICE,
} from "../../../src/voice_loop/latency_report.js";

const brain = (first: number | null, total = 10) => ({
	llm_ttft_ms: first === null ? null : first / 2,
	first_sentence_ms: first,
	tool_ms: 1,
	llm_calls: 1,
	total_ms: total,
});
const AT = new Date("2026-11-21T10:00:00.000Z");

describe("percentile (nearest rank)", () => {
	test("exact values on small inputs", () => {
		expect(percentile([10, 20, 30, 40], 0.5)).toBe(20);
		expect(percentile([10, 20, 30, 40], 0.95)).toBe(40);
		expect(percentile([10, 20, 30, 40, 50], 0.5)).toBe(30);
		expect(percentile([7], 0.5)).toBe(7);
		expect(percentile([7], 0.95)).toBe(7);
		const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
		expect(percentile(hundred, 0.5)).toBe(50);
		expect(percentile(hundred, 0.95)).toBe(95);
		expect(percentile(hundred, 1)).toBe(100);
		const twenty = Array.from({ length: 20 }, (_, i) => (i + 1) * 100);
		expect(percentile(twenty, 0.95)).toBe(1900);
		expect(percentile(twenty.slice(0, 19), 0.95)).toBe(1900);
	});
	test("order of the input does not matter and the input is not changed", () => {
		const values = [40, 10, 30, 20];
		expect(percentile(values, 0.5)).toBe(20);
		expect(values).toEqual([40, 10, 30, 20]);
	});
	test("no samples is null, never zero", () => {
		expect(percentile([], 0.5)).toBeNull();
		expect(summarize([])).toEqual({
			count: 0,
			p50: null,
			p95: null,
			max: null,
		});
	});
	test("the rank is the plain ceiling: every size from 1 to 200 agrees with counting by hand", () => {
		for (let n = 1; n <= 200; n++) {
			const values = Array.from({ length: n }, (_, i) => i + 1);
			for (const q of [0.5, 0.9, 0.95, 0.99]) {
				// The smallest sample with at least q of the samples at or below it.
				const byHand = values.find((v) => v / n >= q - 1e-12);
				expect(percentile(values, q), `n=${n} q=${q}`).toBe(byHand);
			}
		}
	});
	test("a quantile outside (0, 1] or a value that is not a finite number is refused", () => {
		expect(() => percentile([1], 0)).toThrow(RangeError);
		expect(() => percentile([1], 1.1)).toThrow(RangeError);
		expect(() => percentile([1, Number.NaN], 0.5)).toThrow(RangeError);
	});
	test("summarize", () => {
		expect(summarize([300, 100, 200])).toEqual({
			count: 3,
			p50: 200,
			p95: 300,
			max: 300,
		});
	});
});

describe("what the recorder refuses", () => {
	const turnWith = (first: number | null, whole: number | null) => ({
		script: "a",
		kind: "input" as const,
		client_first_say_ms: first,
		client_turn_ms: whole,
		brain: null,
	});
	test.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
		"a duration of %d is a broken clock: a RangeError where it is recorded, and nothing is kept",
		(bad) => {
			const r = new LatencyRecorder();
			expect(() => r.recordTurn(turnWith(bad, 5))).toThrow(RangeError);
			expect(() => r.recordTurn(turnWith(5, bad))).toThrow(RangeError);
			expect(() =>
				r.recordBargeIn({ outcome: "accepted", report_ms: bad, when: "idle" }),
			).toThrow(RangeError);
			expect(r.snapshot().turns).toEqual([]);
			expect(r.snapshot().barge_ins).toEqual([]);
		},
	);
	test("zero and null are durations", () => {
		const r = new LatencyRecorder();
		r.recordTurn(turnWith(0, null));
		r.recordBargeIn({ outcome: "failed", report_ms: null, when: "idle" });
		expect(r.snapshot().turns).toHaveLength(1);
		expect(r.snapshot().barge_ins).toHaveLength(1);
	});
});

function recorded(): LatencyRecorder {
	const r = new LatencyRecorder();
	r.recordCall({ script: "a", completed: true });
	r.recordTurn({
		script: "a",
		kind: "greeting",
		client_first_say_ms: 5,
		client_turn_ms: 9,
		brain: brain(4),
	});
	r.recordTurn({
		script: "a",
		kind: "input",
		client_first_say_ms: 100,
		client_turn_ms: 150,
		brain: brain(80, 140),
	});
	r.recordTurn({
		script: "a",
		kind: "input",
		client_first_say_ms: 300,
		client_turn_ms: 400,
		brain: brain(250, 390),
	});
	r.recordTurn({
		script: "a",
		kind: "input",
		client_first_say_ms: 200,
		client_turn_ms: 260,
		brain: brain(150, 255),
	});
	// A turn that said nothing: counted as a turn, absent from the first-say samples.
	r.recordTurn({
		script: "a",
		kind: "input",
		client_first_say_ms: null,
		client_turn_ms: 20,
		brain: brain(null, 15),
	});
	r.recordBargeIn({ outcome: "accepted", report_ms: 12, when: "idle" });
	r.recordBargeIn({ outcome: "accepted", report_ms: 30, when: "idle" });
	r.recordBargeIn({
		outcome: "spoken_not_a_prefix",
		report_ms: 8,
		when: "idle",
	});
	return r;
}

describe("the report", () => {
	test("per-metric p50, p95 and max over caller-input turns, with the brain's own figures beside the client's", () => {
		const report = buildReport(recorded().snapshot(), {
			model_kind: "scripted",
			generated_at: AT,
			min_samples: 1,
		});
		expect(report.schema_version).toBe(REPORT_SCHEMA_VERSION);
		expect(report.generated_at).toBe("2026-11-21T10:00:00.000Z");
		expect(report.calls).toEqual({
			total: 1,
			completed: 1,
			failed: 0,
			call_limited: 0,
			cut_short: 0,
		});
		expect(report.turns).toEqual({
			total: 5,
			greeting: 1,
			input: 4,
			transfer_result: 0,
		});
		expect(report.metrics.client_first_say_ms).toEqual({
			count: 3,
			p50: 200,
			p95: 300,
			max: 300,
		});
		expect(report.metrics.client_turn_ms).toEqual({
			count: 4,
			p50: 150,
			p95: 400,
			max: 400,
		});
		expect(report.metrics.brain_first_sentence_ms).toEqual({
			count: 3,
			p50: 150,
			p95: 250,
			max: 250,
		});
		expect(report.metrics.brain_llm_ttft_ms).toEqual({
			count: 3,
			p50: 75,
			p95: 125,
			max: 125,
		});
		expect(report.metrics.brain_total_ms).toEqual({
			count: 4,
			p50: 140,
			p95: 390,
			max: 390,
		});
		expect(report.metrics.brain_tool_ms).toEqual({
			count: 4,
			p50: 1,
			p95: 1,
			max: 1,
		});
		expect(report.metrics.barge_in_report_idle_ms).toEqual({
			count: 3,
			p50: 12,
			p95: 30,
			max: 30,
		});
		expect(report.metrics.barge_in_mid_stream_wait_ms.count).toBe(0);
		expect(report.barge_ins).toEqual({
			total: 3,
			outcomes: { accepted: 2, spoken_not_a_prefix: 1 },
		});
	});

	test("the default bars: p95 under 1.5 s to the first sentence (the staging runbook's), under 0.5 s for each barge-in measure, and under 2 s to the first audio", () => {
		expect(DEFAULT_BARS).toEqual({
			first_say_p95_ms: 1500,
			barge_in_report_idle_p95_ms: 500,
			barge_in_mid_stream_wait_p95_ms: 500,
			first_audio_p95_ms: 2000,
		});
	});

	test("passes when every bar holds and every count is clean; each check is named", () => {
		const r = new LatencyRecorder();
		r.recordCall({ script: "a", completed: true });
		r.recordTurn({
			script: "a",
			kind: "input",
			client_first_say_ms: 100,
			client_turn_ms: 150,
			brain: brain(80),
		});
		r.recordBargeIn({ outcome: "accepted", report_ms: 12, when: "idle" });
		const report = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(report.verdict.pass).toBe(true);
		// No audio was recorded: the first-audio bar is absent, or present once and not judged
		// (tests/unit/voice_loop/audio_latency.test.ts); every other check is today's, in order.
		const audio = report.verdict.checks.filter(
			(c) => c.name === "first_audio_p95_ms",
		);
		expect(audio.length).toBeLessThanOrEqual(1);
		expect(audio.every((c) => c.result === "not_judged")).toBe(true);
		expect(
			report.verdict.checks
				.filter((c) => c.name !== "first_audio_p95_ms")
				.map((c) => [c.name, c.result]),
		).toEqual([
			["model_undeclared", "pass"],
			["first_say_p95_ms", "pass"],
			["barge_in_report_idle_p95_ms", "pass"],
			["barge_in_mid_stream_wait_p95_ms", "not_judged"],
			["contract_errors", "pass"],
			["failed_calls", "pass"],
			["scripts_cut_short", "pass"],
			["brain_call_limit_reached", "pass"],
			["read_backs_unrecovered", "pass"],
			["distortions_skipped", "pass"],
			["barge_ins_not_interrupted", "pass"],
			["hangups_not_mid_turn", "pass"],
		]);
	});

	test("a latency bar is 'under': a value equal to its limit does not pass (the staging bar says under 1.5 seconds)", () => {
		const at = (ms: number) => {
			const r = new LatencyRecorder();
			r.recordTurn({
				script: "a",
				kind: "input",
				client_first_say_ms: ms,
				client_turn_ms: ms,
				brain: null,
			});
			r.recordBargeIn({ outcome: "accepted", report_ms: 1, when: "idle" });
			return buildReport(r.snapshot(), {
				model_kind: "live",
				generated_at: AT,
				min_samples: 1,
				bars: { ...DEFAULT_BARS, first_say_p95_ms: 250 },
			}).verdict;
		};
		expect(at(249.5).pass).toBe(true);
		expect(at(250).pass).toBe(false);
		expect(at(250).checks[1]).toEqual({
			name: "first_say_p95_ms",
			limit: 250,
			limit_is: "under",
			observed: 250,
			count: 1,
			result: "fail",
		});
	});

	test("a bar with no samples is no_data and the verdict fails closed", () => {
		const r = new LatencyRecorder();
		r.recordTurn({
			script: "a",
			kind: "input",
			client_first_say_ms: 100,
			client_turn_ms: 150,
			brain: null,
		});
		const report = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(report.verdict.checks[2]).toEqual({
			name: "barge_in_report_idle_p95_ms",
			limit: 500,
			limit_is: "under",
			observed: null,
			count: 0,
			result: "no_data",
		});
		expect(report.verdict.pass).toBe(false);
	});

	test("a bar with fewer samples than the minimum is no_data, whatever it observed; the default minimum is 20", () => {
		const withSamples = (n: number, min_samples?: number) => {
			const r = new LatencyRecorder();
			for (let i = 0; i < n; i++) {
				r.recordTurn({
					script: "a",
					kind: "input",
					client_first_say_ms: 10,
					client_turn_ms: 10,
					brain: null,
				});
				r.recordBargeIn({ outcome: "accepted", report_ms: 5, when: "idle" });
			}
			return buildReport(r.snapshot(), {
				model_kind: "live",
				generated_at: AT,
				...(min_samples === undefined ? {} : { min_samples }),
			});
		};
		expect(DEFAULT_MIN_SAMPLES).toBe(20);
		const short = withSamples(19);
		expect(short.min_samples).toBe(20);
		expect(short.verdict.pass).toBe(false);
		expect(short.verdict.checks[1]).toEqual({
			name: "first_say_p95_ms",
			limit: 1500,
			limit_is: "under",
			observed: 10,
			count: 19,
			result: "no_data",
		});
		expect(short.verdict.checks[2]).toMatchObject({
			name: "barge_in_report_idle_p95_ms",
			count: 19,
			result: "no_data",
		});
		expect(withSamples(20).verdict.pass).toBe(true);
		expect(withSamples(19, 19).verdict.pass).toBe(true);
		expect(withSamples(2, 3).verdict.pass).toBe(false);
		expect(renderTable(short)).toContain(
			"NO_DATA first_say_p95_ms: observed 10.0 over 19 sample(s) (fewer than the 20 required), limit under 1500",
		);
	});

	test("an unrecovered read-back fails the run: a dictated value that was never read back right is the script's point", () => {
		const r = recorded();
		r.recordReadBack({ mismatches: 1, confirmed: true });
		const ok = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(ok.verdict.pass).toBe(true);
		r.recordReadBack({ mismatches: 3, confirmed: false });
		const bad = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(bad.verdict.pass).toBe(false);
		expect(
			bad.verdict.checks.find((c) => c.name === "read_backs_unrecovered"),
		).toEqual({
			name: "read_backs_unrecovered",
			limit: 0,
			limit_is: "at_most",
			observed: 1,
			result: "fail",
		});
	});

	test("a distortion that found nowhere to apply is no_data for its check, never a pass", () => {
		const r = recorded();
		r.recordSkippedDistortion("teen_ty");
		const report = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(report.distortions).toEqual({
			total: 0,
			by_kind: {},
			skipped: 1,
			skipped_by_kind: { teen_ty: 1 },
		});
		expect(
			report.verdict.checks.find((c) => c.name === "distortions_skipped"),
		).toMatchObject({ observed: 1, result: "no_data" });
		expect(report.verdict.pass).toBe(false);
	});

	test("a barge-in that heard the whole turn is reported as not interrupted, is no latency sample, and fails its check", () => {
		const r = recorded();
		r.recordBargeIn({
			outcome: "not_interrupted",
			report_ms: null,
			when: "idle",
		});
		const report = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(report.barge_ins).toEqual({
			total: 4,
			outcomes: { accepted: 2, spoken_not_a_prefix: 1, not_interrupted: 1 },
		});
		expect(report.metrics.barge_in_report_idle_ms.count).toBe(3);
		expect(
			report.verdict.checks.find((c) => c.name === "barge_ins_not_interrupted"),
		).toMatchObject({ observed: 1, limit: 0, result: "fail" });
		expect(report.verdict.pass).toBe(false);
	});

	test("a hang-up that was not mid-turn is counted and fails its check", () => {
		const r = recorded();
		r.recordHangup({ mid_turn: true });
		const ok = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(ok.hangups).toEqual({ total: 1, mid_turn: 1, not_mid_turn: 0 });
		expect(ok.verdict.pass).toBe(true);
		r.recordHangup({ mid_turn: false });
		const bad = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(bad.hangups).toEqual({ total: 2, mid_turn: 1, not_mid_turn: 1 });
		expect(
			bad.verdict.checks.find((c) => c.name === "hangups_not_mid_turn"),
		).toMatchObject({ observed: 1, result: "fail" });
		expect(bad.verdict.pass).toBe(false);
	});

	test("the model kind is on the verdict, in the JSON and on the verdict line; an undeclared model does not pass", () => {
		const of = (model_kind: "scripted" | "live" | "undeclared") =>
			buildReport(recorded().snapshot(), {
				model_kind,
				generated_at: AT,
				min_samples: 1,
			});
		expect(of("scripted").verdict).toMatchObject({
			pass: true,
			model_kind: "scripted",
		});
		expect(renderTable(of("scripted"))).toMatch(
			/\nverdict: PASS \(scripted model; latency not judged: scripted model\)\n$/,
		);
		expect(renderTable(of("live"))).toMatch(
			/\nverdict: PASS \(live model, as declared; not judged: barge_in_mid_stream_wait_p95_ms\)\n$/,
		);
		const undeclared = of("undeclared");
		expect(undeclared.verdict.pass).toBe(false);
		expect(undeclared.verdict.model_kind).toBe("undeclared");
		expect(undeclared.verdict.checks[0]).toEqual({
			name: "model_undeclared",
			limit: 0,
			limit_is: "at_most",
			observed: 1,
			result: "fail",
		});
		expect(renderTable(undeclared)).toMatch(
			/\nverdict: FAIL \(model not declared; not judged: barge_in_mid_stream_wait_p95_ms\)\n$/,
		);
		expect(JSON.parse(JSON.stringify(undeclared)).verdict.model_kind).toBe(
			"undeclared",
		);
	});

	test("every latency check says how many samples it stands on, in the JSON and in the table", () => {
		const report = buildReport(recorded().snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
			bars: { ...DEFAULT_BARS, first_say_p50_ms: 1000 },
		});
		expect(
			report.verdict.checks
				.filter((c) => c.name.endsWith("_ms"))
				.map((c) => [c.name, c.count]),
		).toEqual([
			["first_say_p95_ms", 3],
			["first_say_p50_ms", 3],
			["barge_in_report_idle_p95_ms", 3],
			["barge_in_mid_stream_wait_p95_ms", 0],
		]);
		const table = renderTable(report);
		expect(table).toContain(
			"PASS    first_say_p95_ms: observed 300.0 over 3 sample(s), limit under 1500",
		);
		expect(table).toContain(
			"PASS    barge_in_report_idle_p95_ms: observed 30.0 over 3 sample(s), limit under 500",
		);
		expect(report.notices.join(" ")).toMatch(
			/barge_in_report_idle_ms .* barge_in_mid_stream_wait_ms .* not the time for audio to stop/,
		);
	});

	test("the optional median bar is checked only when given", () => {
		const report = buildReport(recorded().snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
			bars: { ...DEFAULT_BARS, first_say_p50_ms: 150 },
		});
		expect(
			report.verdict.checks.find((c) => c.name === "first_say_p50_ms"),
		).toEqual({
			name: "first_say_p50_ms",
			limit: 150,
			limit_is: "under",
			observed: 200,
			count: 3,
			result: "fail",
		});
	});

	test("contract errors and failed calls are counted and fail the verdict", () => {
		const r = recorded();
		r.recordContractError("unknown_event");
		r.recordContractError("unknown_event");
		r.recordContractError("unexpected_status");
		r.recordCall({ script: "b", completed: false });
		const report = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(report.contract_errors).toEqual({
			total: 3,
			by_reason: { unknown_event: 2, unexpected_status: 1 },
		});
		expect(report.calls).toEqual({
			total: 2,
			completed: 1,
			failed: 1,
			call_limited: 0,
			cut_short: 0,
		});
		expect(report.verdict.pass).toBe(false);
		expect(
			report.verdict.checks
				.filter((c) => c.result === "fail")
				.map((c) => c.name),
		).toEqual(["contract_errors", "failed_calls"]);
	});

	test("false interruptions, digit errors and distortions are counted", () => {
		const r = recorded();
		r.recordFalseInterruption();
		r.recordDistortion("teen_ty");
		r.recordDistortion("teen_ty");
		r.recordDistortion("drop_digit");
		r.recordReadBack({ mismatches: 0, confirmed: true });
		r.recordReadBack({ mismatches: 1, confirmed: true });
		r.recordReadBack({ mismatches: 2, confirmed: false });
		const report = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(report.false_interruptions).toBe(1);
		expect(report.distortions).toEqual({
			total: 3,
			by_kind: { teen_ty: 2, drop_digit: 1 },
			skipped: 0,
			skipped_by_kind: {},
		});
		expect(report.read_backs).toEqual({
			checked: 3,
			digit_errors: 3,
			right_first_time: 1,
			recovered: 1,
			unrecovered: 1,
		});
	});

	test("a scripted run says its latency figures are not evidence about a real model", () => {
		const scripted = buildReport(recorded().snapshot(), {
			model_kind: "scripted",
			generated_at: AT,
			min_samples: 1,
		});
		expect(SCRIPTED_NOTICE).toBe(
			"scripted model: latency figures are not evidence about a real model",
		);
		expect(scripted.model_kind).toBe("scripted");
		expect(scripted.notices).toContain(SCRIPTED_NOTICE);
		expect(renderTable(scripted)).toContain(SCRIPTED_NOTICE);
		expect(JSON.stringify(scripted)).toContain(SCRIPTED_NOTICE);
		const live = buildReport(recorded().snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(live.notices).not.toContain(SCRIPTED_NOTICE);
	});

	test("an undeclared model is said to be undeclared; every report names the layer it observed", () => {
		const report = buildReport(recorded().snapshot(), {
			model_kind: "undeclared",
			generated_at: AT,
			min_samples: 1,
		});
		expect(report.notices.join(" ")).toMatch(/model was not declared/);
		expect(report.notices.join(" ")).toMatch(/text over HTTP.*no audio/);
	});

	test("the table lists every metric and the verdict", () => {
		const table = renderTable(
			buildReport(recorded().snapshot(), {
				model_kind: "scripted",
				generated_at: AT,
				min_samples: 1,
			}),
		);
		for (const word of [
			"client_first_say_ms",
			"brain_first_sentence_ms",
			"barge_in_report_idle_ms",
			"barge_in_mid_stream_wait_ms",
			"p50",
			"p95",
			"max",
			"200.0",
			"PASS",
			"spoken_not_a_prefix",
		])
			expect(table).toContain(word);
	});

	test("the report survives a JSON round trip unchanged", () => {
		const report = buildReport(recorded().snapshot(), {
			model_kind: "scripted",
			generated_at: AT,
			min_samples: 1,
		});
		expect(JSON.parse(JSON.stringify(report))).toEqual(report);
	});
});

/** `turns` first-sentence samples, `idle` idle reports and `mid` mid-stream waits, each of `ms`. */
function samples(
	n: { turns: number; idle: number; mid: number },
	ms = 10,
): LatencyRecorder {
	const r = new LatencyRecorder();
	r.recordCall({ script: "a", completed: true });
	for (let i = 0; i < n.turns; i++)
		r.recordTurn({
			script: "a",
			kind: "input",
			client_first_say_ms: ms,
			client_turn_ms: ms,
			brain: null,
		});
	for (let i = 0; i < n.idle; i++)
		r.recordBargeIn({ outcome: "accepted", report_ms: ms, when: "idle" });
	for (let i = 0; i < n.mid; i++)
		r.recordBargeIn({
			outcome: "accepted",
			report_ms: ms,
			when: "mid_stream",
		});
	return r;
}
const check = (report: ReturnType<typeof buildReport>, name: string): unknown =>
	report.verdict.checks.find((c) => c.name === name);

describe("what is judged (VLR-16, VLR-17, VLR-15)", () => {
	test("the schema version is 3", () => {
		expect(REPORT_SCHEMA_VERSION).toBe(4);
	});

	test("the two barge-in measures are kept apart: the idle round trip, and the wait for a turn cut mid-stream", () => {
		const r = samples({ turns: 1, idle: 2, mid: 3 });
		r.recordBargeIn({
			outcome: "accepted",
			report_ms: 400,
			when: "mid_stream",
		});
		r.recordBargeIn({ outcome: "accepted", report_ms: 90, when: "idle" });
		const report = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		expect(report.metrics.barge_in_report_idle_ms).toEqual({
			count: 3,
			p50: 10,
			p95: 90,
			max: 90,
		});
		expect(report.metrics.barge_in_mid_stream_wait_ms).toEqual({
			count: 4,
			p50: 10,
			p95: 400,
			max: 400,
		});
	});

	test("with a scripted model every latency bar is reported with its numbers and not judged: a slow machine cannot fail the verdict, a fast one cannot pass it", () => {
		// Every figure is far over its limit, and one bar has no samples at all.
		const slow = buildReport(
			samples({ turns: 3, idle: 0, mid: 2 }, 9000).snapshot(),
			{
				model_kind: "scripted",
				generated_at: AT,
				bars: { ...DEFAULT_BARS, first_say_p50_ms: 800 },
				judge: { mid_stream_wait: true },
			},
		);
		expect(slow.verdict.pass).toBe(true);
		expect(check(slow, "first_say_p95_ms")).toEqual({
			name: "first_say_p95_ms",
			limit: 1500,
			limit_is: "under",
			observed: 9000,
			count: 3,
			result: "not_judged",
			not_judged_because: "scripted model",
		});
		for (const name of [
			"first_say_p50_ms",
			"barge_in_report_idle_p95_ms",
			"barge_in_mid_stream_wait_p95_ms",
		])
			expect(check(slow, name)).toMatchObject({
				result: "not_judged",
				not_judged_because: "scripted model",
			});
		const table = renderTable(slow);
		expect(table).toContain(
			"NOT_JUDGED first_say_p95_ms: observed 9000.0 over 3 sample(s) (fewer than the 20 required), limit under 1500 (not judged: scripted model)",
		);
		expect(table).toContain(
			"NOT_JUDGED barge_in_report_idle_p95_ms: observed nothing, limit under 500 (not judged: scripted model)",
		);
		expect(table).toMatch(
			/\nverdict: PASS \(scripted model; latency not judged: scripted model\)\n$/,
		);
	});

	test("a scripted run still fails on a count check: the verdict rests on those alone", () => {
		const r = samples({ turns: 30, idle: 30, mid: 30 });
		r.recordReadBack({ mismatches: 3, confirmed: false });
		const report = buildReport(r.snapshot(), {
			model_kind: "scripted",
			generated_at: AT,
		});
		expect(report.verdict.pass).toBe(false);
		expect(
			report.verdict.checks
				.filter((c) => c.result === "fail")
				.map((c) => c.name),
		).toEqual(["read_backs_unrecovered"]);
		expect(renderTable(report)).toMatch(
			/\nverdict: FAIL \(scripted model; latency not judged: scripted model\)\n$/,
		);
	});

	test("with a live model the first-sentence and idle bars are judged: over the limit fails, too few samples is no_data", () => {
		const over = buildReport(
			samples({ turns: 20, idle: 20, mid: 0 }, 2000).snapshot(),
			{ model_kind: "live", generated_at: AT },
		);
		expect(over.verdict.pass).toBe(false);
		expect(check(over, "first_say_p95_ms")).toMatchObject({ result: "fail" });
		expect(check(over, "barge_in_report_idle_p95_ms")).toEqual({
			name: "barge_in_report_idle_p95_ms",
			limit: 500,
			limit_is: "under",
			observed: 2000,
			count: 20,
			result: "fail",
		});
		const few = buildReport(
			samples({ turns: 20, idle: 19, mid: 0 }).snapshot(),
			{
				model_kind: "live",
				generated_at: AT,
			},
		);
		expect(check(few, "barge_in_report_idle_p95_ms")).toMatchObject({
			count: 19,
			result: "no_data",
		});
		expect(few.verdict.pass).toBe(false);
	});

	test("the mid-stream wait is reported and not judged by default, whatever it observed (it waits for the rest of the model's turn until BR-1 is fixed)", () => {
		const report = buildReport(
			samples({ turns: 20, idle: 20, mid: 20 }).snapshot(),
			{ model_kind: "live", generated_at: AT },
		);
		const slowMid = samples({ turns: 20, idle: 20, mid: 0 });
		for (let i = 0; i < 20; i++)
			slowMid.recordBargeIn({
				outcome: "accepted",
				report_ms: 7000,
				when: "mid_stream",
			});
		const slow = buildReport(slowMid.snapshot(), {
			model_kind: "live",
			generated_at: AT,
		});
		for (const r of [report, slow]) {
			expect(r.verdict.pass).toBe(true);
			expect(check(r, "barge_in_mid_stream_wait_p95_ms")).toMatchObject({
				count: 20,
				result: "not_judged",
				not_judged_because:
					"expected over its limit until the brain's interrupted-turn fix (BR-1); --judge-mid-stream-wait judges it",
			});
		}
		expect(check(slow, "barge_in_mid_stream_wait_p95_ms")).toMatchObject({
			observed: 7000,
			limit: 500,
		});
		expect(renderTable(slow)).toMatch(
			/\nverdict: PASS \(live model, as declared; not judged: barge_in_mid_stream_wait_p95_ms\)\n$/,
		);
		expect(slow.notices.join(" ")).toMatch(
			/barge_in_mid_stream_wait_ms .* expected to exceed its limit .*BR-1/,
		);
	});

	test("asked to judge the mid-stream wait, a live run judges it: over fails, under passes, too few is no_data", () => {
		const judged = (mid: number, ms: number) => {
			const r = samples({ turns: 20, idle: 20, mid: 0 });
			for (let i = 0; i < mid; i++)
				r.recordBargeIn({
					outcome: "accepted",
					report_ms: ms,
					when: "mid_stream",
				});
			return buildReport(r.snapshot(), {
				model_kind: "live",
				generated_at: AT,
				judge: { mid_stream_wait: true },
			});
		};
		expect(judged(20, 7000).verdict.pass).toBe(false);
		expect(
			check(judged(20, 7000), "barge_in_mid_stream_wait_p95_ms"),
		).toMatchObject({ result: "fail", observed: 7000, count: 20 });
		expect(judged(20, 499).verdict.pass).toBe(true);
		expect(
			check(judged(20, 499), "barge_in_mid_stream_wait_p95_ms"),
		).toMatchObject({ result: "pass" });
		expect(
			check(judged(19, 499), "barge_in_mid_stream_wait_p95_ms"),
		).toMatchObject({ result: "no_data" });
		expect(renderTable(judged(20, 499))).toMatch(
			/\nverdict: PASS \(live model, as declared\)\n$/,
		);
	});

	test("the idle bar can be declared not judged (reports carried inside the next input make no round trip): no samples is then not no_data", () => {
		const data = samples({ turns: 20, idle: 0, mid: 20 }).snapshot();
		const carried = buildReport(data, {
			model_kind: "live",
			generated_at: AT,
			judge: { idle_report: false, mid_stream_wait: true },
		});
		expect(check(carried, "barge_in_report_idle_p95_ms")).toEqual({
			name: "barge_in_report_idle_p95_ms",
			limit: 500,
			limit_is: "under",
			observed: null,
			count: 0,
			result: "not_judged",
			not_judged_because:
				"reports carried inside the next input have no round trip of their own (--report-via input)",
		});
		expect(carried.verdict.pass).toBe(true);
		// Judged, the same data is no_data and does not pass.
		const sent = buildReport(data, {
			model_kind: "live",
			generated_at: AT,
			judge: { mid_stream_wait: true },
		});
		expect(check(sent, "barge_in_report_idle_p95_ms")).toMatchObject({
			result: "no_data",
		});
		expect(sent.verdict.pass).toBe(false);
	});

	test("an undeclared model is judged as a live one would be, and still does not pass", () => {
		const report = buildReport(
			samples({ turns: 20, idle: 20, mid: 0 }, 2000).snapshot(),
			{ model_kind: "undeclared", generated_at: AT },
		);
		expect(check(report, "first_say_p95_ms")).toMatchObject({ result: "fail" });
	});
});

describe("a call the brain answered on its call-limit path (VLR-14)", () => {
	test("is counted on its own, fails its own check, and is not a failed call", () => {
		const r = samples({ turns: 20, idle: 20, mid: 0 });
		r.recordCall({ script: "b", completed: false, call_limited: true });
		r.recordCall({ script: "c", completed: false, call_limited: true });
		const report = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
		});
		expect(report.calls).toEqual({
			total: 3,
			completed: 1,
			failed: 0,
			call_limited: 2,
			cut_short: 0,
		});
		expect(check(report, "brain_call_limit_reached")).toEqual({
			name: "brain_call_limit_reached",
			limit: 0,
			limit_is: "at_most",
			observed: 2,
			result: "fail",
		});
		expect(check(report, "failed_calls")).toMatchObject({
			observed: 0,
			result: "pass",
		});
		expect(report.verdict.pass).toBe(false);
		const table = renderTable(report);
		expect(table).toContain(
			"calls 3 (completed 1, failed 0, not played: call limit reached 2)",
		);
		expect(table).toContain(
			"FAIL    brain_call_limit_reached: observed 2, limit at most 0",
		);
		expect(report.notices.join(" ")).toMatch(
			/brain_call_limit_reached: 2 call\(s\) were answered on the brain's call-limit path .*max_withheld_calls_per_day/,
		);
	});

	test("with none there is no notice and the check holds", () => {
		const report = buildReport(
			samples({ turns: 1, idle: 1, mid: 0 }).snapshot(),
			{
				model_kind: "live",
				generated_at: AT,
				min_samples: 1,
			},
		);
		expect(report.notices.join(" ")).not.toContain("brain_call_limit_reached");
		expect(check(report, "brain_call_limit_reached")).toMatchObject({
			observed: 0,
			result: "pass",
		});
	});
});
