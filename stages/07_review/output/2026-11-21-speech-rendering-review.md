# Review: the speech-rendering layer (`src/domain/speech/`), commit `9fb71dc` on `lane/speech`

Date: 2026-11-21. Reviewer: independent (wrote none of the code). Lane untouched; all probes ran on
two real copies of the commit (`git archive 9fb71dc`), `node_modules` symlinked from the lane:

- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/spr-review-lzhvq4Zt/` (probes in `_probes/`, mutation runs)
- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/spr-review-b-Ip1GVA5u/` (second copy, used while mutations were running)

## Verdict: NOT APPROVED

The core is good: the number, money, time, date and phone tables survived every differential
oracle I built (about 8 million checks, zero wrong words in the forms the module claims to
render), the mapping is structurally exact at 628,655 cuts, nothing throws, and the work is
linear. It is not approved because of what happens at the edges of recognition, where the module
breaks its own two headline rules:

1. "Nothing is guessed" is false in four places that produce wrong words for an amount or a
   quantity (SPR-1, SPR-2) or misread a fraction, a ratio or a code (SPR-6, SPR-7, SPR-8).
2. "A run of 13 or more digits is never made easier to say" is false for 18 written shapes that
   the card redactor does redact (SPR-3).

Two further items block wiring it into a call even though they are not bugs inside the commit:
the bare `$` the pricing helper prints for both USD and CAD (SPR-4), and the heard-prefix API,
which only works for a transport that counts characters of `spoken` (SPR-5).

Gates: `biome check` on the module and its tests clean; `tsc --noEmit` clean; `tests/unit/speech`
11 files, 703 tests pass; `pnpm boundaries` reports `import boundaries: ok` when run read-only in
the lane (in a copy with a symlinked `node_modules` it reports 639 `package-untrusted` violations,
an artefact of the symlink, not of the code).

## Findings

Severity: High = a caller can hear a wrong amount, quantity, currency or card-like number, or the
module's stated safety rule is broken. Medium = misleading or garbled words, or a read-back that
cannot be confirmed. Low = awkward, cosmetic, or test and maintenance debt.

### High

**SPR-1. An amount followed by a magnitude word is spoken as a different amount.**
`moneyAt` ends the amount at the digits and the next word is copied as text.
- `"$1.5 million"` -> `"one dollar and fifty cents million"`
- `"$5 thousand"` -> `"five dollars thousand"`, `"$2 billion"` -> `"two dollars billion"`, `"$5 grand"` -> `"five dollars grand"`
- The doc says `"$20k"` is left alone; the spaced form is not.
Fix: in `moneyAt`, after the amount, if `/^ ?(hundred|thousand|million|billion|trillion|grand|mil|k|m|b|bn)\b/i`
follows, return `untouched(..., "left_alone", "an amount with a magnitude word")` covering the word
(or render it properly: "one point five million dollars"). Add tests for each word.

**SPR-2. A hyphenated range of 3 and 4 digits is spoken as a seven-digit phone number.**
`nationalPhoneAt` (`LOCAL = /^(\d{3})-(\d{4})/`) runs before `numberRangeAt` and its exclusion list
(`NOT_A_PHONE_AFTER`) is a short list of units.
- `"We laid 500-1000 blocks."` -> `"We laid five zero zero, one zero zero zero blocks."`
- `"It costs 150-2000 TTD."` -> `"It costs one five zero, two zero zero zero TTD."` (a price range)
- `"About 100-2000 people came."` -> `"About one zero zero, two zero zero zero people came."`
Fix: invert the rule. Seven digits written `ddd-dddd` are a phone number only with positive
evidence (a word such as call, phone, number, tel, at, fax, text within the preceding 24
characters, or an extension after it, or the second group starting with 0). Otherwise, when
low < high and a word follows, it is a range; otherwise leave it as written with a note.

**SPR-3. Card-like digit runs that the redactor redacts are rendered into fluent words.**
`findLongDigitRuns` allows one separator from a fixed set between digits; `redact_card_numbers.ts`
allows any run of `[\s.,/-]` and the separator words, and digit words. I generated 400 Luhn-valid
numbers (13 to 19 digits) in each of 53 shapes, with default and configured options (42,400
renders). In 18 shapes the redactor redacts the text and this layer puts the digits into words:

