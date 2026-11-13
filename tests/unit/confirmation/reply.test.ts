// biome-ignore-all lint/suspicious/noThenProperty: the ReplyStep and ReplyJudgeStep shapes (`then`) are fixed by the brief
/**
 * K-04 reply check: the fixed lists, normalisation and plain answers.
 * The brief's own cases come first, verbatim; the coordinator's extra pins follow.
 * Hedging (the allow-list, amendment K1) is in reply_hedged.test.ts; verdict
 * parsing, confidence and steps are in reply_rules.test.ts.
 */
import { describe, expect, test } from "vitest";
import * as confirmation from "../../../src/domain/confirmation/index.js";
import {
	AGREEMENT_WORDS,
	classifyPlainReply,
	isHedgedAgreement,
	isLowConfidence,
	MAX_AGREED_WORDS,
	normalizeReply,
	PLAIN_AGREED,
	PLAIN_DECLINED,
	parseReplyVerdict,
	REPLY_VERDICTS,
	stepForReply,
} from "../../../src/domain/confirmation/index.js";
import { AGREED, AGREEMENT, DECLINED } from "./reply_lists.js";

// ---- The brief's Step 1, verbatim (one example changed by amendment K1, marked) ----

test.each([
	"Yes.",
	"yeah",
	"Um, yes please!",
	"Yes, correct.",
	"That's right.",
	"YES, THAT'S CORRECT",
	"go ahead",
])("%s is plainly agreed", (t) => expect(classifyPlainReply(t)).toBe("agreed"));
test.each([
	"No.",
	"nope",
	"No, that's wrong.",
	"That's not right",
	"incorrect",
])("%s is plainly declined", (t) =>
	expect(classifyPlainReply(t)).toBe("declined"),
);
test.each([
	"Yes?",
	"Correct?",
	"That's right?",
	"No?",
	"Yes but the number is wrong",
	"What time is that?",
	"sure",
	"",
	"yes no",
])("%s is not plain", (t) => expect(classifyPlainReply(t)).toBeUndefined());
test("hedged agreement", () => {
	expect(isHedgedAgreement("yes but it ends in 0124")).toBe(true);
	expect(isHedgedAgreement("Sounds right, except the street")).toBe(true);
	expect(isHedgedAgreement("Actually yes")).toBe(true);
	expect(isHedgedAgreement("Yes it is apartment 4")).toBe(true);
	expect(
		isHedgedAgreement(
			"one two three four five six seven eight nine ten eleven twelve thirteen",
		),
	).toBe(true);
	expect(isHedgedAgreement("Yes?")).toBe(true);
	expect(isHedgedAgreement("Sounds good?")).toBe(true);
	expect(isHedgedAgreement("yes, apartment four")).toBe(true);
	expect(isHedgedAgreement("yes it's twenty two hundred")).toBe(true);
	expect(isHedgedAgreement("Oh, yes, that's fine")).toBe(false);
	expect(isHedgedAgreement("Sounds good to me.")).toBe(false);
	// Amendment K1: it names the action, so it is no longer plain agreement (was false).
	expect(isHedgedAgreement("Yes, please send the hold request.")).toBe(true);
	expect(isHedgedAgreement("Yes, that's all correct.")).toBe(false);
});
test("parseReplyVerdict accepts only the four words", () => {
	expect(parseReplyVerdict(" Agreed. ")).toBe("agreed");
	expect(parseReplyVerdict("changed!")).toBe("changed");
	expect(parseReplyVerdict("yes")).toBeUndefined();
	expect(parseReplyVerdict("agreed declined")).toBeUndefined();
	expect(parseReplyVerdict("")).toBeUndefined();
});
test("confidence", () => {
	expect(isLowConfidence(undefined, 0.6)).toBe(false);
	expect(isLowConfidence(Number.NaN, 0.6)).toBe(true);
	expect(isLowConfidence(0.59, 0.6)).toBe(true);
	expect(isLowConfidence(0.6, 0.6)).toBe(false);
});
test("steps", () => {
	const c = { unclear_so_far: 0, unclear_limit: 2, failed: false };
	expect(stepForReply("agreed", c)).toEqual({ kind: "commit" });
	expect(stepForReply("declined", c)).toEqual({
		kind: "close",
		status: "declined",
	});
	expect(stepForReply("changed", c)).toEqual({
		kind: "close",
		status: "superseded",
	});
	expect(stepForReply("unclear", c)).toEqual({ kind: "keep", then: "reask" });
	expect(stepForReply("unclear", { ...c, unclear_so_far: 1 })).toEqual({
		kind: "keep",
		then: "keypad",
	});
	expect(stepForReply("unclear", { ...c, failed: true })).toEqual({
		kind: "keep",
		then: "keypad",
	});
});

