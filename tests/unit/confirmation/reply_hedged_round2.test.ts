/**
 * K-04 hedged agreement, fix round 2 (brief: "K1 adjustments after re-review").
 * - Six words leave AGREEMENT_WORDS: pretty, im, uh, um, er, well.
 * - "correct" directly followed by that / this / it / me / us / you is hedged.
 * - "is" directly followed by that / this / it is hedged.
 * - "do" directly followed by you is hedged.
 * - "i" is not a list word; it is accepted only directly before "agree" or "agreed".
 * "Directly followed by" means the very next normalised word; the last word has none.
 */
import { describe, expect, test } from "vitest";
import { isHedgedAgreement } from "../../../src/domain/confirmation/index.js";

const hedged = (raw: string) => expect(isHedgedAgreement(raw)).toBe(true);
const unhedged = (raw: string) => expect(isHedgedAgreement(raw)).toBe(false);

describe("the brief's lists", () => {
	test.each([
		"Pretty much",
		"That's pretty much it",
		"Pretty much right",
		"I'm good",
		"Thanks, I'm good",
		"I'm all good",
		"I'm fine, thank you",
		"I'm okay",
		"Please correct that",
		"Correct it",
		"Correct this please",
		"Correct me",
		"Is that right",
		"Is that correct",
		"Is that all",
		"Is that it",
		"Is it",
		"Is that okay with you",
		"Is this right",
		"Do you",
		"Sure, uh-uh",
		"Yes uh uh",
		"Yes, well",
		"Yes, um",
	])("must be hedged: %j", hedged);

	test.each([
		"I agree",
		"Yes, I agree",
		"Yes it is",
		"That is right",
		"Do it",
		"Please do",
		"Correct",
		"That's correct",
		"Yes, that's fine",
		"Sounds good to me",
		"Let's do it",
		"Thank you very much",
		"Okay, perfect",
		"Um, yes", // the leading filler is stripped
	])("must be unhedged: %j", unhedged);

	test.each(["I'm happy with that", "Pretty good", "Yes, well, okay"])(
		"now hedged on purpose (a recorded cost): %j",
		hedged,
	);
});

describe("the six removed words", () => {
	test.each(["pretty", "im", "uh", "um", "er", "well"])(
		"yes + %j is hedged (it was a list word)",
		(w) => hedged(`yes ${w}`),
	);
	test.each(["Pretty.", "Im.", "I'm."])("%j alone is hedged", hedged);
	test.each(["uh", "um", "er", "well"])(
		"the filler %j inside a reply is hedged, while leading it is stripped",
		(w) => {
			hedged(`okay ${w} sure`);
			unhedged(`${w}, okay sure`);
		},
	);
});

describe('"correct" directly followed by that, this, it, me, us or you', () => {
	test.each(["that", "this", "it", "me", "us", "you"])(
		'"correct %s" is hedged, at the start and after other words',
		(f) => {
			hedged(`correct ${f}`);
			hedged(`yes correct ${f}`);
			hedged(`Okay, correct ${f} please.`);
		},
	);
	test.each([
		"Correct.", // the last word: no next word
		"That's correct",
		"Yes, that's correct.",
		"Yes, correct, thank you", // "thank" is not a follower
		"Correct, thanks",
		"correct sir",
		"yes correct",
		"That's correct, that's right", // "thats" is not "that"
	])("%j is not hedged", unhedged);
});

describe('"is" directly followed by that, this or it', () => {
	test.each(["that", "this", "it"])(
		'"is %s" is hedged, at the start and after other words',
		(f) => {
			hedged(`is ${f}`);
			hedged(`Is ${f} right`);
			hedged(`okay is ${f} fine`);
		},
	);
	test.each([
		"Yes it is", // the last word: no next word
		"It is",
		"That is right",
		"That is all",
		"This is perfect",
		"It is correct, thank you",
	])("%j is not hedged", unhedged);
});

describe('"do" directly followed by you', () => {
	test.each(["Do you", "yes do you", "Okay, do you"])("%j is hedged", hedged);
	test.each([
		"Do it",
		"Please do", // the last word: no next word
		"Go ahead and do that",
		"Yes, do it please",
		"Do that, thank you",
		"thank you do it",
	])("%j is not hedged", unhedged);
});

describe('"i" only directly before "agree" or "agreed"', () => {
	test.each([
		"I agree",
		"I agreed",
		"Yes, I agree",
		"Yes, I agreed",
		"I agree, thank you",
		"Okay, I agree with that",
		"Sure, I agree. Go ahead.",
	])("%j is not hedged", unhedged);
	test.each([
		["I", "alone"],
		["I think so", "first, before a word outside the list"],
		["I do", "first, before another list word"],
		["I sure", "first, before another list word"],
		["I yes", "first, before another list word"],
		["Yes I do", "middle"],
		["Yes I sure agree", "middle, not directly before agree"],
		["I totally agree", "not directly before agree"],
		["I do agree", "not directly before agree"],
		["Yes, I", "last: no next word"],
		["agree I", "last: no next word"],
		["I I agree", "the first i is followed by i"],
		["I, yes, agreed, I", "a second i at the end"],
	])("%j is hedged (%s)", hedged);
});

describe("the positional words at the end of a reply", () => {
	test("correct, is and do at the end are not hedged; i, to and for at the end are", () => {
		unhedged("That's correct");
		unhedged("Yes it is");
		unhedged("Please do");
		hedged("Yes, I");
		hedged("Yes to");
		hedged("Yes for");
	});
});
