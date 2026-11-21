/**
 * The speech-rendering layer: one sentence of written text in ("$1,249.50", "10:30 AM"), the
 * words a receptionist would say out, with an exact map back to the written text.
 *
 * Pure and deterministic: no clock, no I/O, no vendor format. The audited text, the guards
 * and the transcript keep the written form; only a voice transport calls this, at its edge.
 *
 *   const options = resolveSpeechOptions(config);   // once; throws on a bad object
 *   const result = renderForSpeech(text, options);  // per sentence; never throws
 *   // send result.spoken to the speech engine; when playback stops, report
 *   // sourcePrefixForLength(result, charactersHeard) to the brain's /spoken, never `spoken`.
 *
 * A token (an amount, a phone number, a date, a code) is one segment: it is heard whole or
 * not at all. Nothing is guessed: currency names, what "$" means and the order of "11/21"
 * come from options, and the defaults leave such forms as written with a note. A run of 13
 * or more digits is never regrouped or put into words.
 *
 * The full note (guarantees, what is left alone, the transport's duty) is
 * tests/unit/speech/README.md; it cannot live in this folder because the import-boundary
 * check allows only TypeScript under src/.
 */
export {
	DEFAULT_SPEECH_OPTIONS,
	EXAMPLE_CURRENCIES,
	resolveSpeechOptions,
	type SpeechOptions,
	type SpeechOptionsInput,
	speechOptionsSchema,
} from "./options.js";
export { renderForSpeech } from "./render.js";
export { sourcePrefixFor, sourcePrefixForLength } from "./source_prefix.js";
export { toSsml } from "./ssml.js";
export type {
	Note,
	NoteKind,
	PauseStrength,
	Piece,
	Segment,
	SegmentKind,
	SpeechRendering,
} from "./types.js";
