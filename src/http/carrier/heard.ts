import type { SpokenReport } from "./brain.js";

/**
 * What the caller heard of a turn, as the brain's /spoken wants it: a word-prefix of the words
 * the brain emitted. The carrier says only what was being spoken when the caller broke in, which
 * may be the turn from its start or one later sentence of it. When in doubt, less was heard:
 * a read-back can then not be confirmed, and is said again.
 */

interface Word {
	readonly key: string;
	/** Where the word ends in the text. */
	readonly end: number;
}

function wordsOf(text: string): Word[] {
	const words: Word[] = [];
	for (const match of text.matchAll(/\S+/gu)) {
		const key = match[0]
			.normalize("NFKC")
			.toLowerCase()
			.replace(/[^\p{L}\p{N}]/gu, "");
		if (key !== "") words.push({ key, end: match.index + match[0].length });
	}
	return words;
}

function runAt(
	emitted: readonly Word[],
	heard: readonly Word[],
	from: number,
): boolean {
	return heard.every((word, i) => emitted[from + i]?.key === word.key);
}

/** The prefix of `emitted` up to the end of what was `heard`; "" when it cannot be placed. */
export function heardPrefix(emitted: string, heard: string): string {
	const all = wordsOf(emitted);
	const said = wordsOf(heard);
	// The last word may have been cut off half spoken: tried with it, then without.
	for (const run of [said, said.slice(0, -1)]) {
		if (run.length === 0) return "";
		for (let from = 0; from + run.length <= all.length; from++)
			if (runAt(all, run, from)) {
				const last = all[from + run.length - 1];
				return last === undefined ? "" : emitted.slice(0, last.end);
			}
	}
	return "";
}

export const wordCount = (text: string): number => wordsOf(text).length;

/** No voice speaks faster than this: a reply answered sooner was not heard to its end. */
export const FASTEST_MS_PER_WORD = 150;
/** An ordinary pace, with a margin, for waiting until a reply has been played. */
const ORDINARY_MS_PER_WORD = 420;
const PLAY_MARGIN_MS = 700;

export const leastPlayMs = (text: string): number =>
	wordCount(text) * FASTEST_MS_PER_WORD;
export const likelyPlayMs = (text: string): number =>
	wordCount(text) * ORDINARY_MS_PER_WORD + PLAY_MARGIN_MS;

/** One of the brain's turns as it goes out. */
export interface Turn {
	id: string | null;
	text: string;
	/** When the last words of the finished turn were sent; null while it is being produced. */
	completed_at: number | null;
	last_sent_at: number;
	/** What the carrier named as heard when the caller broke in. */
	heard: string | null;
}

/** How much longer a turn is likely to be playing. */
export const playingMs = (turn: Turn | undefined, now: number): number =>
	turn === undefined || turn.heard !== null
		? 0
		: Math.max(0, turn.last_sent_at + likelyPlayMs(turn.text) - now);

/** What to report of a turn for something the caller did at `at`. */
export function reportOf(
	turn: Turn | undefined,
	at: number,
): SpokenReport | undefined {
	if (turn?.id == null || turn.text === "") return undefined;
	const turn_id = turn.id;
	if (turn.heard !== null)
		return { turn_id, text: turn.heard, was_interrupted: true };
	const heard =
		turn.completed_at !== null &&
		at >= turn.completed_at &&
		at - turn.last_sent_at >= leastPlayMs(turn.text);
	return heard
		? { turn_id, text: turn.text, was_interrupted: false }
		: { turn_id, text: "", was_interrupted: true };
}
