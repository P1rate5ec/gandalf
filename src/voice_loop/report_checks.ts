import type { RecorderData } from "./latency_recorder.js";
import { addPoints, type PlanTotals } from "./run_plan.js";
import type { ScriptPoint } from "./script.js";

/**
 * The verdict's count checks that ask whether the scripts reached their point (review VLR-21),
 * for latency_report.ts. Two lines of defence: `scripts_cut_short`, a call ended before every
 * step of its script was played; and the totals a run must produce, computed from the plan
 * (run_plan.ts, expectedTotals) and compared with what was recorded, so that a PASS can never
 * stand on zero read-backs, barge-ins, hang-ups or caller turns the plan asked for.
 */

export interface Check {
	readonly name: string;
	readonly limit: number;
	/**
	 * `under`: observed < limit (latency bars). `at_most`: observed <= limit (counts).
	 * `at_least`: observed >= limit (the totals the plan asks for).
	 */
	readonly limit_is: "under" | "at_most" | "at_least";
	readonly observed: number | null;
	/** Latency bars only: how many samples the observed percentile stands on. */
	readonly count?: number;
	/**
	 * `no_data`: nothing was measured, or too little (fewer samples than the minimum; a
	 * distortion that could not be applied), so the check is not shown to hold. Never a pass.
	 * `not_judged`: reported with its numbers, counting neither for nor against the verdict
	 * (`not_judged_because` says why).
	 */
	readonly result: "pass" | "fail" | "no_data" | "not_judged";
	readonly not_judged_because?: string;
	/** `scripts_cut_short` only, when it fails: the calls cut short, by script name. */
	readonly scripts?: Readonly<Record<string, number>>;
}

/** Why a total was not judged: nothing to expect, which is no pass ("0 of 0"). */
export const NOT_EXPECTED = {
	not_in_plan: "the plan holds no step of this kind",
	all_capped:
		"every call that would make one was answered on the brain's call-limit path",
} as const;

export function tally(values: readonly string[]): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
	return counts;
}

/** A count that must not exceed its limit. */
export function atMost(name: string, limit: number, observed: number): Check {
	return {
		name,
		limit,
		limit_is: "at_most",
		observed,
		result: observed <= limit ? "pass" : "fail",
	};
}

/** Every call cut short fails the run, named by script. */
export function cutShortCheck(data: RecorderData): Check {
	const cut = data.calls.filter((call) => call.cut_short === true);
	const check = atMost("scripts_cut_short", 0, cut.length);
	return cut.length === 0
		? check
		: { ...check, scripts: tally(cut.map((call) => call.script)) };
}

/** What the plan asked for, what the capped calls were excused of, and what was required. */
export interface Expected {
	readonly planned: ScriptPoint;
	/** The points of the calls answered on the call-limit path: `brain_call_limit_reached` names them. */
	readonly not_played: ScriptPoint;
	readonly required: ScriptPoint;
}

export function expectedOf(data: RecorderData, plan: PlanTotals): Expected {
	const not_played = addPoints(
		data.calls.flatMap((call) => {
			const point = plan.by_script[call.script];
			return call.call_limited === true && point !== undefined ? [point] : [];
		}),
	);
	const less = (kind: keyof ScriptPoint): number =>
		Math.max(0, plan.totals[kind] - not_played[kind]);
	return {
		planned: plan.totals,
		not_played,
		required: {
			steps: less("steps"),
			caller_turns: less("caller_turns"),
			read_backs: less("read_backs"),
			barge_ins: less("barge_ins"),
			hangups: less("hangups"),
		},
	};
}

/** Each total is at least what was required; a total nothing was required of is not judged. */
export function totalsChecks(data: RecorderData, expected: Expected): Check[] {
	const atLeast = (
		name: string,
		kind: keyof ScriptPoint,
		observed: number,
	): Check => {
		const limit = expected.required[kind];
		const head = { name, limit, limit_is: "at_least" as const, observed };
		if (limit > 0)
			return { ...head, result: observed >= limit ? "pass" : "fail" };
		return {
			...head,
			result: "not_judged",
			not_judged_because:
				expected.planned[kind] === 0
					? NOT_EXPECTED.not_in_plan
					: NOT_EXPECTED.all_capped,
		};
	};
	return [
		atLeast(
			"caller_turns_sent",
			"caller_turns",
			data.turns.filter((turn) => turn.kind === "input").length,
		),
		atLeast("read_backs_checked", "read_backs", data.read_backs.length),
		atLeast("barge_ins_made", "barge_ins", data.barge_ins.length),
		atLeast("hangups_made", "hangups", data.hangups.length),
	];
}
