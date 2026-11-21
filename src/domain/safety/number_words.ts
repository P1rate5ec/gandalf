/**
 * English number-word parser, 0 to 999,999,999. Finds maximal runs of number words,
 * parses each run as one cardinal where it is grammatical ("one thousand two hundred
 * and fifty", "twelve hundred") and otherwise splits it into separate numbers
 * ("two fifty" -> 2 and 50). Pure and deterministic.
 */

export type SpelledNumber = { value: number; start: number; end: number };

type TokenClass =
	| "unit"
	| "teen"
	| "tens"
	| "hundred"
	| "scale"
	| "a"
	| "and"
	| "other";
type Token = {
	word: string;
	start: number;
	end: number;
	cls: TokenClass;
	value: number;
};

const UNITS = [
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
];
const TEENS = [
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
];
const TENS = [
	"twenty",
	"thirty",
	"forty",
	"fifty",
	"sixty",
	"seventy",
	"eighty",
	"ninety",
];

const WORD_TABLE: Readonly<
	Record<string, { cls: TokenClass; value: number } | undefined>
> = (() => {
	const table: Record<string, { cls: TokenClass; value: number }> = {};
	UNITS.forEach((word, index) => {
		table[word] = { cls: "unit", value: index };
	});
	TEENS.forEach((word, index) => {
		table[word] = { cls: "teen", value: 10 + index };
	});
	TENS.forEach((word, index) => {
		table[word] = { cls: "tens", value: (index + 2) * 10 };
	});
	table.hundred = { cls: "hundred", value: 100 };
	table.thousand = { cls: "scale", value: 1000 };
	table.million = { cls: "scale", value: 1_000_000 };
	return table;
})();

type Parsed = { value: number; next: number };

function isNumberWord(token: Token | undefined): boolean {
	return (
		token !== undefined &&
		(token.cls === "unit" ||
			token.cls === "teen" ||
			token.cls === "tens" ||
			token.cls === "hundred" ||
			token.cls === "scale")
	);
}

/** 1..99 (or 0 for a lone zero): teen, tens [unit], unit. */
function parseBelowHundred(tokens: Token[], index: number): Parsed | null {
	const first = tokens[index];
	if (!first) return null;
	if (first.cls === "unit" || first.cls === "teen") {
		return { value: first.value, next: index + 1 };
	}
	if (first.cls !== "tens") return null;
	const second = tokens[index + 1];
	if (second?.cls === "unit" && second.value >= 1) {
		return { value: first.value + second.value, next: index + 2 };
	}
	return { value: first.value, next: index + 1 };
}

/** After "hundred": optional "and", then an optional below-hundred part. */
function parseHundredTail(tokens: Token[], index: number): Parsed | null {
	if (tokens[index]?.cls === "and") {
		const tail = parseBelowHundred(tokens, index + 1);
		return tail && tail.value >= 1 ? tail : null;
	}
	const tail = parseBelowHundred(tokens, index);
	const first = tokens[index];
	if (!tail || (first?.cls === "unit" && first.value === 0)) {
		return { value: 0, next: index };
	}
	return tail;
}

/** One group: "a hundred", "hundred", "twelve hundred", "two hundred and five", "forty two". */
function parseGroup(tokens: Token[], index: number): Parsed | null {
	const first = tokens[index];
	if (!first) return null;
	if (first.cls === "a") {
		const after = tokens[index + 1];
		if (after?.cls === "scale") return { value: 1, next: index + 1 };
		if (after?.cls !== "hundred") return null;
		const tail = parseHundredTail(tokens, index + 2);
		return tail && { value: 100 + tail.value, next: tail.next };
	}
	if (first.cls === "scale") return { value: 1, next: index };
	if (first.cls === "hundred") {
		const tail = parseHundredTail(tokens, index + 1);
		return tail && { value: 100 + tail.value, next: tail.next };
	}
	const head = parseBelowHundred(tokens, index);
	if (!head) return null;
	if (tokens[head.next]?.cls === "hundred") {
		if (head.value < 1) return null;
		const tail = parseHundredTail(tokens, head.next + 1);
		return tail && { value: head.value * 100 + tail.value, next: tail.next };
	}
	return head;
}

