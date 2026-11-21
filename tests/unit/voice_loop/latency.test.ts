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
	r.recordBargeIn({ outcome: "accepted", report_ms: 12 });
	r.recordBargeIn({ outcome: "accepted", report_ms: 30 });
	r.recordBargeIn({ outcome: "spoken_not_a_prefix", report_ms: 8 });
	return r;
}

describe("the report", () => {
	test("per-metric p50, p95 and max over caller-input turns, with the brain's own figures beside the client's", () => {
		const report = buildReport(recorded().snapshot(), {
			model_kind: "scripted",
			generated_at: AT,
		});
		expect(report.schema_version).toBe(REPORT_SCHEMA_VERSION);
		expect(report.generated_at).toBe("2026-11-21T10:00:00.000Z");
		expect(report.calls).toEqual({ total: 1, completed: 1, failed: 0 });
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
		expect(report.metrics.barge_in_report_ms).toEqual({
			count: 3,
			p50: 12,
			p95: 30,
			max: 30,
		});
		expect(report.barge_ins).toEqual({
			total: 3,
			outcomes: { accepted: 2, spoken_not_a_prefix: 1 },
		});
	});

	test("the default bars are the staging runbook's: p95 1.5 s to the first sentence, 0.5 s for a barge-in", () => {
		expect(DEFAULT_BARS).toEqual({
			first_say_p95_ms: 1500,
			barge_in_p95_ms: 500,
		});
	});

	test("passes when every bar holds, no contract error and no failed call", () => {
		const r = new LatencyRecorder();
		r.recordCall({ script: "a", completed: true });
		r.recordTurn({
			script: "a",
			kind: "input",
			client_first_say_ms: 100,
			client_turn_ms: 150,
			brain: brain(80),
		});
		r.recordBargeIn({ outcome: "accepted", report_ms: 12 });
		const report = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
		});
		expect(report.verdict.pass).toBe(true);
		expect(report.verdict.checks.map((c) => [c.name, c.result])).toEqual([
			["first_say_p95_ms", "pass"],
			["barge_in_p95_ms", "pass"],
			["contract_errors", "pass"],
			["failed_calls", "pass"],
		]);
	});

	test("a bar is a limit the observed value may equal but not pass", () => {
		const at = (ms: number) => {
			const r = new LatencyRecorder();
			r.recordTurn({
				script: "a",
				kind: "input",
				client_first_say_ms: ms,
				client_turn_ms: ms,
				brain: null,
			});
			r.recordBargeIn({ outcome: "accepted", report_ms: 1 });
			return buildReport(r.snapshot(), {
				model_kind: "live",
				generated_at: AT,
				bars: { first_say_p95_ms: 250, barge_in_p95_ms: 500 },
			}).verdict;
		};
		expect(at(250).pass).toBe(true);
		expect(at(250.5).pass).toBe(false);
		expect(at(250.5).checks[0]).toEqual({
			name: "first_say_p95_ms",
			limit: 250,
			observed: 250.5,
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
		});
		expect(report.verdict.checks[1]).toEqual({
			name: "barge_in_p95_ms",
			limit: 500,
			observed: null,
			result: "no_data",
		});
		expect(report.verdict.pass).toBe(false);
	});

	test("the optional median bar is checked only when given", () => {
		const report = buildReport(recorded().snapshot(), {
			model_kind: "live",
			generated_at: AT,
			bars: { ...DEFAULT_BARS, first_say_p50_ms: 150 },
		});
		expect(
			report.verdict.checks.find((c) => c.name === "first_say_p50_ms"),
		).toEqual({
			name: "first_say_p50_ms",
			limit: 150,
			observed: 200,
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
		});
		expect(report.contract_errors).toEqual({
			total: 3,
			by_reason: { unknown_event: 2, unexpected_status: 1 },
		});
		expect(report.calls).toEqual({ total: 2, completed: 1, failed: 1 });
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
		});
		expect(report.false_interruptions).toBe(1);
		expect(report.distortions).toEqual({
			total: 3,
			by_kind: { teen_ty: 2, drop_digit: 1 },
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
		});
		expect(live.notices).not.toContain(SCRIPTED_NOTICE);
	});

	test("an undeclared model is said to be undeclared; every report names the layer it observed", () => {
		const report = buildReport(recorded().snapshot(), {
			model_kind: "undeclared",
			generated_at: AT,
		});
		expect(report.notices.join(" ")).toMatch(/model was not declared/);
		expect(report.notices.join(" ")).toMatch(/text over HTTP.*no audio/);
	});

	test("the table lists every metric and the verdict", () => {
		const table = renderTable(
			buildReport(recorded().snapshot(), {
				model_kind: "scripted",
				generated_at: AT,
			}),
		);
		for (const word of [
			"client_first_say_ms",
			"brain_first_sentence_ms",
			"barge_in_report_ms",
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
		});
		expect(JSON.parse(JSON.stringify(report))).toEqual(report);
	});
});