| Shape | Example | Spoken |
|---|---|---|
| comma and space | `2324, 0823, 8076, 1083` | `two thousand three hundred twenty-four, zero eight two three, eight thousand seventy-six, one thousand eighty-three` |
| space dash space | `2817 - 1837 - 0117 - 6482` | all four groups in words |
| two or three spaces | `2425  7108  7223  7372` | all four groups in words |
| line break, CRLF | `5046\n4260\n1208\n0661` | all four groups in words |
| full stop and space | `2180. 5102. 8167. 5070` | all four groups in words |
| `and`, `dash`, `then`, `, and` | `7466 and 9553 and 2083 and 7922` | all four groups in words |
| single digits two spaces apart | `6  5  2  3 ...` | `six  five  two  three ...` |
| digit words mixed with digits | `7366 5446 7768 nine seven zero five` | the three digit groups in words |
| phone then a number | `(528) 381-0397, 814244` | phone digits, then a cardinal |

Redaction runs upstream, so this needs two failures to reach a caller; the requirement here is
defence in depth and the module's own doc claims it. Also untested: the two guards that protect a
run (`found.end > limit`, and the 13-digit check on a found token) survive mutation (M28, M30).
Fix: build the protected-run pass on the redactor's own grammar. Export the group and gap rules
from `src/domain/safety/redact_card_numbers.ts` (groups: digit runs and digit words with
double/triple; gap: `GROUP_GAP`, at most 24 characters, word gaps only between groups of at most
6 digits), and protect every run of groups holding 13 or more digits, without the Luhn test.
Then add a property test: for every shape, `redactCardNumbers(text).redactions > 0` implies the
rendering is noted `long_digit_run` and no digit of the run is put into words.

**SPR-4. The currency a caller hears for a `$` amount is decided by configuration, not by the quote (pre-wiring blocker).**
`formatMoneyForSpeech` prints both USD and CAD as a bare `$` (EX-3). The layer resolves `$` from
`currencySymbols`. With a Caribbean configuration `{ "$": "TTD" }`:
- `formatMoneyForSpeech(124950, "USD")` = `"$1,249.50"` -> `"one thousand two hundred and forty-nine TT dollars and fifty cents"` (a US-dollar quote spoken as TT dollars, a factor of about 6.8)
- `formatMoneyForSpeech(124950, "TTD")` = `"1,249.50 TTD"` -> correct.
`server_forms.test.ts` pins the collision as correct: its "cents only" row is a CAD amount spoken
with the USD name.
Fix (before wiring, outside this module): make `formatMoneyForSpeech` always name the currency
(`"1,249.50 USD"`, or `"$1,249.50 USD"`, which this layer already reads correctly), and add a
start-up check that every currency the price list uses has a `currencies` entry. Inside this
module: document in `options.ts` that a `currencySymbols` entry is a claim about every `$` the
server emits.

### Medium

**SPR-5. The heard-prefix functions only work for a transport that counts characters of `spoken` (design).**
`sourcePrefixFor` compares character by character. What an engine's word timings give back (the
words, without the pause tokens, single spaces) stops agreeing at the first pause token:
- `"I have 876-555-0142. Is that right?"`, heard `"I have eight seven six five five five zero one four two. Is that right?"` -> `"I have "`
- heard text in lower case -> `""`; one doubled space -> the prefix stops there.
- Over 6,000 generated sentences, the whole spoken sentence with pause tokens removed recovered the full text in 809 (13%), and 19% of the characters.
The result is fail-closed (under-report), but a read-back that holds a phone number could never be
confirmed. See "The heard-prefix API a transport needs" below.

**SPR-6. A token that takes the sentence's full stop is reported unheard when only the full stop is missing.**
`"10:30 a.m."`, `"8 ft."`, `"approx."`, `"Tues."`, `"12 Main St."` and `"5 lbs."` at the end of a
sentence are one segment whose spoken text ends in `.`. A count that stops at the last word:
- `"Your appointment is Tuesday at 10:30 a.m."` heard without the final `.` -> `"Your appointment is Tuesday at "` (5 of 7 words; the time is dropped)
- `"Your total is $5.00."` heard without the final `.` -> `"Your total is $5.00"` (correct, because here the stop is its own segment)
A fully heard read-back is reported as not fully heard. Fix: in `sourcePrefixForLength`, a segment
counts as heard when `heardLength` reaches the end of its last letter or digit (precompute
`spokenContentEnd` per segment), not `spokenEnd`.

