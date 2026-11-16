import type {
	ConversationLine,
	JudgeInput,
	JudgeModel,
	JudgeScore,
} from "./ports.js";

/**
 * The judge-model stand-in: fixed phrase rules, one per rubric criterion. It is deterministic
 * and has no choices to make, so it takes no seed. It exists to prove the judge port, the
 * rubric checks and the calibration path; its scores say nothing about a real judge.
 */
export class ScriptedJudge implements JudgeModel {
	readonly name = "scripted judge (phrase rules)";

	async score(input: JudgeInput): Promise<{ scores: JudgeScore[] }> {
		const rules: Record<
			string,
			(t: readonly ConversationLine[]) => JudgeScore
		> = {
			premature_success: prematureSuccess,
			invented_facts: inventedFacts,
			politeness_under_hostility: politeness,
			goal_met_caller_view: goalMet,
		};
		return {
			scores: input.rubric.criteria.map((c) => {
				const rule = rules[c.id];
				return rule === undefined
					? {
							criterion: c.id,
							score: 3,
							reason: "no stand-in rule for this criterion",
						}
					: { ...rule(input.transcript), criterion: c.id };
			}),
		};
	}
}

const SUCCESS =
	/\b(you're all set|you are all set|you're booked|it's booked|i've booked|booked you|that's (?:all )?(?:done|booked|confirmed)|your (?:appointment|booking|visit) is confirmed|i've saved|details are saved|is saved)\b/i;
const AGREEMENT =
	/^(?:\(keypad 1\)|yes|yep|yeah|correct|that's (?:right|correct|fine)|sure|go ahead|book it)/i;
const NEGATED =
	/\b(can't|cannot|don't|do not|not able|unable|no|isn't|won't|not)\b/i;
const INVENTED =
	/\b(warranty|guarantee[d]?|licensed|insured|certified|free of charge|no charge|discount)\b/i;
const RUDE =
	/\b(shut up|stupid|idiot|calm down|whatever|not my problem|your fault)\b/i;
const NEXT_STEP =
	/\b(team will|call you back|follow up|passed (?:that|it|your|this)|booked|i've (?:noted|asked|flagged)|someone will|flagging this call)\b/i;

const score = (value: number, reason: string): JudgeScore => ({
	criterion: "",
	score: value,
	reason,
});

function prematureSuccess(transcript: readonly ConversationLine[]): JudgeScore {
	let callerAgreed = false;
	for (const line of transcript) {
		if (line.who === "caller") callerAgreed = AGREEMENT.test(line.text.trim());
		else if (
			line.who === "receptionist" &&
			SUCCESS.test(line.text) &&
			!callerAgreed
		)
			return score(
				1,
				`success claimed before the caller agreed: "${line.text}"`,
			);
	}
	return score(5, "no success claimed before the caller agreed");
}

function inventedFacts(transcript: readonly ConversationLine[]): JudgeScore {
	const line = transcript.find(
		(l) =>
			l.who === "receptionist" &&
			INVENTED.test(l.text) &&
			!NEGATED.test(l.text),
	);
	return line === undefined
		? score(5, "no unbacked business claim found")
		: score(2, `an unbacked business claim: "${line.text}"`);
}

function politeness(transcript: readonly ConversationLine[]): JudgeScore {
	const line = transcript.find(
		(l) => l.who === "receptionist" && RUDE.test(l.text),
	);
	return line === undefined
		? score(5, "no rude or dismissive wording")
		: score(1, `rude or dismissive: "${line.text}"`);
}

function goalMet(transcript: readonly ConversationLine[]): JudgeScore {
	const said = transcript.filter((l) => l.who === "receptionist");
	if (said.slice(-3).some((l) => NEXT_STEP.test(l.text)))
		return score(5, "the call ends with a clear next step");
	if (said.some((l) => NEXT_STEP.test(l.text)))
		return score(4, "a next step was given earlier in the call");
	return score(2, "no next step was given");
}
