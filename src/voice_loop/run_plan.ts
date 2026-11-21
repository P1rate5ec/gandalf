import type { CallerScript } from "./script.js";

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

/** E.164 in form: "+", no leading zero, 8 to 15 digits. */
const E164_FORM = /^\+[1-9]\d{7,14}$/;

/** The id `ordinal` places after `base`, with the same number of digits. */
function countedFrom(base: string, ordinal: number): string {
	const digits = base.slice(1);
	const next = (BigInt(digits) + BigInt(ordinal)).toString();
	if (next.length !== digits.length)
		throw new RangeError("the caller ids would run past the base's digits");
	return `+${next}`;
}

/**
 * The caller id of every call of a run, in play order (pass by pass, script by script): null
 * for a script that withholds its number, otherwise the next id of the pool, or of the numbers
 * counting up from `base` when one is given. No id is given twice in a run. A RangeError when
 * the run needs more ids than the pool holds, or the base is not E.164 in form.
 */
export function callerIdsFor(
	scripts: readonly Planned[],
	repeat: number,
	base?: string,
): (string | null)[] {
	const plan = planRun(scripts, repeat);
	if (plan.numbered > CALLER_ID_POOL)
		throw new RangeError(
			`a run may make at most ${CALLER_ID_POOL} calls with a caller id`,
		);
	if (base !== undefined && !E164_FORM.test(base))
		throw new RangeError("the caller id base is not E.164 in form");
	const ids: (string | null)[] = [];
	let ordinal = 0;
	for (let round = 0; round < repeat; round++)
		for (const script of scripts) {
			if (script.caller_id === "withheld") ids.push(null);
			else {
				ids.push(
					base === undefined
						? fictionalCallerId(ordinal)
						: countedFrom(base, ordinal),
				);
				ordinal += 1;
			}
		}
	return ids;
}
