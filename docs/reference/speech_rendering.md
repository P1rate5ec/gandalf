# Speech rendering (`src/domain/speech/`)

This is the reference note for `src/domain/speech/`. It lives in `docs/reference/` because the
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
// when playback stops:
const { prefix, segmentsHeard, complete } = sourcePrefixForWords(result, wordsHeard);
```

## The rule

**A token is rendered only on positive evidence of what it is. On doubt it is left as
written, with a note.** Leaving a thing as written is never a defect; saying it wrongly is.
"555-0142" alone may be a phone number, a part number or a range, so it stays "555-0142";
"Call 555-0142" is a phone number. "1:50" alone may be a scale; "at 1:50" is a time.

## Wiring precondition (SPR-4)

**The pricing helper must name the currency in every written amount it emits. Today
`formatMoneyForSpeech` writes both USD and CAD as a bare "$" ("$0.50"), and this layer cannot
tell them apart: it says the currency options map "$" to and raises a `currency_assumed`
note. Before a business that takes more than one dollar currency goes live, the helper must
write "USD $0.50" / "CAD $0.50" or "0.50 CAD" (or "$" must be left unmapped, so every bare "$"
amount is left as written).** This layer does not change `src/domain/pricing/`.

## What it guarantees

- **Deterministic.** The same text and options give the same result on every machine and
  Node version. Every spoken word comes from tables in this folder.
- **Total.** No string makes `renderForSpeech` throw for options from `resolveSpeechOptions`.
  An object that did not come from there is checked first (and may throw); the type
  `SpeechOptions` is branded so the compiler refuses one.
- **Exact mapping.** The segments' `spoken` joined is `spoken`; their source spans are ordered,
  gapless and cover `text`. An amount, a phone number, a date, a time, an email address or a
  code is ONE segment. Each segment carries `spokenContentEnd` (just after its last letter or
  digit) and `speakable`.
- **Linear work.** Card-like runs are found first in one pass; a renderer sees at most 128
  characters from where it is asked; a word that is not a token is skipped whole. The tests
  count the work on 96,000-character hostile inputs.
- **Money is exact.** An amount is read as two whole numbers (main unit, decimals), never
  through a binary fraction. More decimals than the currency has ("$5.000", "¥500.50") is
  left as written.
- **Nothing regional is assumed.** Which currency a symbol means, what a currency is called,
  whether "11/21" is November or the 21st month, where evening starts and whether "2026"
  alone is a year come only from options (see "Decide per business").
- **Card-like runs are never regrouped or said.** The pass in `card_grammar.ts` mirrors the
  redactor's own grammar (`src/domain/safety/redact_card_numbers.ts`) without its Luhn test:
  digit groups and digit words ("double five" included) on the redactor's normal form, joined
  by gaps of at most 24 characters of spaces, `. , / -` and its separator words; across a
  separator word both groups hold at most 6 digits; 13 or more digits in a chain make a run.
  The run is widened to whole words, copied exactly, marked `speakable: false` and noted
  `long_digit_run`. A property test ties the two: every string the redactor redacts, and
  every same-shape Luhn-invalid one, is left whole here. Finding card numbers remains the
  redactor's job; this layer only refuses to make one easier to say.
- **K-02 holds.** A run of letters in an email or web address that contains a charge or
  "free" word is spelled, never said as a word (the list is imported from
  `src/domain/contact/email.ts`).
- **Pauses are abstract.** `segments[].pieces` holds `{ kind: "pause", strength }`; `spoken`
  writes each as the neutral token from `options.pauseTokens` (also on `result.pauseTokens`).
  `toSsml` is one example serialiser and is not used by the core.

## What needs evidence, and what counts

| Token | Rendered when | Otherwise |
|---|---|---|
| `ddd-dddd` | a call, phone, number, tel, text or fax word earlier in the clause, or a written country or area code: a phone number. The second number larger and a unit, currency or plural noun after: a range ("500-1000 blocks"). | left, `left_alone` |
| `d:dd` | a meridiem (any case); at, by, from, until, before, after or around before it; a weekday or date beside it; a leading zero ("09:05"); "noon"/"midnight" after "12:00"; a list or range continuing from a time | left, `left_alone`; never after or before scale, ratio, score, mix, odds, slope, pitch |
| "5-9 PM" | never (one meridiem for two hours: "five to nine" is also a time) | left, `left_alone` |
| yearless `m/d` | dateOrder set, and on, until, starting, due or a weekday before it, and the end, a mark, at, from or a weekday after it | left, `left_alone` ("5/8 drywall", "1/2 up front") |
| a month-name date | the day exists | left, `invalid_value` |
| `1900`..`2099` alone | `bareYears: "year"`, or since, in, of or from before it (not before a plural noun) | a plain number |
| digits as an identifier | after call, dial, press, code, PIN, order, confirmation, reference, ticket, zip, postal, room or unit (and #), and not before a plural noun; 911, 119, 110, 999, 112, 811, 311 always | a plain number |
| amount + magnitude | "$1.5 million", "$5 thousand", "EUR 2 billion" | "grand", "k", "mil", "bn", plurals, ranges: left, `left_alone` |
| amount-first code | "1,249.50 EUR" with the code configured (a whole number before a word, "3 CAD drawings", is not money) | unconfigured code with decimals: left, `currency_name_missing` |

## What it deliberately leaves alone

Said as written, usually with a note in `result.notes`:

- a currency symbol options do not resolve, and lettered symbols that are not configured ("US$5");
- an amount whose currency has no configured name (`currency_name_missing`);
- amounts with a magnitude letter or slang ("$20k", "$5 grand"), "$1,000-2,000" and
  "$1–2 million" (one symbol, two numbers);
- numeric dates while `dateOrder` is `unspecified`; two-digit years; dates that do not exist;
- times with seconds, times that do not exist ("25:00", "13:00 PM"), ISO timestamps;
- a lone `6"` or `10'` with a straight quote (it may close a quotation), a bare "in" (read as
  inches only right after a feet measure: "12 ft 6 in"), "m", a fraction with no unit,
  "4'x8'", fractions with other denominators than 2, 3, 4, 8, 16, 32, 64;
