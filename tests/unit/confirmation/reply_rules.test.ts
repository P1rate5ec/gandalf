// biome-ignore-all lint/suspicious/noThenProperty: the ReplyStep and ReplyJudgeStep shapes (`then`) are fixed by the brief
/**
 * K-04 reply check: hedged agreement, the judge's answer parser, recognition
 * confidence and the step taken for a verdict. Coordinator's extra pins on top of
 * the brief's cases (which are in reply.test.ts, verbatim).
 */
import { describe, expect, test } from "vitest";
import {
	isHedgedAgreement,
	isLowConfidence,
	parseReplyVerdict,
	type ReplyVerdict,
	stepForReply,
} from "../../../src/domain/confirmation/index.js";
import { HEDGES, NUMBERS, TIMES } from "./reply_lists.js";

describe("isHedgedAgreement: hedge words", () => {
	test.each(HEDGES)("%j alone is hedged", (word) => {
		expect(isHedgedAgreement(word)).toBe(true);
	});
	test.each(HEDGES)("%j inside a longer reply is hedged", (word) => {
		expect(isHedgedAgreement(`Yes, that sounds good ${word} later.`)).toBe(
			true,
		);
	});
	test.each(HEDGES)("%j in capitals with punctuation is hedged", (word) => {
		expect(isHedgedAgreement(`Sounds good, ${word.toUpperCase()}!`)).toBe(true);
	});
	test.each([
		["Yes, that isn't right.", "isnt"],
		["Yes, I can't then.", "cant"],
		["Yes, I don't think so.", "dont"],
		["Yes, it doesn't matter.", "doesnt"],
		["Yes, it wasn't that.", "wasnt"],
	])(
		"the contraction in %j is matched after its apostrophe is removed (%s)",
		(raw) => {
			expect(isHedgedAgreement(raw)).toBe(true);
		},
	);
});

describe("isHedgedAgreement: number and time words, and digits", () => {
	test.each(NUMBERS)("%j after another word is hedged", (word) => {
		expect(isHedgedAgreement(`yes ${word}`)).toBe(true);
	});
	test.each(NUMBERS.filter((w) => w !== "oh"))("%j alone is hedged", (word) => {
		expect(isHedgedAgreement(word)).toBe(true);
	});
	test.each(TIMES)("time word %j after another word is hedged", (word) => {
		expect(isHedgedAgreement(`yes ${word}`)).toBe(true);
	});
	test.each(TIMES)("time word %j alone, capitalised, is hedged", (word) => {
		expect(
			isHedgedAgreement(`${word.charAt(0).toUpperCase()}${word.slice(1)}.`),
		).toBe(true);
	});
	test("o'clock with its apostrophe, and AM / PM as words, are hedged", () => {
		// "a.m." / "p.m." with dots normalise to "a m" / "p m" and are not time words
		// (not pinned either way; see the report).
		expect(isHedgedAgreement("Yes, see you at o'clock")).toBe(true);
		expect(isHedgedAgreement("Yes, AM.")).toBe(true);
		expect(isHedgedAgreement("yes PM")).toBe(true);
	});
	test("a leading filler oh is removed before number words are matched", () => {
		expect(isHedgedAgreement("Oh.")).toBe(false);
		expect(isHedgedAgreement("Oh, sounds good")).toBe(false);
		expect(isHedgedAgreement("sounds good oh")).toBe(true);
	});
	test.each([
		"4",
		"yes 4",
		"Yes, room 4B.",
		"yes4",
		"Yes, the 2nd is fine",
		"sounds good 0",
		"yes \uFF14", // a fullwidth digit (NFKC)
	])("a digit anywhere: %j is hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(true);
	});
});

describe("isHedgedAgreement: the coordinator's cases", () => {
	test.each([
		"Yes, no, make it Thursday",
		"Yes, Thursday",
		"Yes that isn't wrong",
		"Yes, apartment thirty",
		"yes the second one",
		"yes at noon",
		"yes, I mean the other number",
		"no problem, go ahead", // contains "no": re-asked, as intended
		"yes, no changes",
		"Yes, no problem.",
	])("%j is hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(true);
	});
	test.each([
		"Yes, that's fine",
		"Yeah, perfect, thank you",
		"Yes please, that works for me",
		"Sounds good, thanks.",
	])("%j is not hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(false);
	});
});

describe("isHedgedAgreement: whole words only", () => {
	test.each([
		["Yes, press the button.", "button contains but"],
		["Yes, take a note.", "note contains not and no"],
		["Yes, I'll await the call.", "await contains wait"],
		["Yes, he is waiting outside.", "waiting contains wait"],
		["Yes, notify me.", "notify contains not"],
		["Yes, that's done.", "done contains one"],
		["Yes, call my phone.", "phone contains one"],
		["Yes, someone will be there.", "someone contains one"],
		["Yes, I listen often.", "listen and often contain ten"],
		["Yes, the weight is fine.", "weight contains eight"],
		["Yes, for John.", "John contains oh"],
		["Yes, I know.", "know contains no"],
		["Yes, sounds amazing.", "amazing contains am"],
		["Yes, nothing else.", "nothing contains no and not"],
		["Yes, that makes sense.", "makes is not make"],
	])("%j is not hedged (%s)", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(false);
	});
});

