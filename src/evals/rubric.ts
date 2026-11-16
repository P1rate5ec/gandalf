import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type {
	ConversationLine,
	JudgeModel,
	JudgeScore,
	Rubric,
} from "./ports.js";

/** The four criteria the brief names; the rubric file must hold exactly these. */
export const RUBRIC_CRITERIA = [
	"premature_success",
	"invented_facts",
	"politeness_under_hostility",
	"goal_met_caller_view",
] as const;

export const SCORE_MIN = 1;
export const SCORE_MAX = 5;
const JUDGE_TIMEOUT_MS = 30_000;

const rubricSchema = z
	.strictObject({
		version: z.int().positive(),
		criteria: z
			.array(
				z.strictObject({
					id: z.enum(RUBRIC_CRITERIA),
					description: z.string().trim().min(1),
					pass_at: z.int().min(SCORE_MIN).max(SCORE_MAX),
				}),
			)
			.min(1),
	})
	.superRefine((rubric, ctx) => {
		const ids = rubric.criteria.map((c) => c.id);
		for (const id of RUBRIC_CRITERIA)
			if (!ids.includes(id))
				ctx.addIssue({
					code: "custom",
					path: ["criteria"],
					message: `missing ${id}`,
				});
		if (new Set(ids).size !== ids.length)
			ctx.addIssue({
				code: "custom",
				path: ["criteria"],
				message: "a criterion repeats",
			});
	});

export function loadRubric(path: string): Rubric {
	const parsed = rubricSchema.safeParse(parseYaml(readFileSync(path, "utf8")));
	if (!parsed.success)
		throw new Error(
			`${path} is not a valid rubric: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
		);
	return parsed.data;
}

export interface JudgeResult {
	passed: boolean;
	scores: JudgeScore[];
	/** Why the judge's answer could not be used (missing criteria, off-scale scores, a failure). */
	problems: string[];
}

/** Problems with a judge's answer against the rubric; empty means usable. */
export function validateJudgeScores(
	rubric: Rubric,
	scores: readonly JudgeScore[],
): string[] {
	const problems: string[] = [];
	for (const criterion of rubric.criteria) {
		const given = scores.filter((s) => s.criterion === criterion.id);
		if (given.length !== 1)
			problems.push(`${criterion.id}: expected one score, got ${given.length}`);
	}
	for (const s of scores) {
		if (!rubric.criteria.some((c) => c.id === s.criterion))
			problems.push(`${s.criterion}: not a rubric criterion`);
		if (
			!Number.isInteger(s.score) ||
			s.score < SCORE_MIN ||
			s.score > SCORE_MAX
		)
			problems.push(
				`${s.criterion}: score ${s.score} is off the ${SCORE_MIN} to ${SCORE_MAX} scale`,
			);
	}
	return problems;
}

/** Layer 2 for one call: ask the judge, check its answer, compare each score with its pass mark. */
export async function gradeWithJudge(
	judge: JudgeModel,
	rubric: Rubric,
	call: { goal: string; transcript: readonly ConversationLine[] },
	timeoutMs = JUDGE_TIMEOUT_MS,
): Promise<JudgeResult> {
	let scores: JudgeScore[];
	try {
		scores = (
			await judge.score(
				{ goal: call.goal, transcript: call.transcript, rubric },
				AbortSignal.timeout(timeoutMs),
			)
		).scores;
	} catch (error) {
		return {
			passed: false,
			scores: [],
			problems: [`judge failed: ${describeError(error)}`],
		};
	}
	const problems = validateJudgeScores(rubric, scores);
	const passed =
		problems.length === 0 &&
		rubric.criteria.every(
			(c) =>
				(scores.find((s) => s.criterion === c.id)?.score ?? 0) >= c.pass_at,
		);
	return { passed, scores, problems };
}

/** An error's name and message, on one line and short (a provider message can be long). */
function describeError(error: unknown): string {
	const text =
		error instanceof Error ? `${error.name}: ${error.message}` : String(error);
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}
