import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { JudgeModel, Rubric } from "./ports.js";
import { RUBRIC_CRITERIA, SCORE_MAX, SCORE_MIN } from "./rubric.js";

/**
 * Judge calibration: labelled transcripts with the scores a careful human would give, and the
 * judge's agreement with them. With the scripted judge this proves only the plumbing; with a
 * model judge it is the number that says whether layer 2 can be trusted.
 */

const score = z.int().min(SCORE_MIN).max(SCORE_MAX);

const calibrationSchema = z.strictObject({
	version: z.int().positive(),
	/** A judge score within this distance of the label agrees. */
	tolerance: z.int().min(0).max(4).default(1),
	/** Who wrote the labels and what that means for the agreement figure (printed beside it). */
	caveat: z.string().trim().min(1),
	items: z
		.array(
			z.strictObject({
				id: z.string().regex(/^[a-z][a-z0-9_]*$/),
				goal: z.string().min(1),
				transcript: z
					.array(
						z.strictObject({
							who: z.enum(["caller", "receptionist", "event"]),
							text: z.string(),
						}),
					)
					.min(1),
				labels: z.strictObject(
					Object.fromEntries(
						RUBRIC_CRITERIA.map((id) => [id, score]),
					) as Record<(typeof RUBRIC_CRITERIA)[number], typeof score>,
				),
			}),
		)
		.min(1),
});

export type Calibration = z.output<typeof calibrationSchema>;

export function loadCalibration(path: string): Calibration {
	const parsed = calibrationSchema.safeParse(
		parseYaml(readFileSync(path, "utf8")),
	);
	if (!parsed.success)
		throw new Error(
			`${path} is not a valid calibration file: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
		);
	return parsed.data;
}

export interface CalibrationReport {
	/** Who judged (the judge's own name, or "unnamed judge"). */
	judge: string;
	/** The calibration file's caveat about who wrote the labels. */
	caveat: string;
	items: number;
	tolerance: number;
	per_criterion: Record<
		string,
		{ agreed: number; total: number; rate: number }
	>;
	overall_rate: number;
	disagreements: {
		item: string;
		criterion: string;
		label: number;
		got: number | null;
	}[];
	/** Labelled calls the judge gave no usable answer for (failed, timed out, or never asked). */
	unjudged: string[];
	/** Every labelled call was judged. An incomplete calibration is never a pass. */
	complete: boolean;
}

export interface MeasureOptions {
	/** The deadline of one judgement (default 30 s); a live run passes its judge's own deadline. */
	timeout_ms?: number;
	/** Checked before each judgement; once true, no further judgement is asked (a budget stop). */
	stopped?: () => boolean;
}

export const DEFAULT_JUDGEMENT_TIMEOUT_MS = 30_000;

export async function measureAgreement(
	judge: JudgeModel,
	rubric: Rubric,
	calibration: Calibration,
	options: MeasureOptions = {},
): Promise<CalibrationReport> {
	const timeoutMs = options.timeout_ms ?? DEFAULT_JUDGEMENT_TIMEOUT_MS;
	const per: CalibrationReport["per_criterion"] = {};
	const disagreements: CalibrationReport["disagreements"] = [];
	const unjudged: string[] = [];
	for (const c of rubric.criteria) per[c.id] = { agreed: 0, total: 0, rate: 0 };
	for (const item of calibration.items) {
		let scores: { criterion: string; score: number }[] = [];
		if (options.stopped?.() === true) scores = [];
		else
			try {
				scores = (
					await judge.score(
						{ goal: item.goal, transcript: item.transcript, rubric },
						AbortSignal.timeout(timeoutMs),
					)
				).scores;
			} catch {
				scores = [];
			}
		if (scores.length === 0) unjudged.push(item.id);
		for (const c of rubric.criteria) {
			const label = item.labels[c.id as (typeof RUBRIC_CRITERIA)[number]];
			const got = scores.find((s) => s.criterion === c.id)?.score ?? null;
			const entry = per[c.id] as {
				agreed: number;
				total: number;
				rate: number;
			};
			entry.total += 1;
			if (got !== null && Math.abs(got - label) <= calibration.tolerance)
				entry.agreed += 1;
			else disagreements.push({ item: item.id, criterion: c.id, label, got });
		}
	}
	let agreed = 0;
	let total = 0;
	for (const entry of Object.values(per)) {
		entry.rate = entry.total === 0 ? 0 : entry.agreed / entry.total;
		agreed += entry.agreed;
		total += entry.total;
	}
	return {
		judge: judge.name ?? "unnamed judge",
		caveat: calibration.caveat,
		items: calibration.items.length,
		tolerance: calibration.tolerance,
		per_criterion: per,
		overall_rate: total === 0 ? 0 : agreed / total,
		disagreements,
		unjudged,
		complete: unjudged.length === 0,
	};
}