- hyphenated numbers that are not a rising range before a word ("21-14", "8-5", "12-34-56"),
  version-like numbers ("1.2.3"), numbers glued to letters ("10k", "Room12");
- "St", "Dr", "Rd", "Ave", "Ln", "Ct" unless a house number and a street name stand before
  them, or (for "St" and "Dr") a name follows and none stands before; "est." unless a year
  follows; "No.", "Mr.", "Mrs.", "Ms."; a slash between words ("kitchen/bath"); any word
  inside an email address the server already spelled out ("info at qty dot com");
- weekday and month abbreviations with no date, time, range or list next to them ("Sat down");
- web addresses with a query, fragment or port, or longer than the scan window; dotted names
  that are not web addresses;
- words mixing letters and digits that are not codes ("abc123", "iPhone15", "COVID19"); codes
  such as "R-30" and "F-150" are said digit by digit ("R, three zero"), which is never wrong;
- a dash starting a list line ("-5 nails" after a line break) stays a dash;
- digits outside ASCII (full-width, other scripts): never read as numbers.

Known limits, not noted: a five-digit postal code without a zip or postal word is a plain
number; two phone numbers joined by "and", or by a single space, can make one card-like run and
are then left as written; "Jan 5" and "April 5" are always dates (only "May 5" asks for a sign
that it is one); "110 volts" is said "one one zero volts" (110 is an emergency number in some
countries).

## Decide per business

Every option, and what to ask the business before go-live:

- `currencies`: which currencies it quotes in, and how each is said ("TT dollars", "pence").
- `currencySymbols`: what a bare "$" (or "TT$", "J$", "£") means on its price lists; leave
  "$" unmapped if it takes more than one dollar currency (see the wiring precondition).
- `hundredsAnd`: "one hundred and five" (British, Caribbean) or "one hundred five".
- `clockStyle`: does staff say "two thirty in the afternoon" or "fourteen thirty"?
- `meridiemStyle`: "in the morning" or "A M"?
- `dayParts` (`morningFrom`, `eveningFrom`, `nightFrom`): from what hour is it "evening" and
  "at night" in their speech? (Default 1, 17, 21.)
- `dateOrder`: is "11/12" the 11th of December or November 12th in their messages?
- `bareYears`: in their texts, is "2026" alone usually a year or a quantity?
- `phoneGrouping`: how are local numbers grouped when read out (3-4, 3-3-4, 4-3-4)?
- `omitCountryCodes`: are callers local enough that "+1" is left unsaid?
- `zeroWord`: "zero" or "oh" in phone numbers and codes?
- `repeatedDigits`: does staff say "double five"?
- `spellEmailLocalPart`: spell the part of an email before the "@" letter by letter?
- `pauseTokens`: what the transport's engine needs inline for a short and a long pause.
- `locale`: only English exists.

## How a transport reports what was heard

The brain's `/spoken` report (see `src/http/brain/app.ts`) must be a word-prefix of the
WRITTEN text the brain emitted for the turn. The caller heard SPOKEN text. So:

1. For each sentence the brain emits, keep the whole `renderForSpeech` result, and send
   `result.spoken` (or a serialisation of `result.segments[].pieces`) to the speech engine.
2. When playback stops, use what the engine reports, rounded DOWN to what was certainly heard:
   - marks: `toSsml(result, { marks: true })` puts `<mark name="s<i>"/>` after each segment
     holding a letter or digit; for the last mark played, `sourcePrefixForSegments(result, i + 1)`;
   - word timings: `sourcePrefixForWords(result, wordsHeard)`, words as `spokenWords(result)`
     lists them (pause tokens are not words);
   - the heard text: `sourcePrefixForHeardText(result, heard)` (case, white space,
     punctuation and pause tokens ignored; a part-heard last word does not count);
   - characters of `spoken`: `sourcePrefixForLength(result, n)`.
3. Report `prefix`, after the full written text of every earlier sentence of the turn whose
   result was `complete`. Never report `spoken` text itself: "one thousand ..." is not a
   prefix of "$1,249.50" and the brain will answer 422 `spoken_not_a_prefix`.

Each returns `{ prefix, segmentsHeard, complete }`. A segment is heard when its last letter or
digit was; a trailing full stop or pause is not required ("10:30 a.m." is heard whole). The
prefix runs to the first unheard segment that holds a letter or digit, so a token heard in
part (half an amount, half a phone number) is not in it, and neither is anything after it: a
read-back cut short can never be confirmed. It never stops inside a word as the brain counts
words (runs between white space): "re-check" heard as "re" is reported as not heard. The
tests check that all 6,000 generated sentences heard in full come back whole, and that every
prefix is accepted by the brain's own `matchWordPrefix`.

A segment with `speakable: false` (a card-like run) is copied as written: a transport should
not send it to the engine at all, and should replace it with its own fallback.

The options, the wording choices and their reasons are documented on each option in
`options.ts` and at the top of each renderer file.
