/**
 * The speech-rendering layer: one sentence of written text in ("$1,249.50", "10:30 AM"), the
 * words a receptionist would say out, with an exact map back to the written text.
 *
 * Pure and deterministic: no clock, no I/O, no vendor format. The audited text, the guards
 * and the transcript keep the written form; only a voice transport calls this, at its edge.
 *
 *   const options = resolveSpeechOptions(config);   // once; throws on a bad object
 *   const result = renderForSpeech(text, options);  // per sentence; never throws
 *   // send result.spoken (or a serialisation of the pieces) to the speech engine; when
 *   // playback stops, report sourcePrefixForWords(result, wordsHeard).prefix (or the
 *   // ...ForSegments / ...ForHeardText / ...ForLength form) to the brain's /spoken.
 *
 * A token (an amount, a phone number, a date, a code) is one segment: it is heard whole or
 * not at all. A token is rendered only on positive evidence of what it is; on doubt it is
 * left as written with a note. Currency names, what "$" means and the order of "11/21" come
 * from options. A run the card redactor would count as 13 or more digits is never regrouped
 * or put into words, and is marked not speakable.
 *
 * The full note (guarantees, what is left alone, what to decide per business, the
 * transport's duty) is docs/reference/speech_rendering.md; it cannot live in this folder
 * because the import-boundary check allows only TypeScript under src/.
 */
export {
	DEFAULT_PHONE_GROUPING,
	DEFAULT_SPEECH_OPTIONS,
	EXAMPLE_CURRENCIES,
	resolveSpeechOptions,
	type SpeechOptions,
	type SpeechOptionsInput,
	speechOptionsSchema,
} from "./options.js";
export { renderForSpeech } from "./render.js";
export {
	sourcePrefixForHeardText,
	sourcePrefixForLength,
	sourcePrefixForSegments,
	sourcePrefixForWords,
	spokenWords,
} from "./source_prefix.js";
export { toSsml } from "./ssml.js";
export type {
	HeardPrefix,
	Note,
	NoteKind,
	PauseStrength,
	Piece,
	Segment,
	SegmentKind,
	SpeechRendering,
	SpokenWord,
} from "./types.js";