/** Parse the whole token list as exactly one number, or null. */
function parseWholeNumber(tokens: Token[]): number | null {
	let index = 0;
	let total = 0;
	let previousScale = Number.POSITIVE_INFINITY;
	while (index < tokens.length) {
		const group = parseGroup(tokens, index);
		if (!group) return null;
		index = group.next;
		const scaleToken = tokens[index];
		if (scaleToken?.cls === "scale") {
			if (group.value > 999 || scaleToken.value >= previousScale) return null;
			total += group.value * scaleToken.value;
			previousScale = scaleToken.value;
			index++;
			if (tokens[index]?.cls === "and") index++;
			if (index >= tokens.length && tokens[index - 1]?.cls === "and")
				return null;
			continue;
		}
		if (index < tokens.length) return null;
		if (previousScale !== Number.POSITIVE_INFINITY && group.value > 999) {
			return null;
		}
		return total + group.value;
	}
	return total;
}

function tokenize(text: string): Token[] {
	const raw: { word: string; start: number; end: number }[] = [];
	for (const match of text.matchAll(/[A-Za-z]+/g)) {
		raw.push({
			word: match[0].toLowerCase(),
			start: match.index,
			end: match.index + match[0].length,
		});
	}
	const tokens: Token[] = [];
	for (const item of raw) {
		// Own keys only (review SCR-5): "constructor" is a word like any other, never Object's.
		const entry = Object.hasOwn(WORD_TABLE, item.word)
			? WORD_TABLE[item.word]
			: undefined;
		if (entry) {
			tokens.push({ ...item, ...entry });
		} else if (item.word === "a") {
			tokens.push({ ...item, cls: "a", value: 1 });
		} else if (item.word === "and") {
			tokens.push({ ...item, cls: "and", value: 0 });
		} else {
			tokens.push({ ...item, cls: "other", value: 0 });
		}
	}
	return tokens;
}

function isJoinedBy(text: string, left: Token, right: Token): boolean {
	return /^[\s-]+$/.test(text.slice(left.end, right.start));
}

/** Keep number words, "a" only before a scale word, "and" only between number words. */
function groupIntoRuns(text: string, tokens: Token[]): Token[][] {
	const runs: Token[][] = [];
	let current: Token[] = [];
	const flush = () => {
		if (current.length > 0) runs.push(current);
		current = [];
	};
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (!token) continue;
		const next = tokens[index + 1];
		const previous = current[current.length - 1];
		let keep = false;
		if (token.cls === "other") {
			keep = false;
		} else if (token.cls === "a") {
			keep =
				next !== undefined &&
				(next.cls === "hundred" || next.cls === "scale") &&
				isJoinedBy(text, token, next);
		} else if (token.cls === "and") {
			keep =
				previous !== undefined &&
				(previous.cls === "hundred" || previous.cls === "scale") &&
				isJoinedBy(text, previous, token) &&
				next !== undefined &&
				(next.cls === "unit" || next.cls === "teen" || next.cls === "tens") &&
				isJoinedBy(text, token, next);
		} else {
			keep = isNumberWord(token);
		}
		if (!keep) {
			flush();
			continue;
		}
		if (previous && !isJoinedBy(text, previous, token)) flush();
		current.push(token);
	}
	flush();
	return runs;
}

/** All spelled numbers in the text, in order. */
export function findSpelledNumbers(text: string): SpelledNumber[] {
	const found: SpelledNumber[] = [];
	for (const run of groupIntoRuns(text, tokenize(text))) {
		let index = 0;
		while (index < run.length) {
			let matched = false;
			for (let end = run.length; end > index; end--) {
				const piece = run.slice(index, end);
				const value = parseWholeNumber(piece);
				const first = piece[0];
				const last = piece[piece.length - 1];
				if (value !== null && first && last) {
					found.push({ value, start: first.start, end: last.end });
					index = end;
					matched = true;
					break;
				}
			}
			if (!matched) index++;
		}
	}
	return found;
}