// ---- The fixed lists ---------------------------------------------------------------

describe("the fixed lists", () => {
	test("the verdicts and the plain lists are exactly the brief's", () => {
		expect(REPLY_VERDICTS).toEqual([
			"agreed",
			"declined",
			"changed",
			"unclear",
		]);
		expect(PLAIN_AGREED).toEqual(AGREED);
		expect(PLAIN_DECLINED).toEqual(DECLINED);
		expect(MAX_AGREED_WORDS).toBe(12);
	});

	test("AGREEMENT_WORDS is exactly the fix-round-2 set: 63 words, order free, no duplicates", () => {
		expect(new Set(AGREEMENT_WORDS)).toEqual(new Set(AGREEMENT));
		expect(new Set(AGREEMENT_WORDS).size).toBe(AGREEMENT_WORDS.length);
		expect(AGREEMENT).toHaveLength(63);
		for (const gone of [
			"oh",
			"a",
			"pretty",
			"im",
			"uh",
			"um",
			"er",
			"well",
			"i",
		]) {
			expect(AGREEMENT_WORDS).not.toContain(gone);
		}
	});

	test("no deny list remains: HEDGE_WORDS, NUMBER_WORDS and TIME_WORDS are not exported", () => {
		for (const name of ["HEDGE_WORDS", "NUMBER_WORDS", "TIME_WORDS"]) {
			expect(name in confirmation).toBe(false);
		}
	});

	test("a plain list entry is plain, and no agreed entry is hedged", () => {
		expect(classifyPlainReply("yes thats right")).toBe("agreed");
		expect(classifyPlainReply("Yes, that's right.")).toBe("agreed");
		expect(classifyPlainReply("No, that's not right.")).toBe("declined");
		for (const entry of AGREED) expect(isHedgedAgreement(entry)).toBe(false);
	});
});

// ---- normalizeReply --------------------------------------------------------------

describe("normalizeReply: NFKC, lower case, apostrophes removed, other non-alphanumerics to spaces, collapsed, leading fillers removed", () => {
	test.each([
		["Yes.", "yes"],
		["  YES  ", "yes"],
		["That's right.", "thats right"],
		["That’s right.", "thats right"], // curly apostrophe
		["ＹＥＳ", "yes"], // fullwidth letters (NFKC)
		["ﬁne", "fine"], // the "fi" ligature (NFKC)
		["yes please", "yes please"], // non-breaking space
		["yes\n\tplease", "yes please"],
		["yes \u{1F44D}", "yes"], // emoji
		["\u{1F44D}", ""],
		["um, uh, yes", "yes"], // repeated leading fillers
		["Er... yes", "yes"],
		["Well, well, OK", "ok"],
		["UM", ""],
		["oh", ""], // a filler that is the whole reply
		["Oh, yes, that's fine", "yes thats fine"],
		["Well done", "done"],
		["umbrella", "umbrella"], // a filler only as a whole word
		["ohio", "ohio"],
		["yes um please", "yes um please"], // only leading fillers go
		["It ends in 0124.", "it ends in 0124"], // digits stay
		["４１６", "416"], // fullwidth digits (NFKC)
		["Yes, apartment 4B", "yes apartment 4b"],
		["mm-hm", "mm hm"],
		["uh-huh", "huh"], // "uh" is a leading filler
		["yes,no", "yes no"],
		["Yes!!!   Correct???", "yes correct"],
		["rock'n'roll", "rocknroll"],
		["", ""],
	])("%j -> %j", (input, output) => {
		expect(normalizeReply(input)).toBe(output);
	});
});

