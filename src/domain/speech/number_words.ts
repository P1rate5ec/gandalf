/**
 * The word tables: cardinals to the billions, ordinals, digit strings and years. Spoken words
 * come only from these tables, so the output is the same on every machine and Node version.
 * All arithmetic is on whole numbers below 10^12, which a double holds exactly.
 */

const ONES = [
	"zero",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
	"ten",
	"eleven",
	"twelve",
	"thirteen",
	"fourteen",
	"fifteen",
	"sixteen",
	"seventeen",
	"eighteen",
	"nineteen",
] as const;
const TENS = [
	"",
	"",
	"twenty",
	"thirty",
	"forty",
	"fifty",
	"sixty",
	"seventy",
	"eighty",
	"ninety",
] as const;
const SCALES = ["", " thousand", " million", " billion"] as const;
const IRREGULAR_ORDINALS: Readonly<Record<string, string>> = {
	one: "first",
	two: "second",
	three: "third",
	five: "fifth",
	eight: "eighth",
	nine: "ninth",
	twelve: "twelfth",
};

/** The largest whole number this layer puts into words: 999,999,999,999. */
export const MAX_CARDINAL = 999_999_999_999;

/** 0..99. */
export function underHundred(value: number): string {
	if (value < 20) return ONES[value] ?? "";
	const unit = value % 10;
	const tens = TENS[Math.floor(value / 10)] ?? "";
	return unit === 0 ? tens : `${tens}-${ONES[unit] ?? ""}`;
}

function underThousand(value: number, and: boolean): string {
	const hundreds = Math.floor(value / 100);
	const rest = value % 100;
	const parts: string[] = [];
	if (hundreds > 0) parts.push(`${ONES[hundreds] ?? ""} hundred`);
	if (rest > 0) {
		if (hundreds > 0 && and) parts.push("and");
		parts.push(underHundred(rest));
	}
	return parts.join(" ");
}

/** A whole number from 0 to MAX_CARDINAL in words; `and` adds the British "and". */
export function cardinalWords(value: number, and = false): string {
	if (!Number.isSafeInteger(value) || value < 0 || value > MAX_CARDINAL)
		return String(value);
	if (value === 0) return "zero";
	const parts: string[] = [];
	let rest = value;
	for (let scale = 0; rest > 0; scale++) {
		const group = rest % 1000;
		rest = Math.floor(rest / 1000);
		if (group === 0) continue;
		// "one thousand and five": the British "and" also joins a last group below one hundred.
		const joined = scale === 0 && rest > 0 && group < 100 && and;
		parts.unshift(
			`${joined ? "and " : ""}${underThousand(group, and)}${SCALES[scale] ?? ""}`,
		);
	}
	return parts.join(" ");
}

/** "first", "twenty-first", "one hundredth": the cardinal with its last word made ordinal. */
export function ordinalWords(value: number, and = false): string {
	const cardinal = cardinalWords(value, and);
	const cut =
		Math.max(cardinal.lastIndexOf(" "), cardinal.lastIndexOf("-")) + 1;
	const last = cardinal.slice(cut);
	const irregular = Object.hasOwn(IRREGULAR_ORDINALS, last)
		? IRREGULAR_ORDINALS[last]
		: undefined;
	const ordinal =
		irregular ??
		(last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
	return cardinal.slice(0, cut) + ordinal;
}

export interface DigitStyle {
	readonly zeroWord: "zero" | "oh";
	readonly repeatedDigits: "plain" | "double_triple";
}
const PLAIN_DIGITS: DigitStyle = { zeroWord: "zero", repeatedDigits: "plain" };

/** ASCII digits said one by one: "0142" is "zero one four two". */
export function digitWords(
	digits: string,
	style: DigitStyle = PLAIN_DIGITS,
): string {
	const word = (digit: string): string =>
		digit === "0" ? style.zeroWord : (ONES[Number(digit)] ?? digit);
	const words: string[] = [];
	for (let index = 0; index < digits.length; ) {
		const digit = digits[index] ?? "";
		let run = 1;
		if (style.repeatedDigits === "double_triple") {
			while (run < 3 && digits[index + run] === digit) run++;
		}
		words.push(
			run === 3
				? `triple ${word(digit)}`
				: run === 2
					? `double ${word(digit)}`
					: word(digit),
		);
		index += run;
	}
	return words.join(" ");
}

/** A year from 1000 to 2999 the way it is said: "twenty twenty-six", "nineteen oh five". */
export function yearWords(year: number): string {
	if (year % 1000 === 0) return cardinalWords(year);
	const century = Math.floor(year / 100);
	const rest = year % 100;
	// "two thousand five", not "twenty oh five".
	if (century % 10 === 0 && rest < 10)
		return `${cardinalWords(century * 100)} ${underHundred(rest)}`;
	if (rest === 0) return `${underHundred(century)} hundred`;
	if (rest < 10) return `${underHundred(century)} oh ${underHundred(rest)}`;
	return `${underHundred(century)} ${underHundred(rest)}`;
}

/**
 * Group sizes for a digit string of `length` digits with no written grouping: threes, with
 * the remainder folded into the last group so no group is a single digit (7 is 3 4, 8 is 3 3 2).
 */
export function chunkSizes(length: number): number[] {
	if (length <= 4) return [length];
	const sizes: number[] = [];
	let left = length;
	while (left > 4) {
		sizes.push(3);
		left -= 3;
	}
	sizes.push(left);
	return sizes;
}

/** Splits digits by the given sizes; anything left over becomes a last group. */
export function splitBySizes(
	digits: string,
	sizes: readonly number[],
): string[] {
	const groups: string[] = [];
	let index = 0;
	for (const size of sizes) {
		if (index >= digits.length) break;
		groups.push(digits.slice(index, index + size));
		index += size;
	}
	if (index < digits.length) groups.push(digits.slice(index));
	return groups;
}
