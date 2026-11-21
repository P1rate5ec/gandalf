/**
 * The shapes of the speech-rendering layer. A rendering is a list of segments; each segment
 * ties one span of the written source to the words said for it. A segment is the unit of
 * "heard": it was heard only when all of its spoken span was.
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
	/** Half-open span [sourceStart, sourceEnd) in the rendering's `text`. */
	readonly sourceStart: number;
	readonly sourceEnd: number;
}

export type NoteKind =
	/** 13 or more digits in a row (separators allowed): never regrouped, never put into words. */
	| "long_digit_run"
	/** A currency symbol that options do not resolve to a currency: the amount is left as written. */
	| "currency_symbol_unresolved"
	/** A currency code with no configured spoken name: the code was spelled. */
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
}