// ---- classifyPlainReply: every list entry in raw transcriber forms ----------------

const FILLERS = ["Um", "Uh", "Er", "Oh", "Well"];

/** Raw forms a transcriber would produce for a normalised list entry. */
function rawForms(entry: string): string[] {
	const spoken = entry.replace(/\bthats\b/g, "that's");
	const cap = `${spoken.charAt(0).toUpperCase()}${spoken.slice(1)}`;
	const forms = [
		entry,
		`${cap}.`,
		`${cap}!`,
		spoken.toUpperCase(),
		spoken.replace(/'/g, "’"),
		...FILLERS.map((f) => `${f}, ${spoken}.`),
	];
	const comma = /^(yes|no) (.+)$/.exec(spoken);
	if (comma !== null) {
		const [, head = "", rest = ""] = comma;
		forms.push(`${head.charAt(0).toUpperCase()}${head.slice(1)}, ${rest}.`);
	}
	return forms;
}

describe("classifyPlainReply: every list entry, in raw forms", () => {
	test.each(AGREED.flatMap((e) => rawForms(e).map((raw) => [raw, e])))(
		"%j is plainly agreed (entry %j)",
		(raw) => expect(classifyPlainReply(raw)).toBe("agreed"),
	);
	test.each(DECLINED.flatMap((e) => rawForms(e).map((raw) => [raw, e])))(
		"%j is plainly declined (entry %j)",
		(raw) => expect(classifyPlainReply(raw)).toBe("declined"),
	);
});

describe("classifyPlainReply: the WHOLE normalised reply must match", () => {
	test.each([
		["yes I think so", "starts with an agreed entry but is not one"],
		["yes it is", "starts with an agreed entry but is not one"],
		[
			"yes that is the wrong number",
			"starts with an agreed entry but is not one",
		],
		["no problem", "starts with a declined entry but is not one"],
		["no that's fine go ahead", "contains two entries but is neither"],
		["correct me if I'm wrong", "starts with an agreed entry but is not one"],
		["not right now", "starts with a declined entry but is not one"],
		["yes yes", "an entry twice is not an entry"],
		["yes. no.", "two entries are not one entry"],
		["Yes, sir.", "an entry plus a word is not an entry"],
		["Is that right? Yes.", "a question before an entry"],
	])("%j is not plain: %s", (raw) => {
		expect(classifyPlainReply(raw)).toBeUndefined();
	});

	test.each([
		"ok",
		"okay",
		"sure",
		"fine",
		"right",
		"mm hm",
		"uh huh",
		"absolutely",
		"sounds good",
	])("%j is in neither list and goes to the judge", (raw) => {
		expect(classifyPlainReply(raw)).toBeUndefined();
	});
});

describe("classifyPlainReply: a reply containing a question mark anywhere (after NFKC) is never plain", () => {
	test.each([
		"yes?",
		"Yes?   ",
		"Yes ?",
		"That's correct?",
		"go ahead?",
		"nope?",
		"No thanks?",
		'"Yes?"',
		"'Yes?'",
		"\u201CYes?\u201D",
		"Yes?' ",
		"Yes?.",
		"Yes\uFF1F", // fullwidth question mark (NFKC makes it "?")
		"yes? yes",
		"is that right? yes",
		"Correct? Yes.",
	])("%j is not plain", (raw) => {
		expect(classifyPlainReply(raw)).toBeUndefined();
	});
});
