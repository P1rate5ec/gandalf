/**
 * K-04 hedged agreement as an allow-list (amendment K1 after review). A judged
 * "agreed" stands only when the reply has no "?" (after NFKC), is not empty after
 * normalisation, has at most 12 words, and every word is in AGREEMENT_WORDS
 * (whole words on normalizeReply's output). Anything else is hedged: re-asked by code.
 * Final ruling: "oh" and "a" are not list words; "to" and "for" count only when the
 * next word is "me", "us" or "you" (they can be the digits two and four).
 * Fix round 2 (positional rules for "correct", "is", "do" and "i"; six words removed)
 * is in reply_hedged_round2.test.ts.
 */
import { describe, expect, test } from "vitest";
import { isHedgedAgreement } from "../../../src/domain/confirmation/index.js";
import {
	AGREEMENT,
	FORMER_HEDGES,
	FORMER_NUMBERS,
	FORMER_TIMES,
} from "./reply_lists.js";

const FILLERS = ["um", "uh", "er", "oh", "well"];
const capital = (w: string): string =>
	`${w.charAt(0).toUpperCase()}${w.slice(1)}`;

describe("not hedged: a plain agreement made only of list words", () => {
	test.each([
		"okay",
		"sure",
		"perfect",
		"that works",
		"yes that's fine",
		"yep sounds good",
		"yes ma'am",
		"yes sir",
		"absolutely",
		"you got it",
		"yeah that's right",
		"alright",
		"of course",
		"Oh, yes, that's fine",
		"Sounds good to me.",
		"Yes, that's all correct.",
		"go ahead and book it",
		"book it please",
		"that is correct",
		"yes it is",
		"okay great thank you so much",
		"let's do it",
		"Yes, that's fine",
		"Yeah, perfect, thank you",
		"Yes please, that works for me",
		"Sounds good, thanks.",
		"Oh, sounds good",
		"YES, PERFECT.",
		"That’s great", // curly apostrophe
		"Yes, it's fine",
		"Yes ma'am, let's do it.",
	])("%j is not hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(false);
	});

	const POSITIONAL = ["to", "for"];
	test.each(AGREEMENT.filter((w) => !POSITIONAL.includes(w)))(
		"yes + list word %j is not hedged",
		(word) => {
			expect(isHedgedAgreement(`yes ${word}`)).toBe(false);
		},
	);

	test.each(
		AGREEMENT.filter((w) => !FILLERS.includes(w) && !POSITIONAL.includes(w)),
	)("list word %j alone, capitalised with a period, is not hedged", (word) => {
		expect(isHedgedAgreement(`${capital(word)}.`)).toBe(false);
	});
});

describe("final ruling: oh, a, to and for", () => {
	test.each([
		"Oh, yes, that's fine", // a leading "Oh," is removed by normalisation
		"sounds good to me",
		"works for me",
		"that works for us",
		"good for you",
	])("%j is not hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(false);
	});
	test.each([
		"yes oh", // "oh" can mean zero
		"sounds good oh",
		"yes oh that's fine",
		"yes to", // "to" can be two
		"yes for", // "for" can be four
		"yes for sure",
		"yes to that",
		"to",
		"for",
		"To.",
		"For.",
		"that's a yes", // "a" can be a recognised letter
		"yes a",
	])("%j is hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(true);
	});
});

describe("hedged: empty after normalisation", () => {
	test.each(["", "   ", "Um.", "Oh.", "Uh-uh.", "um, uh, well", "\u{1F44D}"])(
		"%j is hedged",
		(raw) => {
			expect(isHedgedAgreement(raw)).toBe(true);
		},
	);
	test.each(FILLERS)("the filler %j alone is hedged", (word) => {
		expect(isHedgedAgreement(`${capital(word)}.`)).toBe(true);
	});
});

describe("hedged: the reviewer's probe replies", () => {
	test.each([
		"Yes, if that's the earliest",
		"Yes, unless it rains",
		"Yes, only the kitchen",
		"Sure, as long as Mike can come",
		"I think so",
		"Probably",
		"Maybe",
		"Yes, I guess",
		"Almost",
		"Close enough",
		"Yes, the twelfth",
		"Yes, the thirteenth",
		"Yes, in April",
		"Yes, in May",
		"Yeah, next week works",
		"Yes, this weekend",
		"Yes, after lunch",
		"Yes, later that day",
		"Yes, a.m.",
		"Yes, p.m.",
		"Yes, S M Y T H",
		"Yes, S-M-Y-T-H",
		"Yes, unit B",
		"Yes, it's Jon without an h",
		"Yes, it's spelled differently",
		"Yes, it's Elm Street",
		"Yes, it's for my husband Dave",
		"Yes, and add my wife Sarah",
		"Yes, apart from the time",
		"Yes, I didn't say that",
		"Yeah, nah",
		"never mind",
		"Yes, fix the street",
		"Yes, move it later",
		"Yes, reschedule",
		"Yes, what time was that",
		"Yes, how much is it",
		"Yes, can you also do the deck",
		"Yes, a dozen",
		"Yes, a grand",
		"Yes, hang on",
		"Yes, let me check with my wife",
		"Yes, [card number removed]",
		"Yes, for John.",
		"Yes, Tuesday at ten is perfect",
		"no problem, go ahead",
		"uh huh",
		"Yes, please send the hold request.",
		"Yes, cancel it",
		"Yes, please move it",
	])("%j is hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(true);
	});
});

