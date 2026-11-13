// biome-ignore-all lint/suspicious/noThenProperty: the ReplyStep and ReplyJudgeStep shapes (`then`) are fixed by the brief
/**
 * K-04 reply check: the judge's answer parser, recognition confidence and the step
 * taken for a verdict. Coordinator's extra pins on top of the brief's cases (which are
 * in reply.test.ts, verbatim). Hedged agreement is in reply_hedged.test.ts.
 */
import { describe, expect, test } from "vitest";
import {
	isLowConfidence,
	parseReplyVerdict,
	type ReplyVerdict,
	stepForReply,
} from "../../../src/domain/confirmation/index.js";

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