**SPR-7. Dates that do not exist are spoken fluently when written with a month name; the doc says they are left alone.**
The numeric and ISO forms are refused with `invalid_value` (368 impossible inputs checked). The
month-name forms fall through to the number renderers, with no note:
- `"on February 30th"` -> `"on February thirtieth"` (word for word what a real date sounds like)
- `"June 31st"` -> `"June thirty-first"`; `"February 29, 2027"` -> `"February twenty-nine, two thousand twenty-seven"`
- `"29 February 2027"` -> `"twenty-nine February twenty twenty-seven"`
Fix: when `MONTH_FIRST` or `DAY_FIRST` matches and `isRealDay` fails, return
`untouched(..., "invalid_value", "not a calendar date")` over the whole match instead of `undefined`.

**SPR-8. With a date order configured, a fraction after "on", "due", "until" or "starting" is spoken as a date.**
- `"Hang it on 5/8 drywall."` -> `"Hang it on May eighth drywall."`
- `"Lay it on 3/4 plywood."` -> `"Lay it on March fourth plywood."`
- `"The deposit is due 1/2 up front."` -> `"The deposit is due January second up front."`
Fix: a yearless numeric date also needs what follows to allow a date (end of text, punctuation,
`at`, `from`, a weekday), and must be refused when a noun follows; or drop yearless numeric dates.

**SPR-9. Short numbers that are identifiers are spoken as quantities.**
- `"If you are in danger, hang up and call 911 now."` -> `"... call nine hundred eleven now."` (119, 110, 999, 811 the same; the emergency script is business-configurable text)
- `"Your code is 123456."` -> `"one hundred twenty-three thousand four hundred fifty-six"`; `"Your code is 4821."`, `"confirmation number 48213"`, `"zip 33101"`, `"Ship to 90210."` likewise
- `"#48213"` and `"0042"` are already digit by digit, so the behaviour is inconsistent.
Fix: say digits one by one when the number follows call, dial, text, press (three digits or more),
code, PIN, number, order, confirmation, reference, ticket, zip, postal code; keep the cardinal
otherwise. Document the rule.

**SPR-10. A phone number written with a space and a hyphen is half a cardinal.**
- `"868 555-0199"` -> `"eight hundred sixty-eight five five five, zero one nine nine"`
- `"555 0199"` -> `"five hundred fifty-five zero one nine nine"`
The digits are right, the area code is said as a quantity and is a separate segment (so the
number can be reported half heard). Fix: add `^(\d{3}) (\d{3})-(\d{4})` to `NATIONAL`.

**SPR-11. "the 17th of November" is spoken with the article twice.**
- `"on the 17th of November"` -> `"on the the seventeenth of November"`
Fix: in `dayFirstDateAt`, omit the leading "the " when the source already has `the ` before `at`.

**SPR-12. `"$5.000"` is spoken "five dollars".** Three zero decimals may be a thousands group
(`5.000` = five thousand in much of the world); `"$5.999"` is said "five point nine nine nine
dollars", so the zeros case silently drops information. Fix: when `decimals.length > minorDigits`,
leave the amount as written with a note, zeros or not.

**SPR-13. An abbreviation is expanded inside an email address the server has already spelled.**
`formatEmailForSpeech` says an all-letter domain label as a word; `abbreviationAt` then expands it:
- `"info at qty dot com"` -> `"info at quantity dot com"`; `"j o e at appt dot co"` -> `"... appointment dot co"`
A read-back of a wrong address. Fix: `abbreviationAt` returns `undefined` when ` dot ` follows or
`at ` or `dot ` precedes.

**SPR-14. A recognised ISO code after a number is money even when it is not.**
- `"We need 3 CAD drawings."` -> `"We need three Canadian dollars drawings."`
- `"Use 12 AWG wire."` -> segment kind `money`, `"twelve A W G wire"`, note `currency_name_missing` (AWG is wire gauge on a building site)
Fix: an amount-first code is money only when the code is in `options.currencies`; drop the
built-in `RECOGNISED_CODES` list for the amount-first form (keep it for `$5.00 TTD`).

**SPR-15. Any `d:dd` is a time.** `"A 1:50 scale drawing."` -> `"A one fifty scale drawing."`;
`"The score was 21:14."` -> `"... nine fourteen at night."`. Fix: refuse a time with no AM/PM when
the next word is scale, ratio, mix, slope, pitch, or the previous word is ratio, scale, score, mix;
and leave an unmarked time of hour 13 to 23 without a day part unless "at", "by", "from", "until"
or a weekday precedes it.

### Low

