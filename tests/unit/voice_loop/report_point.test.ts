// The report's checks that every script reached its point (VLR-21): `scripts_cut_short`, and the
// totals a run must produce, computed from the plan (expectedTotals, beside the run plan) less
// what the capped calls would have played, compared with what was recorded. "0 of 0" is never a
// pass: a kind the plan holds no step of is not judged, and the verdict line says so.
import { describe, expect, test } from "vitest";
import { LatencyRecorder } from "../../../src/voice_loop/latency_recorder.js";
import {
	buildReport,
	REPORT_SCHEMA_VERSION,
	renderTable,
} from "../../../src/voice_loop/latency_report.js";
import { expectedTotals } from "../../../src/voice_loop/run_plan.js";
import type { CallerScript } from "../../../src/voice_loop/script.js";

const AT = new Date("2026-11-21T10:00:00.000Z");
const READ_BACK: CallerScript = {
	name: "dictate",
	description: "d",
	steps: [
		{ kind: "speech", text: "My number is 1." },
		{
			kind: "confirm_read_back",
			expect_digits: "1",
			yes: "y",
			correction: "n",
		},
	],
};
const HANG: CallerScript = {
	name: "hang",
	description: "h",
	steps: [
		{ kind: "speech", text: "Hi." },
		{ kind: "barge_in", heard_words: 1, text: "x" },
		{ kind: "hangup_mid_turn", text: "Bye.", after_says: 1 },
	],
};

/** One input turn of `script`, as the robot records it. */
const input = (r: LatencyRecorder, script: string) =>
	r.recordTurn({
		script,
		kind: "input",
		client_first_say_ms: 10,
		client_turn_ms: 20,
		brain: null,
	});

/** Everything a played `dictate` call records, then `hang` cut short after one step. */
function recorded(): LatencyRecorder {
	const r = new LatencyRecorder();
	input(r, "dictate");
	input(r, "dictate");
	r.recordReadBack({ mismatches: 0, confirmed: true });
	r.recordCall({ script: "dictate", completed: true });
	input(r, "hang");
	r.recordCall({ script: "hang", completed: false, cut_short: true });
	return r;
}

const report = (
	r: LatencyRecorder,
	plan = expectedTotals([READ_BACK, HANG], 1),
) =>
	buildReport(r.snapshot(), {
		model_kind: "scripted",
		generated_at: AT,
		min_samples: 1,
		plan,
	});
const check = (rep: ReturnType<typeof report>, name: string) =>
	rep.verdict.checks.find((c) => c.name === name);

describe("expectedTotals: what the plan asks for", () => {
	test("each script's point times the passes, and per script", () => {
		expect(expectedTotals([READ_BACK, HANG], 3)).toEqual({
			totals: {
				steps: 15,
				caller_turns: 15,
				read_backs: 3,
				barge_ins: 3,
				hangups: 3,
			},
			by_script: {
				dictate: {
					steps: 2,
					caller_turns: 2,
					read_backs: 1,
					barge_ins: 0,
					hangups: 0,
				},
				hang: {
					steps: 3,
					caller_turns: 3,
					read_backs: 0,
					barge_ins: 1,
					hangups: 1,
				},
			},
		});
	});
});

describe("scripts_cut_short", () => {
	test("a cut-short call fails it with its script named; it is counted apart from failed and completed calls", () => {
		const rep = report(recorded());
		expect(rep.schema_version).toBe(REPORT_SCHEMA_VERSION);
		expect(REPORT_SCHEMA_VERSION).toBe(4);
		expect(rep.calls).toEqual({
			total: 2,
			completed: 1,
			failed: 0,
			call_limited: 0,
			cut_short: 1,
		});
		expect(check(rep, "scripts_cut_short")).toEqual({
			name: "scripts_cut_short",
			limit: 0,
			limit_is: "at_most",
			observed: 1,
			result: "fail",
			scripts: { hang: 1 },
		});
		expect(check(rep, "failed_calls")?.result).toBe("pass");
		expect(rep.verdict.pass).toBe(false);
		const table = renderTable(rep);
		expect(table).toContain(
			"FAIL    scripts_cut_short: observed 1, limit at most 0 (hang 1)\n",
		);
		expect(table).toContain("calls 2 (completed 1, failed 0, cut short 1);");
	});

	test("none cut short: it passes, with no names", () => {
		const r = new LatencyRecorder();
		r.recordCall({ script: "dictate", completed: true });
		const rep = report(r, expectedTotals([], 1));
		expect(check(rep, "scripts_cut_short")).toEqual({
			name: "scripts_cut_short",
			limit: 0,
			limit_is: "at_most",
			observed: 0,
			result: "pass",
		});
	});
});

