/**
 * The shapes of the speech-rendering layer. A rendering is a list of segments; each segment
 * ties one span of the written source to the words said for it. A segment is the unit of
 * "heard": it was heard when its last letter or digit was (trailing punctuation and pause
 * tokens are not required).
 */

/** How long a pause is, without saying how any speech engine marks it. */
export type PauseStrength = "short" | "long";

/** One piece of a segment's speech: words, or an abstract pause between words. */
export type Piece =
	| { readonly kind: "words"; readonly text: string }
	| { readonly kind: "pause"; readonly strength: PauseStrength };

export type SegmentKind =
	/** Words, spaces and punctuation said as written. */
	| "text"
	| "money"
	| "number"
	| "measurement"
	| "time"
	| "date"
	| "phone"
	/** A string of digits said one by one (not known to be a phone number). */
	| "digits"
	| "email"
	| "url"
	| "code"
	| "abbreviation"
	| "symbol"
	/** Recognised but deliberately left as written; a note says why. */
	| "untouched";

export interface Segment {
	readonly kind: SegmentKind;
	/** The words for this span, with any pause already written as the configured inline token. */
	readonly spoken: string;
	/** The same speech as abstract pieces, for a serialiser that marks pauses its own way. */
	readonly pieces: readonly Piece[];
	/** Half-open span [spokenStart, spokenEnd) in the rendering's `spoken`. */
	readonly spokenStart: number;
	readonly spokenEnd: number;
	/**
	 * Just after the segment's last letter or digit in `spoken` (as the brain keys words:
	 * after NFKC). Equal to `spokenStart` when the segment holds none (a space, a mark).
	 */
	readonly spokenContentEnd: number;
	/** Half-open span [sourceStart, sourceEnd) in the rendering's `text`. */
	readonly sourceStart: number;
	readonly sourceEnd: number;
	/**
	 * False for a run left as written because it may be a payment-card number (note
	 * `long_digit_run`). Its text is the source exactly; a transport must not hand it to an
	 * engine's own text normaliser to read out (see docs/reference/speech_rendering.md).
	 */
	readonly speakable: boolean;
}

export type NoteKind =
	/** A run the card redactor's grammar counts as 13 or more digits: never regrouped, never put into words. */
	| "long_digit_run"
	/** A currency symbol that options do not resolve to a currency: the amount is left as written. */
	| "currency_symbol_unresolved"
	/**
	 * A bare "$" was said as the currency options give it; the text did not name the currency.
	 * The amount is spoken; the note says the currency came from configuration (SPR-4).
	 */
	| "currency_assumed"
	/** A currency code with no configured spoken name: the amount is left as written. */
	| "currency_name_missing"
	/** A numeric date while options do not state the day-month order. */
	| "ambiguous_date"
	/** An abbreviation whose meaning its position does not decide. */
	| "ambiguous_abbreviation"
	/** Looks like a time or date but is not a real one. */
	| "invalid_value"
	/** Digits outside ASCII (full-width, other scripts): never read as numbers. */
	| "non_ascii_digits"
	/** A recognised form this layer does not put into words. */
	| "left_alone";

export interface Note {
	readonly kind: NoteKind;
	readonly sourceStart: number;
	readonly sourceEnd: number;
	readonly detail: string;
}

export interface SpeechRendering {
	/** The written text that was rendered. */
	readonly text: string;
	/** What to say. Always the concatenation of the segments' `spoken`. */
	readonly spoken: string;
	/** Ordered, gapless and non-overlapping in both the source and the spoken text. */
	readonly segments: readonly Segment[];
	readonly notes: readonly Note[];
	/** The inline text `spoken` holds for each abstract pause (from options). */
	readonly pauseTokens: Readonly<Record<PauseStrength, string>>;
}

/** What a transport's report of playback gives back (see source_prefix.ts). */
export interface HeardPrefix {
	/** The written text to report to the brain's /spoken: a word-prefix of `text`. */
	readonly prefix: string;
	/** How many leading segments lie wholly inside `prefix`. */
	readonly segmentsHeard: number;
	/** True when every segment holding a letter or digit was heard; `prefix` is then `text`. */
	readonly complete: boolean;
}

/** One spoken word, as word timings would report it (pause tokens produce none). */
export interface SpokenWord {
	/** The word as it stands in `spoken`. */
	readonly text: string;
	/** As the brain keys words: NFKC, lower case, letters and digits only (never empty). */
	readonly key: string;
	/** The segment holding the word's last letter or digit. */
	readonly segment: number;
	/** Just after the word's last letter or digit, in `spoken`. */
	readonly spokenEnd: number;
}