describe("isHedgedAgreement: length", () => {
	const twelve = "yes that all sounds good to me so please go and book";
	test("exactly 12 words is not hedged", () => {
		expect(twelve.split(" ")).toHaveLength(12);
		expect(isHedgedAgreement(twelve)).toBe(false);
	});
	test("13 words is hedged", () => {
		expect(isHedgedAgreement(`${twelve} it`)).toBe(true);
	});
});

describe("isHedgedAgreement: a question mark anywhere (after NFKC)", () => {
	test.each([
		"That's all fine?",
		"yes?   ",
		"Sounds good ?",
		"Yes?.",
		"Yes\uFF1F", // fullwidth question mark
		"\u201CYes?\u201D",
		"yes? yes",
		"is that right? yes",
		"Right? Sounds good.",
	])("%j is hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(true);
	});
});

describe("parseReplyVerdict", () => {
	const VERDICTS: ReplyVerdict[] = ["agreed", "declined", "changed", "unclear"];
	test.each(
		VERDICTS.flatMap((v) => [
			[v, v],
			[v.toUpperCase(), v],
			[`${v.charAt(0).toUpperCase()}${v.slice(1)}`, v],
			[`  ${v}\n`, v],
			[`${v}.`, v],
			[`${v}!`, v],
			[`\t${v.toUpperCase()}. `, v],
		]),
	)("%j parses as %j", (answer, verdict) => {
		expect(parseReplyVerdict(answer)).toBe(verdict);
	});

	test.each([
		["", "empty"],
		["   ", "only whitespace"],
		["agreed declined", "two words"],
		["agreed, declined", "two words with a comma"],
		["agreed..", "two trailing dots"],
		["agreed!.", "two trailing marks"],
		["agreed?", "a question mark"],
		["agreed,", "a comma"],
		["agreed:", "a colon"],
		[".agreed", "a leading dot"],
		['"agreed"', "double quotes"],
		["'agreed'", "single quotes"],
		["I think agreed", "a word inside a sentence"],
		["agreed because they said yes", "a word starting a sentence"],
		["agree", "not one of the four"],
		["yes", "not one of the four"],
		["Verdict: agreed", "a label"],
	])("%j is undefined (%s)", (answer) => {
		expect(parseReplyVerdict(answer)).toBeUndefined();
	});
});

describe("isLowConfidence", () => {
	test.each([
		[undefined, 0.6, false],
		[Number.NaN, 0.6, true],
		[0.59, 0.6, true],
		[0.6, 0.6, false],
		[0.61, 0.6, false],
		[1, 0.6, false],
		[0, 0.6, true],
		[-1, 0.6, true],
		[Number.NEGATIVE_INFINITY, 0.6, true],
		[0, 0, false],
	])("confidence %s with threshold %s is low: %s", (c, threshold, low) => {
		expect(isLowConfidence(c, threshold)).toBe(low);
	});
});

describe("stepForReply", () => {
	const VERDICTS: ReplyVerdict[] = ["agreed", "declined", "changed", "unclear"];
	const base = { unclear_so_far: 0, unclear_limit: 2, failed: false };

	test.each(VERDICTS)(
		"a failed judgement with verdict %j never commits: keypad",
		(verdict) => {
			expect(stepForReply(verdict, { ...base, failed: true })).toEqual({
				kind: "keep",
				then: "keypad",
			});
			expect(
				stepForReply(verdict, { ...base, unclear_so_far: 5, failed: true }),
			).toEqual({ kind: "keep", then: "keypad" });
		},
	);

	test.each([
		[0, 2, "reask"],
		[1, 2, "keypad"], // at the limit after this one
		[2, 2, "keypad"],
		[7, 2, "keypad"], // above the limit
		[0, 1, "keypad"], // a limit of 1: the first unclear asks for the keypad
		[3, 1, "keypad"],
		[0, 3, "reask"],
		[1, 3, "reask"],
		[2, 3, "keypad"],
	])("unclear with %i so far and a limit of %i: %s", (so_far, limit, then) => {
		expect(
			stepForReply("unclear", {
				unclear_so_far: so_far,
				unclear_limit: limit,
				failed: false,
			}),
		).toEqual({ kind: "keep", then });
	});

	test("the unclear counter does not change the other verdicts", () => {
		const late = { unclear_so_far: 9, unclear_limit: 2, failed: false };
		expect(stepForReply("agreed", late)).toEqual({ kind: "commit" });
		expect(stepForReply("declined", late)).toEqual({
			kind: "close",
			status: "declined",
		});
		expect(stepForReply("changed", late)).toEqual({
			kind: "close",
			status: "superseded",
		});
	});
});