describe("the totals a run must produce", () => {
	test("each is at least what the plan asks for: short of it fails, and the table prints both", () => {
		const rep = report(recorded());
		expect(
			[
				"caller_turns_sent",
				"read_backs_checked",
				"barge_ins_made",
				"hangups_made",
			].map((name) => {
				const c = check(rep, name);
				return [name, c?.observed, c?.limit, c?.limit_is, c?.result];
			}),
		).toEqual([
			["caller_turns_sent", 3, 5, "at_least", "fail"],
			["read_backs_checked", 1, 1, "at_least", "pass"],
			["barge_ins_made", 0, 1, "at_least", "fail"],
			["hangups_made", 0, 1, "at_least", "fail"],
		]);
		expect(rep.expected).toEqual({
			planned: {
				steps: 5,
				caller_turns: 5,
				read_backs: 1,
				barge_ins: 1,
				hangups: 1,
			},
			not_played: {
				steps: 0,
				caller_turns: 0,
				read_backs: 0,
				barge_ins: 0,
				hangups: 0,
			},
			required: {
				steps: 5,
				caller_turns: 5,
				read_backs: 1,
				barge_ins: 1,
				hangups: 1,
			},
		});
		expect(renderTable(rep)).toContain(
			"FAIL    hangups_made: observed 0, limit at least 1\n",
		);
	});

	test("exactly the plan passes, and more than it too (a read-back corrected sends more caller turns)", () => {
		const r = new LatencyRecorder();
		for (let i = 0; i < 3; i++) input(r, "dictate");
		r.recordReadBack({ mismatches: 1, confirmed: true });
		r.recordCall({ script: "dictate", completed: true });
		const rep = report(r, expectedTotals([READ_BACK], 1));
		expect(check(rep, "caller_turns_sent")).toMatchObject({
			observed: 3,
			limit: 2,
			result: "pass",
		});
		expect(check(rep, "read_backs_checked")).toMatchObject({
			observed: 1,
			limit: 1,
			result: "pass",
		});
	});

	test("a kind the plan holds no step of is not judged ('0 of 0' is no pass), and the verdict line says it was not in the plan", () => {
		const r = new LatencyRecorder();
		input(r, "dictate");
		input(r, "dictate");
		r.recordReadBack({ mismatches: 0, confirmed: true });
		r.recordCall({ script: "dictate", completed: true });
		const rep = report(r, expectedTotals([READ_BACK], 1));
		expect(check(rep, "hangups_made")).toEqual({
			name: "hangups_made",
			limit: 0,
			limit_is: "at_least",
			observed: 0,
			result: "not_judged",
			not_judged_because: "the plan holds no step of this kind",
		});
		expect(rep.verdict.pass).toBe(true);
		expect(renderTable(rep)).toMatch(
			/\nverdict: PASS \(scripted model; latency not judged: scripted model; not in the plan: barge_ins_made, hangups_made\)\n$/,
		);
	});

	test("a capped call's steps are not asked for: call_limited keeps its own check and is not counted twice", () => {
		const r = new LatencyRecorder();
		input(r, "dictate");
		input(r, "dictate");
		r.recordReadBack({ mismatches: 0, confirmed: true });
		r.recordCall({ script: "dictate", completed: true });
		r.recordCall({ script: "dictate", completed: false, call_limited: true });
		const rep = report(r, expectedTotals([READ_BACK], 2));
		expect(rep.expected?.not_played).toEqual({
			steps: 2,
			caller_turns: 2,
			read_backs: 1,
			barge_ins: 0,
			hangups: 0,
		});
		expect(
			rep.verdict.checks.filter((c) => c.result === "fail").map((c) => c.name),
		).toEqual(["brain_call_limit_reached"]);
	});

	test("without a plan no total is judged and the report says so (expected null): pnpm voice:loop always gives one", () => {
		const rep = buildReport(recorded().snapshot(), {
			model_kind: "scripted",
			generated_at: AT,
		});
		expect(rep.expected).toBeNull();
		expect(rep.verdict.checks.map((c) => c.name)).not.toContain(
			"read_backs_checked",
		);
		// The cut-short call is caught all the same.
		expect(check(rep, "scripts_cut_short")?.result).toBe("fail");
	});
});
