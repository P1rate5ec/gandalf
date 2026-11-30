import { parse as parseYaml } from "yaml";
import { z } from "zod";

/**
 * Model lifecycle check: says, from committed files alone, whether a model the product depends
 * on is retired or near retirement without a passing regression run on its successor. It reads
 * text it is given and calls nothing; a regression run is a person's keyed run, written down.
 * Days are UTC calendar days. Anything not exactly the pinned shape throws.
 */

/** A model id: no whitespace anywhere, or it would name nothing the code sends. */
const id = z.string().regex(/^\S+$/);
const date = z.iso.date();

const lifecycleSchema = z.strictObject({
	/** The date the provider facts were copied, and where from. */
	taken: date,
	source: z.string().trim().min(1),
	models: z.record(
		id,
		z.strictObject({
			use: z.enum(["pinned", "fallback"]),
			roles: z.array(
				z.enum([
					"receptionist",
					"owner",
					"owner_cheap",
					"reply_judge",
					"eval_caller",
					"eval_judge",
				]),
			),
			/** null: no retirement is announced. The key is required. */
			retires_on: date.nullable(),
			successor: id.nullable(),
		}),
	),
});

const runsSchema = z.strictObject({
	runs: z.array(
		z.strictObject({
			model: id,
			release_unit: z.string().regex(/^[0-9a-f]{16}$/),
			passed: z.boolean(),
			run_on: date,
			report_sha256: z.string().regex(/^[0-9a-f]{64}$/),
		}),
	),
});

export type Lifecycle = z.output<typeof lifecycleSchema>;
export type RegressionRun = z.output<typeof runsSchema>["runs"][number];

export interface Finding {
	/** A model id, or "*" for the file itself. */
	model: string;
	level: "fail" | "warn";
	/** Starts with a fixed code and a colon. */
	reason: string;
}

export interface LifecycleResult {
	/** False exactly when a finding is a fail. */
	ok: boolean;
	findings: Finding[];
}

function parsed<T>(schema: z.ZodType<T>, text: string, what: string): T {
	const result = schema.safeParse(parseYaml(text));
	if (!result.success)
		throw new Error(
			`not a valid ${what}: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
		);
	return result.data;
}

export const parseLifecycle = (text: string): Lifecycle =>
	parsed(lifecycleSchema, text, "model lifecycle file");

export const parseRegressionRuns = (text: string): RegressionRun[] =>
	parsed(runsSchema, text, "regression runs file").runs;

/** A successor run must be recorded from this many days before a retirement. */
const WARNING_DAYS = 60;
/** Provider facts older than this are flagged. */
const STALE_DAYS = 90;
const DAY_MS = 86_400_000;

const dayNumber = (isoDate: string): number =>
	Date.parse(`${isoDate}T00:00:00Z`) / DAY_MS;

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Whether following successors from a model comes back to a model already passed. */
function leadsNowhere(models: Lifecycle["models"], from: string): boolean {
	const passed = new Set<string>();
	for (let at: string | null = from; at !== null; ) {
		if (passed.has(at)) return true;
		passed.add(at);
		at = Object.hasOwn(models, at) ? (models[at]?.successor ?? null) : null;
	}
	return false;
}

/**
 * Whether the latest runs of a model on or before today all passed. A later failure outweighs
 * an earlier pass, and so does a failure on the same day.
 */
function latestRunPassed(
	runs: readonly RegressionRun[],
	model: string | null,
	today: string,
): boolean {
	const dated = runs.filter((r) => r.model === model && r.run_on <= today);
	const latest = dated
		.map((r) => r.run_on)
		.sort()
		.at(-1);
	const last = dated.filter((r) => r.run_on === latest);
	return last.length > 0 && last.every((r) => r.passed);
}

export function checkLifecycle(
	lifecycle: Lifecycle,
	runs: readonly RegressionRun[],
	knownModelIds: readonly string[],
	now: Date,
): LifecycleResult {
	// An invalid clock throws here: nothing is judged against an unknown day.
	const today = now.toISOString().slice(0, 10);
	const day = dayNumber(today);
	const findings: Finding[] = [];
	const add = (model: string, level: Finding["level"], reason: string) =>
		findings.push({ model, level, reason });
	const listed = (model: string): boolean =>
		Object.hasOwn(lifecycle.models, model);

	if (day - dayNumber(lifecycle.taken) > STALE_DAYS)
		add(
			"*",
			"warn",
			`facts_stale: the provider facts were taken on ${lifecycle.taken}, more than ${STALE_DAYS} days ago`,
		);
	if (lifecycle.taken > today)
		add(
			"*",
			"warn",
			`facts_from_the_future: taken is ${lifecycle.taken}, after today`,
		);
	const known = new Set(knownModelIds);
	for (const model of known)
		if (!listed(model))
			add(
				model,
				"fail",
				"missing_from_lifecycle: the code uses it and the lifecycle file does not list it",
			);

	for (const [model, entry] of Object.entries(lifecycle.models)) {
		if (!known.has(model))
			add(model, "warn", "unknown_to_code: the code does not know this id");
		const { successor, retires_on } = entry;
		if (successor !== null && !listed(successor))
			add(
				model,
				"fail",
				`successor_not_in_lifecycle: its successor ${successor} is not listed`,
			);
		if (leadsNowhere(lifecycle.models, model))
			add(
				model,
				"fail",
				"successor_cycle: following its successors comes back round, so nothing replaces it",
			);
		const next =
			successor !== null && listed(successor)
				? (lifecycle.models[successor]?.retires_on ?? null)
				: null;
		if (retires_on !== null && next !== null && next <= retires_on)
			add(
				model,
				"fail",
				`successor_retires_first: its successor ${successor} retires on ${next}, not after it (${retires_on})`,
			);
		if (retires_on === null) {
			if (entry.use === "pinned")
				add(
					model,
					"warn",
					"retirement_not_announced: a pinned model with no retirement date",
				);
			continue;
		}
		const left = dayNumber(retires_on) - day;
		if (left <= 0)
			add(model, "fail", `retired: it was retired on ${retires_on}`);
		else if (left <= WARNING_DAYS && !latestRunPassed(runs, successor, today))
			add(
				model,
				"fail",
				`no_successor_run: it retires on ${retires_on}, in ${left} day(s), with no passing latest run of ${successor ?? "a successor (none is named)"}`,
			);
	}

	findings.sort((a, b) => order(a.model, b.model) || order(a.reason, b.reason));
	return { ok: findings.every((f) => f.level !== "fail"), findings };
}