describe("hedged: whole words only", () => {
	test.each([
		["yesterday", "contains yes"],
		["Yes, booking.", "contains book"],
		["rightly so", "contains right"],
		["Yes, of courses.", "course only as itself"],
		["okays", "contains okay"],
		["Sounds goodish", "contains good"],
		["Yes, itself", "contains it"],
		["Yes, thanksgiving", "contains thanks"],
	])("%j is hedged (%s)", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(true);
	});
});

describe("hedged: length", () => {
	const twelve = "yes that all sounds good to me so please go and book";
	const other = "okay great thank you so much that sounds very good to me";
	test("exactly 12 list words is not hedged", () => {
		for (const reply of [twelve, other]) {
			expect(reply.split(" ")).toHaveLength(12);
			expect(isHedgedAgreement(reply)).toBe(false);
		}
	});
	test("13 list words is hedged", () => {
		expect(isHedgedAgreement(`${twelve} it`)).toBe(true);
		expect(isHedgedAgreement(`${other} please`)).toBe(true);
	});
});

describe("hedged: a question mark anywhere (after NFKC)", () => {
	test.each([
		"That's all fine?",
		"yes?   ",
		"Sounds good ?",
		"Yes?.",
		"Yes？", // fullwidth question mark
		"“Yes?”",
		"yes? yes",
		"is that right? yes",
		"Right? Sounds good.",
		"Yes?",
		"Sounds good?",
	])("%j is hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(true);
	});
});

describe("hedged: every earlier hedged case still is", () => {
	test.each(FORMER_HEDGES)("former hedge word %j: alone and after yes", (w) => {
		expect(isHedgedAgreement(w)).toBe(true);
		expect(isHedgedAgreement(`yes ${w}`)).toBe(true);
		expect(isHedgedAgreement(`Sounds good, ${w.toUpperCase()}!`)).toBe(true);
	});
	test.each(FORMER_NUMBERS)(
		"former number word %j: alone and after yes",
		(w) => {
			expect(isHedgedAgreement(w)).toBe(true);
			expect(isHedgedAgreement(`yes ${w}`)).toBe(true);
		},
	);
	test.each(FORMER_TIMES)("former time word %j: alone and after yes", (w) => {
		expect(isHedgedAgreement(`${capital(w)}.`)).toBe(true);
		expect(isHedgedAgreement(`yes ${w}`)).toBe(true);
	});
	test.each([
		"Yes, that isn't right.",
		"Yes, I can't then.",
		"Yes, I don't think so.",
		"Yes, it doesn't matter.",
		"Yes, it wasn't that.",
		"Yes, see you at o'clock",
		"Yes, AM.",
		"yes PM",
		"4",
		"yes 4",
		"Yes, room 4B.",
		"yes4",
		"Yes, the 2nd is fine",
		"sounds good 0",
		"yes ４", // a fullwidth digit
		"Yes, no, make it Thursday",
		"Yes, Thursday",
		"Yes that isn't wrong",
		"Yes, apartment thirty",
		"yes the second one",
		"yes at noon",
		"yes, I mean the other number",
		"yes, no changes",
		"Yes, no problem.",
	])("%j is hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(true);
	});
});

describe("flipped by the allow-list: formerly not hedged, now hedged", () => {
	test.each([
		"Yes, press the button.",
		"Yes, take a note.",
		"Yes, I'll await the call.",
		"Yes, he is waiting outside.",
		"Yes, notify me.",
		"Yes, that's done.",
		"Yes, call my phone.",
		"Yes, someone will be there.",
		"Yes, I listen often.",
		"Yes, the weight is fine.",
		"Yes, I know.",
		"Yes, sounds amazing.",
		"Yes, nothing else.",
		"Yes, that makes sense.",
	])("%j is hedged", (raw) => {
		expect(isHedgedAgreement(raw)).toBe(true);
	});
});
