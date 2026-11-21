import {
	type BrainLimits,
	CALLER_ID_POOL,
	callerIdOrdinal,
	callerIdsFor,
	expectedTotals,
	limitsExceeded,
	mostCallsPerNumber,
	type PlanTotals,
	planRun,
	type RunPlan,
} from "./run_plan.js";
import type { CallerScript } from "./script.js";

/**
 * The plan of a run, checked before anything is sent (run_plan.ts holds the arithmetic): the
 * caller id of every call, the brain's three daily limits, and what the scripts must reach.
 * A plan that must not start is a PlanRefused, whose message names options and counts and never
 * echoes the caller id base. `pnpm voice:loop` prints it as a usage error (exit 2).
 */
export class PlanRefused extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PlanRefused";
	}
}

export interface PlanOptions {
	readonly repeat: number;
	/** What the brain under test is said to allow: the command cannot read it. */
	readonly limits: BrainLimits;
	/** Start although the plan is over a limit (a NOTE is printed under the plan). */
	readonly allow_over_limit: boolean;
	/** One of the fictional ids; the calls with a number count up from it through the pool. */
	readonly caller_id_base?: string;
}

export interface CheckedPlan {
	readonly plan: RunPlan;
	/** In play order; null for a call that withholds its number. */
	readonly ids: (string | null)[];
	readonly totals: PlanTotals;
	/** The plan as printed before the first call, each line ending in a line feed. */
	readonly lines: string;
}

/** Each limit's option and the brain's name for it. */
const LIMIT_NAMES: Readonly<Record<keyof BrainLimits, [string, string]>> = {
	withheld: ["--withheld-limit", "max_withheld_calls_per_day"],
	calls_per_day: ["--calls-per-day-limit", "max_calls_per_day"],
	calls_per_number: [
		"--calls-per-number-limit",
		"max_calls_per_number_per_day",
	],
};

/** More calls with a number than distinct numbers, or a base outside the pool or too near its end. */
function idsOf(
	plan: RunPlan,
	scripts: readonly CallerScript[],
	options: PlanOptions,
): (string | null)[] {
	if (plan.numbered > CALLER_ID_POOL)
		throw new PlanRefused(
			`the plan makes ${plan.numbered} call(s) with a caller id; one run has ${CALLER_ID_POOL} distinct numbers`,
		);
	const base = options.caller_id_base;
	if (base !== undefined) {
		const start = callerIdOrdinal(base);
		if (start === undefined)
			throw new PlanRefused(
				"--caller-id-base must be one of the fictional caller ids (+1, one of the harness's area codes, 555, 0100 to 0199)",
			);
		if (start + plan.numbered > CALLER_ID_POOL)
			throw new PlanRefused(
				`the plan's ${plan.numbered} call(s) with a caller id, counting up from --caller-id-base, run past the end of the fictional pool (${CALLER_ID_POOL} numbers)`,
			);
	}
	return callerIdsFor(scripts, options.repeat, base);
}

export function checkPlan(
	scripts: readonly CallerScript[],
	options: PlanOptions,
): CheckedPlan {
	const plan = planRun(scripts, options.repeat);
	const ids = idsOf(plan, scripts, options);
	const totals = expectedTotals(scripts, options.repeat);
	const { limits } = options;
	const over = limitsExceeded(plan, ids, limits);
	const made: Readonly<Record<keyof BrainLimits, string>> = {
		withheld: `${plan.calls} call(s), ${plan.withheld} of them with no caller id`,
		calls_per_day: `${plan.numbered} call(s) with a caller id`,
		calls_per_number: `${mostCallsPerNumber(ids)} call(s) from one number`,
	};
	if (over.length > 0 && !options.allow_over_limit)
		throw new PlanRefused(
			over
				.map(
					(limit) =>
						`the plan makes ${made[limit]}: over ${LIMIT_NAMES[limit][0]} ${limits[limit]} (the brain's ${LIMIT_NAMES[limit][1]}). Nothing was run. Lower --repeat, or pass --allow-over-limit knowingly`,
				)
				.join("\nvoice:loop: "),
		);
	const numbers =
		options.caller_id_base === undefined
			? "a fictional caller id of its own"
			: "a caller id of its own counting up from --caller-id-base";
	const t = totals.totals;
	const lines = [
		`voice:loop: plan: ${plan.calls} call(s) in ${options.repeat} pass(es): ${plan.withheld} with no caller id, ${plan.numbered} each with ${numbers}; --withheld-limit ${limits.withheld}, --calls-per-day-limit ${limits.calls_per_day}, --calls-per-number-limit ${limits.calls_per_number} (each must match the brain's configuration)`,
		`voice:loop: plan: to reach their point the scripts must send at least ${t.caller_turns} caller turn(s), check ${t.read_backs} read-back(s), make ${t.barge_ins} barge-in(s) and ${t.hangups} mid-turn hang-up(s)`,
		...(over.length === 0
			? []
			: [
					`voice:loop: NOTE the plan is over ${over.map((limit) => LIMIT_NAMES[limit][0]).join(" and ")}: a call past the brain's limit is answered on its call-limit path, is not played, and is reported as brain_call_limit_reached`,
				]),
	];
	return { plan, ids, totals, lines: `${lines.join("\n")}\n` };
}