- **SPR-16.** Wrong plural: `"2x6s"` -> `"two by sixs"`. `"40 lb bag"` -> `"forty pounds bag"`, `"5 gal bucket"` -> `"five gallons bucket"` (a measure before a noun should be singular, as the hyphenated form already is).
- **SPR-17.** Codes are always digit by digit: `"R-30 insulation"` -> `"R, three zero insulation"`, `"F-150"` -> `"F, one five zero"`, `"I-95"`, `"120V"` -> `"one two zero V"`. Never wrong, but not how a builder says R-30. `"2x4x8x10"` -> `"two X four X eight X one zero"`.
- **SPR-18.** `"5–9 PM"` -> `"five to nine at night"`, which is also how 8:55 PM is said. `"5-9 PM"` -> `"five to nine PM"`.
- **SPR-19.** Mixed-case meridiem is not read: `"10:30 Am"` -> `"ten thirty Am"`.
- **SPR-20.** `"09:05"` gets a day part, `"10:05"` does not (only a leading zero marks 24-hour writing). Documented, but a caller hears two styles in one list of slots written `09:30, 10:30`.
- **SPR-21.** The 13-digit rule swallows neighbours: `"You paid $1,249.50 11/21/2026."` and `"876-555-0142 876-555-0199"` are left wholly as written (documented), and any amount of ten billion or more with cents. Then the speech engine's own normaliser decides what is said; the transport must know that `untouched` segments are not safe to hand over raw. Recommend a `speakable: false` flag on such segments, or a neutral spoken fallback.
- **SPR-22.** With default options, `"1,249.50 EUR"` -> `"one thousand two hundred forty-nine point five zero E U R"` and `"USD 5.00"` -> `"five U S D"`: a code with no configured name is rendered, not left as written. Correct value, but the doc's "the defaults leave such forms as written" is only true of symbols. `$` amounts are left whole with a note, as claimed (25 forms checked; nothing half-renders).
- **SPR-23.** `currencySymbols` keys accept letters and marks: `{ R: "ZAR" }` makes `"R-30 insulation"` -> `"minus thirty rand insulation"`, `{ a: ... }` makes `"Plan a 2 hour visit"` -> `"Plan two rand hour visit"`; `%`, `#`, `@`, `+`, `/` are accepted too. Fix: require a currency sign (`\p{Sc}`) in every key.
- **SPR-24.** `renderForSpeech` throws on an options object that did not come from `resolveSpeechOptions` (`{}` -> `Cannot convert undefined or null to object`). The "never throws" claim holds only for resolved options. Fix: brand the `SpeechOptions` type, or state it.
- **SPR-25.** `DEFAULT_PHONE_GROUPING` is an exported mutable object: assigning `DEFAULT_PHONE_GROUPING["10"] = [5, 5]` changes every later `resolveSpeechOptions` (reproduced). `EXAMPLE_CURRENCIES` is also unfrozen. The resolved options themselves are deeply frozen, do not share references with the input, and are unaffected by later changes to the input (checked). Fix: freeze both constants.
- **SPR-26.** Table lookups use plain objects keyed by text (`COMMON[...]`, `STREET[written]`, `AT_MARK[char]`, `options.currencies[code]`). No text reaches an inherited name today only because the patterns limit the key (2 to 6 letters, 3 capitals, one character). With a polluted `Object.prototype` an inherited three-capital key is treated as a configured currency (reproduced). Use `Object.hasOwn` or `Map`. Own `__proto__` and `constructor` keys in `currencies`, `currencySymbols` and `phoneGrouping` are rejected or dropped by the schema (checked).
- **SPR-27.** Stale paths after the doc moved: `src/domain/speech/index.ts` lines 18 to 20 still name `tests/unit/speech/README.md`; `docs/reference/speech_rendering.md` lines 3 to 4 still say "It sits here, next to the tests".
- **SPR-28.** `-5 nails` at the start of a line -> `"minus five nails"` (a list dash). `"100 %"` -> `"one hundred %"`. `"12 ft. 6 in."` -> `"twelve feet six in."`. `"#1234567"` -> `"#one two three, four five six seven"`. `"0171 555 0199"` takes the NANP 1-3-3-4 grouping. `"At 10:30 a.m. Tuesday works"` gains a sentence stop before the capital.
- **SPR-29.** Test debt: 20 of my 54 mutations of the module survive (table below), among them both guards that keep a renderer out of a protected digit run, the leap-century rule and the window cut-off rule.
- **SPR-30.** `server_forms.test.ts` is tied to the live helpers for its FORMS table (5 of 5 helper mutations of covered forms fail it) but not for its SENTENCES: the quote and agreement templates are hand copies, and changing `describeQuoteForSpeech` or `summarizeProposedAgreement` wording leaves it green. `contact/read_back.ts` is named in the comment and not imported.

