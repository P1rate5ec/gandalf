# Speech rendering (`src/domain/speech/`)

This note belongs to `src/domain/speech/`. It sits here, next to the tests, because the
import-boundary check refuses any file under `src/` that is not TypeScript (`src-file-type`).

The server writes its sentences in written form ("$1,249.50", "10:30 AM", "8 7 6, 5 5 5").
This layer turns one sentence into the words a receptionist would say, and keeps an exact
map back to the written text. It is pure: no clock, no I/O, no vendor format, no package
beyond `zod` for the options. The audited text, the spoken-claims guard and the transcript
keep using the written form; only a voice transport calls this, at its edge.

```ts
const options = resolveSpeechOptions(fromBusinessConfig); // once, at start-up; throws on a bad object
const result = renderForSpeech(text, options); // per sentence; never throws
// result.spoken    what to send to the speech engine
// result.segments  spoken span <-> source span, one per token, word, space run or mark
// result.notes     what was left as written, and why
```

## What it guarantees

- **Deterministic.** The same text and options give the same result on every machine and
  Node version. Every spoken word comes from tables in this folder.
- **Total.** No string makes `renderForSpeech` throw. A pattern it does not know is said as
  written.
- **Exact mapping.** The segments' `spoken` joined is `spoken`; their source spans are ordered,
  gapless and cover `text`. An amount, a phone number, a date, a time, an email address or a
  code is ONE segment.
- **Linear work.** Runs of 13 or more digits are found first in one pass; a renderer sees at
  most 128 characters from where it is asked; a word that is not a token is skipped whole.
  The tests count the work on 96,000-character hostile inputs.
- **Money is exact.** An amount is read as two whole numbers (main unit, decimals), never
  through a binary fraction.
- **Nothing is guessed.** Which currency a symbol means, what a currency is called, and
  whether "11/21" is November or the 21st month come only from options. With the defaults a
  "$" amount and a numeric date are left as written and noted.
- **13 or more digits are never regrouped.** Such a run (single separators and invisible
  characters allowed, digits of any script counted) is copied exactly and noted
  `long_digit_run`. A token that would hold 13 or more digits with no letter between them is
  refused the same way. Finding card numbers remains the job of
  `src/domain/safety/redact_card_numbers.ts`; this layer only refuses to make one easier to say.
- **K-02 holds.** A run of letters in an email or web address that contains a charge or
  "free" word is spelled, never said as a word (the list is imported from
  `src/domain/contact/email.ts`).
- **Pauses are abstract.** `segments[].pieces` holds `{ kind: "pause", strength }`; `spoken`
  writes each as the neutral token from `options.pauseTokens`. `toSsml` is one example
  serialiser and is not used by the core.

## What it deliberately leaves alone

Said as written, usually with a note in `result.notes`:

- a currency symbol options do not resolve, and lettered symbols that are not configured ("US$5");
- amounts with a magnitude letter ("$20k"), and "$1,000-2,000" (one symbol, two numbers);
- numeric dates while `dateOrder` is `unspecified`; with an order, a date without a year
  unless "on", "until", "starting", "due" or a weekday announces it ("1/2" is also a half);
  two-digit years; dates that do not exist;
- times with seconds, times that do not exist ("25:00", "13:00 PM"), ISO timestamps;
- a lone `6"` or `10'` with a straight quote (it may close a quotation), a bare "in", "m",
  a fraction with no unit, "4'x8'", fractions with other denominators than 2, 3, 4, 8, 16, 32, 64;
- hyphenated numbers that are not a rising range before a word ("21-14", "8-5", "12-34-56"),
  version-like numbers ("1.2.3"), numbers glued to letters ("10k", "Room12");
- "St", "Dr", "Rd", "Ave", "Ln", "Ct" unless a house number and a street name stand before
  them, or (for "St" and "Dr") a name follows and none stands before; "est." unless a year
  follows; "No.", "Mr.", "Mrs.", "Ms."; a slash between words ("kitchen/bath");
- weekday and month abbreviations with no date, time, range or list next to them ("Sat down");
- web addresses with a query, fragment or port; dotted names that are not web addresses;
- words mixing letters and digits that are not codes ("abc123", "iPhone15", "COVID19");
- digits outside ASCII (full-width, other scripts): never read as numbers;
- international numbers of 13 to 15 digits (see the 13-digit rule above).

Known limits, not noted: a year standing alone is a plain number ("in 2026" is "two thousand
twenty-six"); a five-digit postal code is a plain number; two digit-bearing tokens a single
space apart count as one run of digits, so two phone numbers written side by side are left as
written; "Jan 5" and "April 5" are always dates (only "May 5" asks for a sign that it is one).

## How a transport must use `sourcePrefixFor`

The brain's `/spoken` report (see `src/http/brain/app.ts`) must be a word-prefix of the
WRITTEN text the brain emitted for the turn. The caller heard SPOKEN text. So:

1. For each sentence the brain emits, keep the whole `renderForSpeech` result, and send
   `result.spoken` (or a serialisation of `result.segments[].pieces`) to the speech engine.
2. When playback stops, find how many characters of `result.spoken` were played in full (from
   the engine's word timings; round DOWN to what was certainly heard). If the transport sent
   its own serialisation, count in `spoken` characters, not in the serialised ones.
3. Report `sourcePrefixForLength(result, heardCharacters)` (or `sourcePrefixFor(result,
   heardSpokenText)`), prefixed by the full written text of every earlier sentence of the turn
   that was played to its end. Never report `spoken` text itself: "one thousand ..." is not a
   prefix of "$1,249.50" and the brain will answer 422 `spoken_not_a_prefix`.

What comes back is the written text of every segment heard in full, in order. A token heard
in part (half an amount, half a phone number) is not in it, and neither is anything after
it, so a read-back that was cut short can never be confirmed. The prefix also never stops
inside a word as the brain counts words (runs between white space): "re-check" heard as
"re" is reported as not heard. `sourcePrefixFor(result, result.spoken)` is the whole text.

The options, the wording choices and their reasons are documented on each option in
`options.ts` and at the top of each renderer file.
