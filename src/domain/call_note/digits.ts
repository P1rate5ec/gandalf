import { digitRuns } from "../safety/digit_runs.js";

/*
 * How many digits a caller's own words hold, however they were written (D-116): a digit of any
 * script after NFKC, a Chinese numeral, and a digit said as a word ("four", "oh", "double four").
 * Counted, never joined: a card split across words and spaces is still its digits.
 */

const DIGIT = /\p{Nd}/gu;
/** 〇 and 零 both read as zero. */
const CHINESE_NUMERAL = /[〇零一二三四五六七八九]/gu;

export function digitCount(text: string): number {
	const normal = text.normalize("NFKC");
	const digits = normal.match(DIGIT)?.length ?? 0;
	const numerals = normal.match(CHINESE_NUMERAL)?.length ?? 0;
	// The digits are counted above: a space in their place so a word glued to one still counts.
	const words = digitRuns(normal.replace(DIGIT, " ")).reduce(
		(sum, run) => sum + run.digits.length,
		0,
	);
	return digits + numerals + words;
}