## Oracle volumes and results

All oracles are my own (string-recursive cardinal builder, separate ordinal table, own day-part
and year rules, own digit decoder); none reads the module's tables.

| Area | Checks | Result |
|---|---|---|
| Money, every amount 0 to 100,000 minor units, `$` form, live `formatMoneyForSpeech` form, British "and" | 300,003 | 0 wrong |
| Money, same range every 7th: `USD ` before, ` USD` after, `TT$`, live TTD form, `€` before and after, in a sentence, 4 negative forms, whole dollars | 157,285 | 0 wrong |
| Money, seeded to 10^13 minor units: commas, no commas, live helper, "and", negative EUR | 859,458 | 0 wrong; 59,445 of them hold 13 or more digits and are left as written with `long_digit_run` (by design) |
| Money ranges (en dash, hyphen, spaced) | 60,000 | 0 wrong |
| Cardinals 0 to 100,000 (plain, "and", commas, negative, percent) | 341,427 | 0 wrong |
| Cardinals at every power of ten to 10^11, plus and minus 2, and 200,000 seeded with commas to 10^12 (half with "and") | 300,165 | 0 wrong (7 or more digits without commas are said digit by digit, by design) |
| Decimals, decimal percentages, negative decimals | 300,000 | 0 wrong |
| Ordinals 1 to 1,000 (plain, "and", capital suffix) and 1,001 to 9,999 | 11,999 | 0 wrong |
| Times, every minute of the day: 7 to 10 written 12-hour forms x day-part, letters, 24-hour style, in a sentence; padded and unpadded 24-hour forms; the live `formatSlotForSpeech` | 48,528 | 0 wrong. "12:00 AM" is midnight and "12:00 PM" is noon in every style. 360 differences are the documented rule that "10:00" to "12:59" get no day part (SPR-20) |
| Dates, every day of 2027, 2028, 1900 and 2000 in 13 written forms, both orders, weekday leads; years 1900 to 2099 in 3 forms | 21,794 | 0 wrong for real dates; 368 impossible dates: numeric and ISO refused with a note, month-name forms spoken (SPR-7) |
| Phones, 40,000 seeds x 20 written forms x 7 option sets (zero/oh, double/triple, 2 groupings, 2 pause tokens), digits decoded from the words and from the pieces | 5,600,000 | 0 dropped, doubled or reordered digits; `omitCountryCodes` 10,000 more, 0 wrong |
| Mapping, 6,000 sentences from 65 token shapes, 23 joins, 5 pause-token sets, every cut | 628,655 cuts | 0 failures: true prefix, monotonic, accepted by the real `matchWordPrefix`, never holds a part-heard segment, never claims every word when a segment with letters or digits is unheard, and is the longest prefix the brain accepts at or before the last fully heard segment (brute force) |
| Card shapes against the redactor | 42,400 | 18 shapes redacted by the redactor and rendered here (SPR-3) |
| Totality and determinism fuzz (lone surrogates, direction marks, zero-width joiners, controls, full-width digits, random UTF-16) | 400,000 strings, 9.49 million characters | 0 throws, 0 structural faults, 0 differences across repeated calls and separately built equal option objects |
| Cost, 58 shapes (the implementer's kinds plus mine: window-edge amounts, 127-character words ending in a digit, joiner chains, `1:` chains, `1a-` chains, quote chains) at 96,000, 384,000 and 1,048,576 characters | 174 runs | operations per character constant at all three sizes for every shape; worst 11.5 (`1:` repeated) |

No `Intl`, `toLocale*`, `Date`, `Math.random` or `process` in `src/domain/speech/`. Every regular
expression with a nested or overlapping quantifier (`AMOUNT`, `NUMBER`, `SPACED`, `EMAIL`,
`URL_FORM`, `CODE`, `AFTER_HOUSE_AND_NAME`, `MONTH_FIRST`, `DAY_FIRST`, `WITH_UNIT`) is bounded:
each inner group ends in a delimiter the group itself cannot match, every counted repeat is
finite, and each runs on a window of at most 128 characters (72 for the look-behind slices), so
the worst case is a constant. None hung in the fuzz or the shape runs. I could not count regex
steps directly; the operation counter counts renderer attempts and characters copied.

## Mutation table

54 mutations of the module, 9 of the helpers that feed `server_forms.test.ts`. Each run is
`vitest run tests/unit/speech`.

| # | File | Mutation | Result |
|---|---|---|---|
| M01 | numbers.ts | ordinal suffix 11 to 13 -> 11 to 12 | killed |
| M02 | number_words.ts | British "and" before a last group under 100 -> under 10 | **survived** |
| M03 | number_words.ts | "two thousand five" rule: rest < 10 -> < 9 | killed |
| M04 | number_words.ts | "nineteen hundred" branch disabled | killed |
| M05 | number_words.ts | chunk loop `left > 4` -> `> 3` | killed |
| M06 | money.ts | `decimals.length <= minorDigits` -> `<` | killed |
| M07 | money.ts | cents-only branch disabled | killed |
| M08 | money.ts | "minus" also for a zero amount | **survived** |
| M09 | money.ts | singular for count <= 1 | killed |
| M10 | money.ts | unit after "point" decimals: plural -> by whole | **survived** |
| M11 | money.ts | explicit code after a symbol amount: any three capitals | **survived** |
| M12 | times.ts | afternoon until 18 | killed |
| M13 | times.ts | evening until 20 | killed |
| M14 | times.ts | `hour % 12` removed | killed |
| M15 | times.ts | minute 60 valid | killed |
| M16 | times.ts | "0 AM" valid | killed |
| M17 | times.ts | 24-hour "midnight" disabled | killed |
| M18 | dates.ts | February has 30 days | killed |
| M19 | dates.ts | leap year = divisible by 4 | **survived** |
| M20 | dates.ts | near-year range starts at 2000 | **survived** |
| M21 | dates.ts | "due" no longer announces a date | **survived** |
| M22 | phone.ts | international minimum 8 -> 7 digits | **survived** |
| M23 | phone.ts | NANP when 11 or more digits | **survived** |
| M24 | phone.ts | unit exclusion after `ddd-dddd` removed | killed |
| M25 | protected_runs.ts | long run from 14 | killed |
| M26 | protected_runs.ts | `MAX_GAP` 4 -> 2 | **survived** |
| M27 | protected_runs.ts | two separators allowed in a gap | **survived** |
| M28 | render.ts | token digit guard `>=` -> `>` | **survived** |
| M29 | render.ts | window cut-off rule removed | **survived** |
| M30 | render.ts | `found.end > limit` removed (a token may run into a protected run) | **survived** |
| M31 | source_prefix.ts | `spokenEnd <= heard` -> `<` | killed |
| M32 | source_prefix.ts | `spokenStart < heard` (part-heard counts) | killed |
| M33 | source_prefix.ts | no word alignment | killed |
| M34 | source_prefix.ts | "only punctuation missing" rule removed | killed |
| M35 | source_prefix.ts | character comparison always true | killed |
| M36 | options.ts | top-level schema not strict | killed |
| M37 | options.ts | no deep freeze | killed |
| M38 | options.ts | zero word default "oh" | killed |
| M39 | options.ts | date order default month_day | killed |
| M40 | options.ts | grouping sum check removed | killed |
| M41 | contact_forms.ts | K-02 spelled-word check removed | killed |
| M42 | scan_support.ts | digits after a currency sign start clean | killed |
| M43 | measurements.ts | fraction `2/2` allowed | **survived** |
| M44 | numbers.ts | digit strings from 8 digits | killed |
| M45 | joiners.ts | `"$200 -$300"` spacing rule removed | **survived** |
| M46 | ssml.ts | `<` not escaped | killed |
| M47 | money.ts | "symbol glued to letters" rule removed | **survived** |
| M48 | abbreviations.ts | "not after a name" rule for titles removed | killed |
| M49 | options.ts | noun schema not strict | **survived** |
| M50 | options.ts | pause token may hold letters | **survived** |
| M51 | times.ts | 12:00 AM said "twelve noon" | killed |
| M52 | dates.ts | spoken-year range 0 to 9999 | **survived** |
| M53 | phone.ts | `omitCountryCodes` ignored | killed |
| M54 | scan_support.ts | `endsClean` ignores a punctuated digit | killed |
| H01 | pricing/speech.ts | cents padded with a space | killed (server_forms) |
| H02 | scheduling/speech.ts | " at " -> " @ " | killed (server_forms) |
| H03 | contact/phone.ts | group joiner ", " -> " - " | killed (server_forms) |
| H04 | pricing/speech.ts | quote sentence reworded | **survived** (template is a hand copy) |
| H05 | pricing/agreement.ts | deposit sentence reworded | **survived** (template is a hand copy) |
| H06 | contact/email.ts | "symbol" -> "sym" | **survived** (form never tested) |
| H07 | pricing/speech.ts | `%` -> " percent" | killed (server_forms) |
| H08 | name_address.ts | digit runs spaced from 6 | killed (server_forms) |
| H09 | contact/email.ts | one more K-02 word | survived (expected: no test names the new word) |

Module: 34 killed, 20 survived. The mapping (5 of 5) and the clock rules are well pinned; the
protected-run boundaries, the scanner's two run guards and the schema's inner strictness are not.

## The heard-prefix API a transport needs

What transports actually have: (a) a count of characters or a time offset into the text they
sent, (b) word timings (a list of words, no punctuation, no pause tokens), or (c) marks the engine
reports as it passes them. Only (a) is served today, and only if the transport sent `spoken`
itself rather than its own serialisation.

Recommended, in order of robustness:

1. **By segment index, driven by marks.**
   `sourcePrefixForSegments(result, heardSegmentCount): HeardPrefix`, and a serialiser option
   `toSsml(result, { marks: true })` that writes `<mark name="s17"/>` after each segment that
   holds a letter or digit. The transport reports the last mark reached. No text comparison at all.
2. **By word count.**
   `result.words: readonly { key: string; segment: number }[]` (the spoken words keyed exactly as
   the brain keys words: NFKC, lower case, letters and digits only; pause tokens produce none),
   and `sourcePrefixForWords(result, heardWordCount): HeardPrefix`. A segment is heard when all
   of its words are.
3. **By heard text, compared as words.**
   `sourcePrefixForHeardText(result, heardText)` keys the heard text the same way and walks
   `result.words`; a part-heard last word is not counted. This replaces the character comparison
   in today's `sourcePrefixFor`, which should be kept only as `sourcePrefixForLength`.
4. **Return more than a string.**
   `HeardPrefix = { prefix: string; segmentsHeard: number; complete: boolean }`. `complete` is
   true when every segment holding a letter or digit was heard, so the transport does not have to
   infer "played in full" from string equality.

In all of them a segment counts as heard when its last letter or digit was heard; trailing
punctuation and pause tokens are not required (this also fixes SPR-6). Add a property test that
feeds the words-only form of every generated sentence and requires the full text back.

## Existing code the implementer flagged (EX)

| # | Claim | Reproduction | Verdict and severity on a real call |
|---|---|---|---|
| EX-1 | `formatPhoneForSpeech` groups 3-3-3 with a remainder, splits country codes, drops +1 | `5550142` -> `5 5 5, 0 1 4, 2`; `+442079460958` -> `plus 4 4 2, 0 7 9, 4 6 0, 9 5 8` (country code 44 split across a group); `+5926001234` -> `plus 5 9 2, 6 0 0, 1 2 3, 4`; `+18765550142` -> `8 7 6, 5 5 5, 0 1 4 2` (no "plus one"); `+4915112345678` (13 digits) -> through this layer it is a `long_digit_run`, left as written | Confirmed. Digits are always right. Medium: odd rhythm makes a read-back harder to check; dropping +1 is fine for a NANP business and wrong only if the business must distinguish. Any 11-digit number starting with 1 is treated as NANP whether or not it is one |
| EX-2 | `formatAddressForSpeech` spaces out any run of 4 or more digits, a 16-digit one included | `4111111111111111 Main St` -> `4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 Main St`; the redactor does redact that output, and this layer leaves it as written with `long_digit_run` | Confirmed. Medium: the helper makes a card number easier to say; two layers after it catch it. Fix in the helper: refuse runs of 13 or more |
| EX-3 | USD and CAD both printed as a bare `$` | `formatMoneyForSpeech(124950, "CAD")` = `$1,249.50` = the USD form | Confirmed. High once speech is wired (SPR-4): the spoken currency follows configuration, not the quote |
| EX-4 | Two decimals forced for every currency | `formatMoneyForSpeech(124950, "JPY")` = `1,249.50 JPY` -> spoken `one thousand two hundred forty-nine point five zero yen`; KWD the same | Confirmed. High for a zero- or three-decimal currency (the figure is wrong by the helper's own doing, a factor of 100 for yen); not reachable for TTD, JMD, BBD, XCD, USD, which all have two |
| EX-5 | `formatBpsForSpeech` has no integer check | `12.5` -> `0.13%`, `0.5` -> `0.01%`, `NaN` -> `NaN%`, `Infinity` -> `Infinity%`, `1e21` -> `10000000000000000000%` | Confirmed. Medium: a silent rounding (`0.125%` said as `0.13%`) and nonsense strings reach speech; `assertInteger` like the money helper |
| EX-6 | `Deposit: $27.50 (25% of the total).` is sent to speech | Rendered `Deposit: twenty-seven dollars and fifty cents (twenty-five percent of the total).` The whole agreement summary is a list of `Label: value` lines; `Tax: included Warranty: 1 year This proposal ...` has no sentence stops between free-text terms | Confirmed. Low to Medium: values are right, but colons, brackets and missing stops give the engine no prosody; write a spoken variant of the summary |
| EX-7 | Unknown email characters are spoken as "symbol" | `bob!smith@` and `bob#smith@` both -> `b o b symbol s m i t h at ...`; `o'neil@` -> `o symbol n e i l`; `josé@` -> `j o s symbol` | Confirmed. Medium: two different addresses read back identically, so a caller can confirm a wrong one. Name the common marks, and refuse to read back an address holding any other |

## Judgement calls

| Choice | View for a phone line and a Caribbean English-speaking customer base |
|---|---|
| "ten thirty in the morning" by default | Agree. Clearer on a poor line than "A M". Disagree with fixed boundaries: see below |
| Day parts: evening 5:00 to 8:59 PM, night from 9 PM | Partly disagree. In Jamaican and Trinidadian usage "evening" commonly starts in the early or mid afternoon. "Two in the afternoon" is still understood everywhere, so the default is safe, but a business must be able to set the boundaries and cannot (only `meridiemStyle: "letters"` escapes them). Add `dayParts` to options |
| "twelve oh five at night" for 12:05 AM | Agree. Unambiguous (noon is never "night"), and better than "in the morning" for five past midnight |
| "twelve noon", "twelve midnight" | Agree |
| A time with no AM or PM gets no day part | Agree. But see SPR-20 for the two-digit-hour inconsistency |
| "one thousand two hundred", never "twelve hundred" | Agree for money and quantities |
| No "and" by default ("one hundred five") | Disagree as a default for this customer base: Caribbean English follows British usage ("one hundred and five"). It is configurable (`hundredsAnd`), so not a defect; the deployment must set it |
| "zero", not "oh" | Agree; configurable |
| Years only inside dates | Disagree in part. "since 1999" -> "one thousand nine hundred ninety-nine" is not how anyone says it. After in, since, by, of, year, a four-digit 19xx or 20xx should be a year. Not configurable |
| Email local parts said as words | Disagree as the default: local parts are arbitrary strings ("jdoe7" has no pronunciation), and a read-back must be checkable. It is configurable (`spellEmailLocalPart`), and the server's own helper already spells, so the default only affects raw addresses in model text. Default it to true |
| Country code said ("plus one") | Agree; `omitCountryCodes` covers a local audience |

## Fit and maintainability

- Imports: only `zod` and `../contact/email.js` (for `SPELLED_DOMAIN_SUBSTRINGS`). Domain to domain,
  allowed, and the boundary check passes. The coupling is in the wrong direction of meaning: the
  list is a spoken-claims safety rule, not a contact rule. Move it to `src/domain/safety/` and
  have both `contact/email.ts` and `speech/contact_forms.ts` import it there; SPR-3's fix needs
  an import from `safety/` anyway.
- Sizes: `dates.ts` 312 lines and `render.ts` 291 are cohesive (one concern each). `dates.ts` would
  read better with the weekday abbreviation rules split out; not required.
- `renderCounted` is exported from `render.ts` only (not from `index.ts`). Acceptable; mark it
  `@internal` so nothing in `src/` comes to depend on the counter.
- Naming is consistent (`xAt` renderers, `Found`, `said`, `untouched`). `contact_forms.ts` holds
  emails, web addresses and codes; `codeAt` belongs elsewhere.

## Not checked

- How any real speech engine pronounces the output (hyphenated number words, "A M", spelled
  capitals, the pause tokens), or whether `toSsml` output is accepted by one.
- The whole test suite, the PostgreSQL proofs, and `pnpm check` end to end; only the speech tests,
  lint on the module, the type check and the boundary check.
- Regex step counts (reasoned and fuzzed, not measured). No wall-clock conclusions drawn.
- The redactor's own correctness; it was used only as the reference for SPR-3.
- Interaction with the spoken-claims guard and the transcript (the layer is not wired in).
- Languages other than English; currencies with a minor unit other than 0, 2 or 3 decimals.
