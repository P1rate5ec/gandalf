import { type CallerScript, pointOf, type ScriptPoint } from "./script.js";

/**
 * The plan of a run: how many calls it makes, which withhold their number, and the caller id
 * each of the others carries (`from_e164` on `POST /v1/calls`).
 *
 * Why every call but one per pass carries a number: the brain counts calls over a rolling 24
 * hours in two buckets (src/config/business.ts, `limits`). A call with no usable caller id
 * counts against `max_withheld_calls_per_day` (default 50), the bucket real callers who
 * withhold their number share. A call with a number counts against `max_calls_per_day`
 * (default 500) and, for that one number, `max_calls_per_number_per_day` (default 20). A
 * distinct number per call keeps a run out of the small bucket and uses each number once.
 *
 * The numbers are fiction: +1, an area code, 555 and 0100 to 0199, the block the North American
 * plan sets aside for it. The brain keeps a caller id only when it is a valid number in form, and
 * these are (tests/unit/voice_loop/run_plan.test.ts runs every one through the brain's own
 * normalisation). Area code 416 is left out: the scripts dictate numbers in it.
 */
export const CALLER_ID_AREA_CODES: readonly string[] = [
	"201",
	"202",
	"203",
	"205",
	"206",
	"207",
	"208",
	"209",
	"210",
	"212",
	"213",
	"214",
	"215",
	"216",
	"217",
	"218",
	"219",
	"224",
	"225",
	"228",
];
const PER_AREA_CODE = 100;
/** The most calls with a number one run may make: every id in the pool once. */
export const CALLER_ID_POOL = CALLER_ID_AREA_CODES.length * PER_AREA_CODE;

/** The id at `ordinal` (from 0) in the pool. A RangeError outside it. */
export function fictionalCallerId(ordinal: number): string {
	if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal >= CALLER_ID_POOL)
		throw new RangeError("a caller id ordinal is within the fictional pool");
	const area = CALLER_ID_AREA_CODES[Math.floor(ordinal / PER_AREA_CODE)];
	return `+1${area}55501${String(ordinal % PER_AREA_CODE).padStart(2, "0")}`;
}

export interface RunPlan {
	readonly calls: number;
	/** Calls that send no caller id: they count in the brain's withheld bucket. */
	readonly withheld: number;
	/** Calls that carry a caller id, each a different one. */
	readonly numbered: number;
}

type Planned = Pick<CallerScript, "caller_id">;

export function planRun(scripts: readonly Planned[], repeat: number): RunPlan {
	if (!Number.isInteger(repeat) || repeat < 1)
		throw new RangeError("repeat is a whole number, one or more");
	const withheld =
		scripts.filter((script) => script.caller_id === "withheld").length * repeat;
	const calls = scripts.length * repeat;
	return { calls, withheld, numbered: calls - withheld };
}

/** The place of `id` in the fictional pool, or undefined when it is not one of its ids. */
export function callerIdOrdinal(id: string): number | undefined {
	const match = /^\+1(\d{3})55501(\d{2})$/.exec(id);
	if (match === null) return undefined;
	const area = CALLER_ID_AREA_CODES.indexOf(match[1] as string);
	return area < 0 ? undefined : area * PER_AREA_CODE + Number(match[2]);
}

/**
 * The caller id of every call of a run, in play order (pass by pass, script by script): null
 * for a script that withholds its number, otherwise the next id of the fictional pool, from its
 * start or from `base`, which must be one of its ids. Counting past 0199 goes on at 0100 of the
 * next area code of the pool, so no id ever leaves the block reserved for fiction. No id is given
 * twice in a run. A RangeError when the base is not in the pool, or the run needs more ids than
 * the pool holds from where it starts.
 */
export function callerIdsFor(
	scripts: readonly Planned[],
	repeat: number,
	base?: string,
): (string | null)[] {
	const plan = planRun(scripts, repeat);
	const start = base === undefined ? 0 : callerIdOrdinal(base);
	if (start === undefined)
		throw new RangeError("the caller id base is not one of the fictional ids");
	if (start + plan.numbered > CALLER_ID_POOL)
		throw new RangeError(
			`a run may make at most ${CALLER_ID_POOL - start} calls with a caller id from this base`,
		);
	const ids: (string | null)[] = [];
	let ordinal = start;
	for (let round = 0; round < repeat; round++)
		for (const script of scripts) {
			if (script.caller_id === "withheld") ids.push(null);
			else {
				ids.push(fictionalCallerId(ordinal));
				ordinal += 1;
			}
		}
	return ids;
}

/**
 * The brain's daily call limits a plan is checked against (src/config/business.ts `limits`):
 * `max_withheld_calls_per_day`, `max_calls_per_day` and `max_calls_per_number_per_day`, as the
 * person who starts the run says the brain under test has them. The command cannot read them.
 */
export interface BrainLimits {
	readonly withheld: number;
	readonly calls_per_day: number;
	readonly calls_per_number: number;
}

/**
 * The limits this plan alone is over, in that order: the brain caps a call when as many calls are
 * already counted as its limit, so a plan exactly at a limit is within it. `ids` are the caller
 * ids of the plan (callerIdsFor). Calls made earlier the same day are not seen.
 */
export function limitsExceeded(
	plan: RunPlan,
	ids: readonly (string | null)[],
	limits: BrainLimits,
): (keyof BrainLimits)[] {
	const most = mostCallsPerNumber(ids);
	return [
		...(plan.withheld > limits.withheld ? (["withheld"] as const) : []),
		...(plan.numbered > limits.calls_per_day
			? (["calls_per_day"] as const)
			: []),
		...(most > limits.calls_per_number ? (["calls_per_number"] as const) : []),
	];
}

/** The calls of one plan on one number, at most (callerIdsFor gives each id once). */
export function mostCallsPerNumber(ids: readonly (string | null)[]): number {
	const counts = new Map<string, number>();
	for (const id of ids)
		if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
	return Math.max(0, ...counts.values());
}

const NONE: ScriptPoint = {
	steps: 0,
	caller_turns: 0,
	read_backs: 0,
	barge_ins: 0,
	hangups: 0,
};

/** The sum of points, kind by kind. */
export function addPoints(points: readonly ScriptPoint[]): ScriptPoint {
	return points.reduce(
		(sum, p) => ({
			steps: sum.steps + p.steps,
			caller_turns: sum.caller_turns + p.caller_turns,
			read_backs: sum.read_backs + p.read_backs,
			barge_ins: sum.barge_ins + p.barge_ins,
			hangups: sum.hangups + p.hangups,
		}),
		NONE,
	);
}

/** What a plan asks for, in total and per script: the second line of defence of the verdict. */
export interface PlanTotals {
	readonly totals: ScriptPoint;
	readonly by_script: Readonly<Record<string, ScriptPoint>>;
}

/**
 * The totals a run of `scripts`, `repeat` times, must produce when every script reaches its
 * point (script.ts, pointOf): caller turns sent (at least), read-backs checked, barge-ins made
 * and mid-turn hang-ups made. A pure function of the plan, not of what happened.
 */
export function expectedTotals(
	scripts: readonly Pick<CallerScript, "name" | "steps">[],
	repeat: number,
): PlanTotals {
	const by_script: Record<string, ScriptPoint> = {};
	for (const script of scripts) by_script[script.name] = pointOf(script);
	const once = addPoints(scripts.map(pointOf));
	return {
		totals: {
			steps: once.steps * repeat,
			caller_turns: once.caller_turns * repeat,
			read_backs: once.read_backs * repeat,
			barge_ins: once.barge_ins * repeat,
			hangups: once.hangups * repeat,
		},
		by_script,
	};
}
