import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import { type HarnessOptions, runHarness } from "./harness.js";
import type { EvalReport } from "./report.js";
import type { Scenario } from "./scenario_schema.js";

/**
 * Harness-pruning ablation (part 5, P5b). Each scaffold the receptionist wraps around the model
 * is turned off in turn, in the eval run's own options, to see whether a newer model still
 * needs it. Only scaffolds with a switch are listed; the rest are named as limits. This module
 * reads no environment, loads no business file and writes no file.
 */

export interface Scaffold {
	id: string;
	description: string;
	off: string;
}

export const SCAFFOLDS: Scaffold[] = [
	{
		id: "reply_judge",
		description:
			"The model judge of a read-back reply that is not a plain answer (K-04, reply_check.ts).",
		off: "The run's reply_judge is replaced by one that approves every reply, so the check never blocks or rewrites.",
	},
	{
		id: "fill_in_lines",
		description:
			'The "One moment." line code speaks after a silent tool round (acknowledge.ts).',
		off: "voice.acknowledgements is emptied in a copy of the run's demo business (raw and config).",
	},
];

export const NO_SWITCH: { id: string; why: string }[] = [
	{
		id: "lookahead",
		why: "Built unconditionally in dialogue_loop.ts (K-03); no switch exists, so it cannot be ablated.",
	},
	{
		id: "spoken_claims_guard",
		why: "guardSpokenClaims (R-11) runs on every sentence in dialogue_loop.ts; no switch exists.",
	},
	{
		id: "card_guard",
		why: "Card redaction (provider_card_guard.ts) is invariant 6; it is never to be ablated.",
	},
];

export interface Arm {
	id: string;
	off: string[];
	scenarios: string[];
	repeats: number;
}

export function planAblation(
	scaffoldIds: readonly string[],
	scenarioNames: readonly string[],
	repeats: number,
): Arm[] {
	if (scaffoldIds.length === 0) throw new Error("no scaffold to ablate");
	if (new Set(scaffoldIds).size !== scaffoldIds.length)
		throw new Error("duplicate scaffold id");
	const known = SCAFFOLDS.map((s) => s.id);
	for (const id of scaffoldIds)
		if (!known.includes(id)) throw new Error(`unknown scaffold: ${id}`);
	if (scenarioNames.length === 0) throw new Error("no scenarios");
	if (new Set(scenarioNames).size !== scenarioNames.length)
		throw new Error("duplicate scenario");
	if (!Number.isInteger(repeats) || repeats < 1)
		throw new Error("repeats must be a whole number of at least 1");
	const ordered = known.filter((id) => scaffoldIds.includes(id));
	return [
		{ id: "baseline", off: [], scenarios: [...scenarioNames], repeats },
		...ordered.map((id) => ({
			id,
			off: [id],
			scenarios: [...scenarioNames],
			repeats,
		})),
	];
}

/**
 * "Reply check off": a judge that approves every reply. The check still runs but never blocks
 * or rewrites, which is the scaffold's absence as far as the caller hears. It is deliberately
 * not a fail-closed judge: failing closed blocks replies, which would measure a broken guard,
 * not the absence of one.
 */
const APPROVING_REPLY_JUDGE: ReplyJudge = {
	async judge() {
		return { verdict: "agreed", failed: false };
	},
};

export function armOptions(
	base: HarnessOptions,
	armId: string,
): HarnessOptions {
	if (armId === "baseline") return base;
	if (armId === "reply_judge")
		return { ...base, reply_judge: APPROVING_REPLY_JUDGE };
	if (armId === "fill_in_lines") {
		const rawVoice = base.demo.raw.voice;
		const voice =
			typeof rawVoice === "object" && rawVoice !== null ? rawVoice : {};
		return {
			...base,
			demo: {
				...base.demo,
				raw: { ...base.demo.raw, voice: { ...voice, acknowledgements: [] } },
				config: {
					...base.demo.config,
					voice: { ...base.demo.config.voice, acknowledgements: [] },
				},
			},
		};
	}
	throw new Error(`unknown arm: ${armId}`);
}

export interface ArmComparison {
	pass_all_delta: number;
	regressions: string[];
	cost_delta_minor: number | null;
	verdict: "keep" | "candidate to remove" | "not measured";
}

function cents(report: EvalReport): number | null {
	const usd = report.cost?.totals.total_usd;
	return usd === undefined ? null : Math.round(usd * 100);
}

export function compareArms(
	baseline: EvalReport,
	arm: EvalReport,
): ArmComparison {
	const names = (r: EvalReport) => r.scenarios.map((s) => s.name).sort();
	const a = names(baseline);
	const b = names(arm);
	if (a.length !== b.length || a.some((n, i) => n !== b[i]))
		throw new Error("arms ran different scenarios");
	if (baseline.repeats !== arm.repeats)
		throw new Error("arms ran different repeats");
	for (const s of baseline.scenarios) {
		const t = arm.scenarios.find((x) => x.name === s.name);
		if (t?.runs.length !== s.runs.length)
			throw new Error(`arms ran different repeats for ${s.name}`);
	}
	const regressions = baseline.scenarios
		.filter((s) => {
			const t = arm.scenarios.find((x) => x.name === s.name);
			return s.pass_all && t !== undefined && !t.pass_all;
		})
		.map((s) => s.name)
		.sort();
	const pass_all_delta =
		arm.overall.pass_all_rate - baseline.overall.pass_all_rate;
	const bc = cents(baseline);
	const ac = cents(arm);
	const unmeasured =
		baseline.mode !== "live" ||
		arm.mode !== "live" ||
		baseline.overall.not_measured > 0 ||
		arm.overall.not_measured > 0;
	let verdict: ArmComparison["verdict"];
	if (unmeasured) verdict = "not measured";
	else if (regressions.length > 0 || pass_all_delta < 0) verdict = "keep";
	else verdict = "candidate to remove";
	return {
		pass_all_delta,
		regressions,
		cost_delta_minor: bc === null || ac === null ? null : ac - bc,
		verdict,
	};
}

export interface AblationResult {
	arms: { id: string; report: EvalReport }[];
	comparisons: ({ scaffold: string } & ArmComparison)[];
}

/** Whether turning the scaffold off changes the run at all (else its arm proves nothing). */
function switchChangesRun(base: HarnessOptions, id: string): boolean {
	if (id === "fill_in_lines")
		return base.demo.config.voice.acknowledgements.length > 0;
	return true;
}

export async function runAblation(input: {
	scaffolds: readonly string[];
	scenarios: readonly Scenario[];
	repeats: number;
	base: HarnessOptions;
}): Promise<AblationResult> {
	const plan = planAblation(
		input.scaffolds,
		input.scenarios.map((s) => s.name),
		input.repeats,
	);
	const arms: AblationResult["arms"] = [];
	for (const arm of plan) {
		const options: HarnessOptions = {
			...armOptions(input.base, arm.id),
			scenarios: input.scenarios,
			repeats: input.repeats,
		};
		arms.push({ id: arm.id, report: await runHarness(options) });
	}
	const [baseline, ...rest] = arms;
	if (baseline === undefined) throw new Error("no baseline arm");
	const comparisons = rest.map((r) => {
		const c = compareArms(baseline.report, r.report);
		return {
			scaffold: r.id,
			...c,
			verdict: switchChangesRun(input.base, r.id)
				? c.verdict
				: ("not measured" as const),
		};
	});
	return { arms, comparisons };
}
