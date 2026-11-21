import { abbreviationAt, symbolAt } from "./abbreviations.js";
import { codeAt, emailAt, urlAt } from "./contact_forms.js";
import {
	dayFirstDateAt,
	isoDateAt,
	monthFirstDateAt,
	numericDateAt,
	shortWeekdayAt,
} from "./dates.js";
import { joinerAt } from "./joiners.js";
import {
	feetInchesAt,
	fractionWithUnitAt,
	quantityWithUnitAt,
	sizeAt,
} from "./measurements.js";
import { moneyAt } from "./money.js";
import { hashNumberAt, numberAt, numberRangeAt, ordinalAt } from "./numbers.js";
import {
	DEFAULT_SPEECH_OPTIONS,
	isResolvedOptions,
	resolveSpeechOptions,
	type SpeechOptions,
	type SpeechOptionsInput,
} from "./options.js";
import {
	internationalPhoneAt,
	nationalPhoneAt,
	spacedDigitsAt,
} from "./phone.js";
import {
	type DigitRun,
	findLongDigitRuns,
	LONG_DIGIT_RUN,
} from "./protected_runs.js";
import {
	type Found,
	isAsciiDigit,
	isWordChar,
	own,
	type Renderer,
	type ScanContext,
	WINDOW,
	WINDOW_MARGIN,
	words,
} from "./scan_support.js";
import { timeAt } from "./times.js";
import type {
	Note,
	Piece,
	Segment,
	SegmentKind,
	SpeechRendering,
} from "./types.js";
import { contentLength } from "./word_keys.js";

/**
 * The scanner. It walks the text once, left to right. At the start of each word and at each
 * punctuation mark it asks the renderers for that kind of character, in a fixed order,
 * whether a token starts there; the first answer wins and the scan continues after it.
 * Everything else is copied as written, one segment per word and per run of spaces or marks.
 *
 * Linear by construction: runs that may be a card number are found first in one pass and
 * skipped whole; a renderer sees at most WINDOW characters; a word that is not a token is
 * skipped whole and never retried from its middle.
 */

/** In the order they are tried, by the kind of character a token starts with. */
const AT_DIGIT: readonly Renderer[] = [
	moneyAt,
	emailAt,
	feetInchesAt,
	fractionWithUnitAt,
	spacedDigitsAt,
	nationalPhoneAt,
	isoDateAt,
	numericDateAt,
	dayFirstDateAt,
	sizeAt,
	timeAt,
	quantityWithUnitAt,
	numberRangeAt,
	ordinalAt,
	codeAt,
	numberAt,
];
const AT_LETTER: readonly Renderer[] = [
	moneyAt,
	emailAt,
	urlAt,
	monthFirstDateAt,
	shortWeekdayAt,
	abbreviationAt,
	codeAt,
];
const AT_MINUS: readonly Renderer[] = [moneyAt, numberAt];
const AT_MARK: Readonly<Record<string, readonly Renderer[]>> = {
	"+": [internationalPhoneAt],
	"(": [nationalPhoneAt],
	"#": [hashNumberAt],
	"&": [symbolAt],
	"@": [symbolAt],
	"-": AT_MINUS,
	"−": AT_MINUS,
};
const MONEY_ONLY: readonly Renderer[] = [moneyAt];
const NONE_NOTES: readonly never[] = [];

const SPACE = 0;
const WORD = 1;
const MARK = 2;
type CharClass = typeof SPACE | typeof WORD | typeof MARK;

function classOf(char: string): CharClass {
	if (char === " " || char === "\n" || char === "\t" || char === "\r")
		return SPACE;
	return isWordChar(char) ? WORD : MARK;
}

function renderersFor(char: string, cls: CharClass): readonly Renderer[] {
	if (cls === WORD) {
		if (isAsciiDigit(char)) return AT_DIGIT;
		return char.charCodeAt(0) < 128 ? AT_LETTER : MONEY_ONLY;
	}
	return own(AT_MARK, char) ?? MONEY_ONLY;
}

/** The most digits a token holds with no letter between them ("x204" starts a new count). */
function longestDigitRun(text: string): number {
	let longest = 0;
	let count = 0;
	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		if (isAsciiDigit(char)) longest = Math.max(longest, ++count);
		else if (isWordChar(char)) count = 0;
	}
	return longest;
}

interface Builder {
	readonly segments: Segment[];
	readonly notes: Note[];
	readonly spokenParts: string[];
	spokenLength: number;
}

function push(
	builder: Builder,
	options: SpeechOptions,
	kind: SegmentKind,
	pieces: readonly Piece[],
	sourceStart: number,
	sourceEnd: number,
	speakable = true,
): void {
	let spoken = "";
	for (const piece of pieces)
		spoken +=
			piece.kind === "words" ? piece.text : options.pauseTokens[piece.strength];
	builder.segments.push({
		kind,
		spoken,
		pieces,
		spokenStart: builder.spokenLength,
		spokenEnd: builder.spokenLength + spoken.length,
		spokenContentEnd: builder.spokenLength + contentLength(spoken),
		sourceStart,
		sourceEnd,
		speakable,
	});
	builder.spokenParts.push(spoken);
	builder.spokenLength += spoken.length;
}

