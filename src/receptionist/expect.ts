import type { SessionCore, TurnState } from "./session_core.js";
import type { Expect } from "./types.js";

// What kind of answer the turn's last question asks for: a hint on turn_end, so the transport can
// wait longer before it decides the caller has finished. Set by code from what was actually said;
// it decides nothing else. On doubt it is "open".

const SPELLED = /\bspell|\bletter by letter\b|\be-?mail\b/i;
const DIGITS =
	/\bnumbers?\b|\bdigits\b|\b(?:postal|zip)(?: code)?\b|\bkey (?:it )?in\b/i;
const NOT_DIGITS = /\bnumber of\b|\bright number\b/i;
const ADDRESS =
	/\baddress\b|\bwhere(?:'s| is| are)\b.*\b(?:job|property|house|home|place|project|site|work|deck|fence|roof)\b|\bwhat street\b/i;
const NAME = /\bname\b|\bwho(?:'s| is| am i)\b.*\b(?:calling|speaking)\b/i;
const YES_NO =
	/^(?:(?:and|so|okay|ok|sorry),? )?(?:is|are|am|do|does|did|would|will|can|could|should|shall|have|has|was|were)\b/i;
const ASKS_FOR_MORE =
	/\b(?:can|could|would) you (?:tell|describe|give|explain|share|say|walk)\b|\bor\b/i;

/** The last question of the turn, or its last sentence when that asks for something. */
function lastAsked(texts: readonly string[]): string | undefined {
	const question = texts.findLast((t) => t.includes("?"));
	if (question !== undefined) return question;
	const last = texts.at(-1);
	return last !== undefined && /^(?:please|go ahead)\b/i.test(last)
		? last
		: undefined;
}

export function expectOfWords(texts: readonly string[]): Expect {
	const asked = lastAsked(texts);
	if (asked === undefined) return "open";
	if (SPELLED.test(asked)) return "spelled";
	if (DIGITS.test(asked) && !NOT_DIGITS.test(asked)) return "digits";
	if (ADDRESS.test(asked)) return "address";
	if (NAME.test(asked)) return "name";
	return YES_NO.test(asked) && !ASKS_FOR_MORE.test(asked) ? "yes_no" : "open";
}

const OF_STATE: Readonly<Record<string, Expect>> = {
	awaiting_name: "name",
	awaiting_caller_id_choice: "digits",
	awaiting_number: "digits",
	awaiting_confirm: "yes_no",
};

export function expectOf(core: SessionCore, turn: TurnState): Expect {
	if (turn.texts.length === 0 || turn.interrupted) return "open";
	if (
		turn.actions.some((a) => a.kind === "hangup" || a.kind === "transfer") ||
		core.hungUp
	)
		return "open";
	if (turn.promptFor !== undefined) return "yes_no";
	if (core.mode !== "normal")
		return OF_STATE[core.fallback.currentState] ?? "open";
	if (turn.actions.some((a) => a.kind === "collect_dtmf")) return "digits";
	return expectOfWords(turn.texts);
}