/**
 * The rendering and the count of work done (characters stepped over and renderer attempts).
 * @internal The counter is for the tests; nothing in src/ should depend on it.
 */
export function renderCounted(
	text: string,
	given: SpeechOptions = DEFAULT_SPEECH_OPTIONS,
): { result: SpeechRendering; operations: number } {
	// SPR-24: an object that did not come from resolveSpeechOptions is checked, not trusted.
	const options = isResolvedOptions(given)
		? given
		: resolveSpeechOptions(given as unknown as SpeechOptionsInput);
	const ctx: ScanContext = {
		text,
		options,
		symbols: Object.keys(options.currencySymbols).sort(
			(a, b) => b.length - a.length || (a < b ? -1 : 1),
		),
		lastKind: undefined,
		lastEnd: -1,
		lastTimeEnd: -1,
		lastDateEnd: -1,
		facts: {},
	};
	const builder: Builder = {
		segments: [],
		notes: [],
		spokenParts: [],
		spokenLength: 0,
	};
	const scan = findLongDigitRuns(text);
	let operations = scan.operations;
	if (scan.nonAscii !== undefined) builder.notes.push(scan.nonAscii);
	const emit = (
		kind: SegmentKind,
		pieces: readonly Piece[],
		start: number,
		end: number,
	) => {
		push(builder, options, kind, pieces, start, end);
		ctx.lastKind = kind;
		ctx.lastEnd = end;
		if (kind === "time") ctx.lastTimeEnd = end;
		if (kind === "date") ctx.lastDateEnd = end;
	};
	const leaveLongRun = (start: number, end: number) => {
		push(
			builder,
			options,
			"untouched",
			[words(text.slice(start, end))],
			start,
			end,
			false,
		);
		ctx.lastKind = "untouched";
		ctx.lastEnd = end;
		builder.notes.push({
			kind: "long_digit_run",
			sourceStart: start,
			sourceEnd: end,
			detail: `a run of ${LONG_DIGIT_RUN} or more digits (as the card redactor counts them) is left exactly as written`,
		});
	};

	let runIndex = 0;
	let index = 0;
	while (index < text.length) {
		const run: DigitRun | undefined = scan.runs[runIndex];
		if (run !== undefined && index === run.start) {
			leaveLongRun(run.start, run.end);
			index = run.end;
			runIndex++;
			continue;
		}
		const limit = run?.start ?? text.length;
		const char = text[index] ?? "";
		const cls = classOf(char);
		const wordStart = cls === WORD && !isWordChar(text[index - 1]);
		let found: Found | undefined;
		if (cls !== WORD || wordStart) {
			const window = text.slice(index, index + WINDOW);
			// A joining mark is tried first, and only right after a token.
			if (ctx.lastEnd === index && cls !== WORD) {
				operations++;
				found = joinerAt(ctx, index, window);
			}
			if (found === undefined && cls !== SPACE) {
				for (const renderer of renderersFor(char, cls)) {
					operations++;
					found = renderer(ctx, index, window);
					if (found !== undefined) break;
				}
			}
			if (found !== undefined) {
				const length = found.end - index;
				const cutOff =
					length > WINDOW - WINDOW_MARGIN && index + WINDOW < text.length;
				if (length <= 0 || found.end > limit || cutOff) found = undefined;
			}
		}
		if (found !== undefined) {
			if (longestDigitRun(text.slice(index, found.end)) >= LONG_DIGIT_RUN) {
				leaveLongRun(index, found.end);
			} else {
				emit(found.kind, found.pieces, index, found.end);
				for (const note of found.notes ?? NONE_NOTES)
					builder.notes.push({
						...note,
						sourceStart: index,
						sourceEnd: found.end,
					});
			}
			index = found.end;
			continue;
		}
		// Copied as written: a whole word, a whole run of spaces, or a single mark.
		let end = index + 1;
		if (cls !== MARK) {
			while (end < limit && classOf(text[end] ?? "") === cls) end++;
		}
		operations += end - index;
		const copied = [words(text.slice(index, end))];
		// Spaces do not count as "the last token": a joining mark may follow them.
		if (cls === SPACE) push(builder, options, "text", copied, index, end);
		else emit("text", copied, index, end);
		index = end;
	}
	return {
		result: {
			text,
			spoken: builder.spokenParts.join(""),
			segments: builder.segments,
			notes: builder.notes,
			pauseTokens: options.pauseTokens,
		},
		operations,
	};
}

/**
 * Turns one sentence of written text into the words to say. Pure and total: the same text
 * and options always give the same result, and no string makes it throw (for options from
 * `resolveSpeechOptions`; any other object is checked first and may throw). A pattern it does
 * not know is said as written.
 */
export function renderForSpeech(
	text: string,
	options: SpeechOptions = DEFAULT_SPEECH_OPTIONS,
): SpeechRendering {
	return renderCounted(text, options).result;
}
