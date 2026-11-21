# Re-check: the speech-rendering layer after fix round 1 (`lane/speech` HEAD `f6dd459`)

Date: 2026-11-21. Reviewer: independent (wrote none of the code). The lane was not touched; no git
state was changed. Probes ran in a real copy of HEAD (`git archive HEAD`), `node_modules`
symlinked from the lane:
`/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/spr-recheck-k4t5nK/`
(probe scripts in `_probes/`: `say.ts` sentence printer, `s1.txt`, `s2.txt`, `spr2.ts`, `spr3.ts`).

**This re-check was stopped early, at the owner's request for a safe pause.** What is below is
what had been checked by then. Everything else is listed under "What remains to check".

## Verdict: INCOMPLETE (the evidence so far points to NOT APPROVED)

Most items were never checked. These are the regressions, the mapping and heard-prefix
generator, totality and cost, the mutations, the golden diff and the gates. So I cannot give a
verdict. What was checked already holds two High findings that would block approval on their own:

- SPR-31: one leading-zero time anywhere in the text makes every other unmarked time 24-hour.
  The caller then hears closing times such as "five in the morning" for 5 PM.
- SPR-32: with a card-like run present, a labelled security code is put into words. The
  redactor redacts that code.

## Read, and how far

Read in full: `CLAUDE.md`; the first review (SPR-1 to SPR-30, EX-1 to EX-7, mutation table); the
fix-1 hand-over; `render.ts`, `card_grammar.ts`, `protected_runs.ts`, `evidence.ts`,
`numbers.ts`, `money.ts`, `phone.ts`, `times.ts`, `dates.ts`, `measurements.ts`, `joiners.ts`,
`ssml.ts`, `source_prefix.ts`, `word_keys.ts`, `scan_support.ts`, `types.ts`, `options.ts`,
`index.ts`, `calendar_words.ts`; `docs/reference/speech_rendering.md`;
`src/receptionist/spoken_prefix.ts`; `src/domain/safety/redact_card_numbers.ts` and
`normalize_text.ts`; `tests/unit/speech/protected_runs.test.ts` and `support.ts`.
Not read: `abbreviations.ts`, `contact_forms.ts`, `number_words.ts` and its diff, and every other
test file, `server_forms.test.ts` included. I did not walk the `git diff 9fb71dc HEAD` hunk by
hunk; I read the files as they now stand. The golden files in `var/handover/` were not opened.

## Status per finding

"checked" means I ran my own inputs or read the code path closely enough to judge.
"NOT checked" means nothing was done.

| # | Status | Result |
|---|---|---|
| SPR-1 magnitude words | checked (44 inputs, sentence printer) | **Closed for the plain forms.** "$1.5 million", "$5 thousand", "$2 billion", "EUR 2 billion", "TT$2 million", "USD 1.5 million", "-$1.5 million", upper and title case, and before a full stop or bracket are all right. "grand", "k", "mil", "mm", "bn", "lakh", "crore", the plurals and ranges with one magnitude word are left as written. **Residue, SPR-35 (Medium):** a hyphen or "and" after the magnitude word |
| SPR-2 `ddd-dddd` / `ddd dddd` | checked (31 contexts x 405 pairs x 2 separators = 25,110 renders) | **Closed for its examples.** "500-1000 blocks" is a range; with no evidence it is left as written. **Residue, SPR-33 (Medium):** a call, phone, number or text word anywhere in the 40 characters of the clause makes it a phone number, even when the number is a quantity |
| SPR-3 digit runs | partly checked | Code read. The grammar in `card_grammar.ts` is identical to the redactor's (same `GROUP_PATTERN`, `GROUP_GAP`, `SEPARATOR_WORDS` imported, gap limit 24, the 6-digit rule across a separator word) and runs on a view checked to equal `normalizeSpokenText`. If the view differs, the whole text is protected. The run is widened to whole words, and a renderer cannot cross it (`found.end > limit`). As written, every run the redactor redacts is a sub-run of a protected run. My own corpus (`_probes/spr3.ts`, 36,960 renders, 77 shapes; see "Volumes") finished during the pause with **no counterexample found**. The only rendered tokens were outside the redactor's chain (a bracketed area code, an extension), but the check was by whole shape, not by exact span. The drift test (mutating the redactor's gap limit in a copy) was **NOT run**. From reading `protected_runs.test.ts`: the property test calls the live `redactCardNumbers`, but no generated input has a gap between 25 and 30 characters. So raising the redactor's gap limit would most likely leave every test here green. Lowering it would fail only the per-shape `redacted > 30` counts. This is untested; see "What remains". **New: SPR-32 (High)**, the security code |
| SPR-4 `$` currency (pre-wiring) | checked (doc and code) | Documented as a wiring precondition in `docs/reference/speech_rendering.md`, and a `currency_assumed` note is raised. The pricing helper itself is unchanged, by design. It still blocks wiring |
| SPR-5 heard-prefix API | partly checked (code read only) | `sourcePrefixForSegments`, `...ForWords`, `...ForHeardText` and `...ForLength` exist, with `HeardPrefix` and SSML marks. **SPR-34 (Medium) and SPR-36 (Medium), from reading; neither was executed.** No generator run |
| SPR-6 absorbed full stop | checked (code) | `spokenContentEnd` is used for "heard"; the design is closed. No generator run |
| SPR-7 impossible month-name dates | checked (code) | `notADate` is returned for both month-name forms. Not executed |
| SPR-8 fraction read as a date | checked (code) | A yearless numeric date needs an announcing word before it and an allowed follower after it. Not executed |
| SPR-9 identifiers | checked (sentence printer) | Codes, rooms and emergency numbers are said digit by digit. **New guesses: SPR-37** ("order" as a verb) and Low items (see below) |
| SPR-10 `ddd ddd-dddd` | checked (code) | Added to `NANP` |
| SPR-11 "the the" | checked (code) | `THE_BEFORE` drops the article |
| SPR-12 "$5.000" | checked (code) | More decimals than the currency has: left as written |
| SPR-13 abbreviations in an email | NOT checked | |
| SPR-14 "3 CAD drawings", "12 AWG" | checked (code) | Amount first plus a code is money only when the code is configured; with a whole number before a word it is not money |
| SPR-15 ratios and scores | checked (code) | Evidence words plus a stoplist. The ruling on bare 13 to 23 is below |
| SPR-16 to SPR-20 | partly checked (code) | SPR-18: "5-9 PM" is left. SPR-19: the meridiem is matched case-insensitively. SPR-20: replaced by the whole-text leading-zero rule, **which is now SPR-31 (High)** |
| SPR-21 `speakable: false` | checked (code) | The flag exists on protected runs only. **But `toSsml` writes a protected run into the SSML as raw text** (SPR-36) |
| SPR-22, SPR-23 | NOT checked | (`CURRENCY_SYMBOL` now requires `\p{Sc}`: read, not tested) |
| SPR-24 unbranded options | checked (code) | Resolved at render time and may throw for a bad object. Options come from configuration, never from caller text, so a throw is not reachable from untrusted input. It does re-parse with zod on every call when given an unbranded object. Advice: keep it, but make `renderForSpeech` return a fail-closed result (the text untouched, `speakable: false`) rather than throw |
| SPR-25 frozen defaults | checked (code) | `DEFAULT_PHONE_GROUPING` and `EXAMPLE_CURRENCIES` are deep-frozen |
| SPR-26 `Object.hasOwn` | checked (code) | `own()` is used for the table lookups. Not executed with a polluted prototype |
| SPR-27 | NOT checked | |
| SPR-28 | partly checked (code) | `listDashAt` is in place. The rest is NOT checked |
| SPR-29 mutants | NOT checked | |
| SPR-30 `server_forms.test.ts` | NOT checked | |
| EX-1 to EX-7 | NOT checked | Outside this module |

## New findings

### High

**SPR-31. One leading-zero time anywhere in the text turns every other unmarked time into 24-hour time, so a caller hears afternoon hours as morning.**
`times.ts` `writesTwentyFourHour` tests `LEADING_ZERO_TIME` against the whole text, including
times that carry their own AM or PM. Every evidenced unmarked time with hour 1 to 12 is then
taken as 24-hour, and `dayParts` names it morning or night:
- `"Open 08:30 until 5:00."` -> `"Open eight thirty in the morning until five in the morning."`
- `"We open 07:00 and close at 4:30."` -> `"... close at four thirty in the morning."`
- `"Hours are 08:00 AM to 5:00 PM, and we close at 5:30 on Fridays."` -> `"... we close at five thirty in the morning on Fridays."` (the text even writes 12-hour times with AM and PM)
- `"Your slot is 09:00 tomorrow or at 3:30 on Friday."` -> `"... at three thirty in the morning on Friday."`
This is a wrong time, not a time left as written. Fix: a leading zero is evidence about its own
token only. An unmarked time with hour 1 to 12 and no leading zero never gets a day part. If the
whole-text rule is kept at all, it must be dropped when the text holds any AM or PM, and must not
apply to hours 1 to 12 without a leading zero. Add the four sentences above as pins.

**SPR-32. A labelled security code next to a protected run is put into words; the redactor redacts it.**
`redactCardNumbers` redacts a 3- or 4-digit code after or before "cvv", "cvc", "cid", "security
code" or "verification code" whenever the text holds a card number. This layer protects only
the digit run:
- `"Card 4111 1111 1111 1111 cvv 123."` -> `"Card 4111 1111 1111 1111 cvv one hundred twenty-three."`
- `"Card 4111 1111 1111 1111, security code 987."` -> `"... security code nine eight seven."`
- `"My card is 4111 1111 1111 1111 and the CVV is 123"` -> `"... the CVV is one hundred twenty-three"`
A transport that replaces the `speakable: false` run with its fallback still speaks the security
code. The path needs two failures (redaction runs upstream), the same as SPR-3, which was High.
Fix: mirror the redactor's `CODE_AFTER_LABEL` and `CODE_BEFORE_LABEL` in `card_grammar.ts`, and
protect a labelled 3- or 4-digit code whether or not a run is present (fail closed): left as
written, `speakable: false`, a note. Extend the property test to the redactor's
`SECURITY_CODE_REDACTION_MARK` count.

### Medium

**SPR-33. A phone word anywhere in the clause makes a `ddd-dddd` or `ddd dddd` quantity a phone number.**
`PHONE_WORD_BEFORE` accepts call, phone, number, text or fax up to 40 characters back in the
clause, and that wins over the absence of range evidence:
- `"Give us a call if you need 500-1000 for the job."` -> `"... need five zero zero, one zero zero zero for the job."`
- `"The numbers we see are 500-1000 daily."`, `"Phone orders run 150-2000 per week."`, `"Text me the 200-3000 range."`, `"Call us to order 500-1000 more."`: all said as phone digits
- The same for the space form: `"Give us a call if you need 689 3048 for the job."` -> phone digits
In 25,110 renders, 7 of 9 neutral contexts holding a phone word gave a phone reading for every
pair (5,670 renders, hyphen and space). Fix: the phone word must govern the number: within about
16 characters, joined only by "at", "is", "on", ":", "us at" and the like, or the number must
have a phone shape (area code, extension). "numbers?" as a phone word needs "phone" or "call"
next to it.

**SPR-34 (from code, not executed). `sourcePrefixForWords` over-claims when the engine says an `untouched` segment with a different number of words.**
`spokenWords` counts the written text of an `untouched` segment as its own words (`"1:50"` is
one word, `"500-1000"` one, `"$5 grand"` two). The engine normalises that text and says
"one to fifty", "five hundred to a thousand", "five thousand dollars". Its word timings then run
ahead of the layer's count. A cut after `n` engine words maps to more source than was heard. For
`"Ratio 1:50 costs $5.00."`, five engine words ("Ratio one to fifty costs") give `n = 5`, which
the layer maps through "dollars": `$5.00` is claimed heard when the caller heard none of it.
The left-as-written rule makes such segments common.
Fix: `sourcePrefixForWords` must stop at the first `untouched` segment, since its word count is
unknown. Or such segments get no words, and the count is refused (returned as not heard) once
it passes one. Document that only marks are exact across untouched text.
`sourcePrefixForHeardText` under-claims here (it fails closed), which is acceptable.

**SPR-35. A magnitude word joined by a hyphen or "and" garbles or changes the amount.**
- `"$5 hundred-thousand"` -> `"five hundred dollars-thousand"` (for $500,000)
- `"$5 hundred and fifty"` -> `"five hundred dollars and fifty"` (for $550; it can be heard as $500.50)
- `"$1.5 million-dollar job"` -> `"one point five million dollars-dollar job"`; `"$1.5 million dollars"` -> `"... million dollars dollars"`
Fix: after a magnitude word, a hyphen, "and" plus a number word, or a currency word leaves the
whole amount as written with `left_alone` (the same rule as `MAGNITUDE_LEFT`).

**SPR-36 (from code, not executed). `toSsml` writes a `speakable: false` run into the SSML as plain text.**
`ssml.ts` serialises every segment's pieces and ignores `speakable`. The layer's own example
serialiser therefore hands a card-like run to the engine's text normaliser to read out, which the
type comment and the reference note forbid. A mark after it also lets the transport report it as
heard. Fix: `toSsml` leaves out a `speakable: false` segment (or writes a fixed neutral
fallback) and puts no mark after it. Add a test.

**SPR-37. "order" as an identifier word turns a quantity after the verb "order" into digits.**
- `"We can order 12 to 15 for you."` -> `"We can order one two to fifteen for you."` (heard as "one, two to fifteen")
- `"I can order 20 for Tuesday."` -> `"... order two zero for Tuesday."`; `"Please order 300 today."` -> `"... three zero zero today."`
Fix: "order" counts as an identifier word only as a noun: "order number", "order #", "order no.",
or "your order" / "the order" + "is". Never after can, will, to, please, we, I or you.

### Low (seen while probing)

- **SPR-38.** The emergency-number rule says quantities digit by digit: `"We need 110 bricks."` ->
  `"one one zero bricks"`; `"That is 999 bricks."`, `"Run 110 volts"`. The digits are right but
  the reading is unnatural. Better: digit by digit only after call, dial, text or press, or
  standing alone, and not before a plural noun or a unit.
- **SPR-39.** A four-digit amount with a currency code is said as a cardinal; that part is fine.
  But `isYear` runs before money only when the code is unconfigured. Not reproduced:
  `"A total of 1999 TTD."` was said correctly as money with the code configured. Not checked
  with the code unconfigured.
- **SPR-40.** `"Part 689 3048 is in stock."` -> two cardinals (`"six hundred eighty-nine three
  thousand forty-eight"`); `"Part 112 6398"` -> `"one one two six thousand ..."` (one half as
  digits, the other as a cardinal). The values survive, but this is not how a part number is said.

## Point 4: bare "14:00" and "23:59" (my recommendation)

Recommend: **an hour of 13 to 23 with two-digit minutes 00 to 59, standing alone (no digit, colon,
or point on either side), is itself evidence of a time**, except where the existing ratio and
score stoplist applies (scale, ratio, score, mix, odds, slope, pitch before or after) or a sports
or verse word is next to it (score, won, lost, beat, verse, chapter, John, Psalm). In a
receptionist's sentence nothing else plausible has that shape: a ratio is written 1:50 or 3:1
with a small first number, and a score of 21:14 sits next to a sports word. Cases that would go
wrong under this rule: a score with no sports word ("It ended 21:14."), a Bible verse
("Proverbs 16:18", which needs a book-name list or a capital word before it), and a duration or
timecode ("a 15:30 run", "13:45 into the video"). These are rare in this domain and only cost an
awkward reading, which is still a reading of the same digits. Keep 0 to 12 (and 0x) under the
evidence rule. Do not let the 13-to-23 rule feed SPR-31's whole-text inference.

## Volumes actually run

| Probe | Volume | Result |
|---|---|---|
| Evidence heuristics, hand sentences (`s1.txt`) | 28 sentences | SPR-31, SPR-32, SPR-33, SPR-37, SPR-38 |
| Magnitude words (`s2.txt`) | 44 inputs | SPR-1 closed; SPR-35 |
| `ddd-dddd` / `ddd dddd` (`spr2.ts`) | 25,110 renders (31 contexts x 405 pairs x 2 separators) | range and phone right where evidenced; SPR-33 (5,670 phone readings in neutral contexts with a phone word); SPR-40 |
| Digit-run shapes against the live redactor (`spr3.ts`) | 36,960 renders (77 shapes x 8 frames x 120 rounds x valid and invalid x 2 option sets); 8,915 Luhn-valid inputs redacted by the redactor; every shape redacted at least once | Finished during the pause. 262 redacted-valid and 684 invalid inputs failed my whole-shape check, all in four shapes. In `paren` (`"(303) 319-1274 491697"` -> `"(three hundred three) 319-1274 491697"`) and `ext` (`"1411-3070-5228-0 ext 12"` -> `"... ext twelve"`), the rendered token (the bracketed area code, the extension) is **outside** the redactor's own group chain: a bracket and "ext" are not gap characters. The digits the redactor redacts were left as written in every sample shown. In `time-ish` and `size` (`"40:03 0464121671"`, `"7091x8117 1976592"`), the redactor does not redact either (a colon or an "x" breaks its chain), so no rule is broken. **No counterexample to "redacted there implies left whole here" was found.** But my check compared whole shapes, not the redactor's exact span, so this is not yet proven: see "What remains", item 1 |

Nothing else was run: no oracle re-runs, no mapping generator, no fuzz, no cost counts, no
mutations, no gates.

## What remains to check

1. **SPR-3 corpus, exact span.** `_probes/spr3.ts` ran: 36,960 renders, no counterexample
   seen. Change its check from "the whole shape" to "the redactor's exact span". Take the spans
   from a copy of `findCardSpans` and require every segment overlapping a redacted span to be
   `untouched`, `speakable: false` and noted. For invalid numbers, use the span the valid twin
   of the same shape would have. Then re-run. Any failure is a High. Add frames with two
   adjacent phone numbers.
2. **Drift.** In a copy, change the redactor's `MAX_GAP_CHARS` to 30 and to 12, and its
   `MAX_GROUP_DIGITS_ACROSS_WORD` to 7 and to 5. Run `vitest run
   tests/unit/speech/protected_runs.test.ts` and record whether a test fails. I expect "raise
   the gap" to stay green. If it does, the mirror can drift silently: the recommended fix is to
   export the grammar constants from the redactor (or a shared `safety/card_grammar.ts`) and
   import them, or to add generated gaps of 20 to 30 characters to the property test.
3. **SPR-32.** Confirm, after its fix, with the redactor's `CODE_AFTER_LABEL` and
   `CODE_BEFORE_LABEL` shapes.
4. **Regression oracles of the first review, on HEAD.** Money for every amount from 0 to 100,000
   minor units (`$`, live `formatMoneyForSpeech`, "and"), plus a seeded sample to 10^13.
   Cardinals, ordinals, decimals, percentages. Every minute of the day in the evidenced forms
   (meridiem, "at"). Every day of 2027 and 2028 in the month-name and ISO forms. The phone
   forms and groupings. The first review's oracle sources are in its scratch directory
   (`spr-review-lzhvq4Zt/_probes/`), which can be re-pointed at the new copy. Note that times
   now need an evidence word.
5. **Golden diff.** Group `var/handover/spr-fix1-FOcW/golden_after.jsonl` against
   `var/handover/speech-fix1/golden_before.jsonl` independently (349 of 6,084 changed rows are
   claimed). Flag every row that went from correct words to wrong words, especially times in
   texts with a leading-zero time (SPR-31).
6. **Heard-prefix generator.** Every cut through all four functions: a true prefix, accepted by
   `matchWordPrefix`, never part of a token, and the longest such prefix. Heard text with
   changed case and punctuation, numerals as digits, dropped and doubled words. Execute SPR-34
   (`"Ratio 1:50 costs $5.00."` with engine-style word counts) and SPR-36 (`toSsml` on a
   protected run). Also check whether `sourcePrefixForHeardText`'s concatenated stream accepts
   a spoken word whose key is a prefix of a different heard word ("six" heard as "sixty"):
   from reading `source_prefix.ts` it does, and counts the spoken word as heard. Expected Medium.
7. **New guesses, more sentences.** The plural-noun test (four or more letters ending in "s",
   minus the stoplist); `identifierAt` (room, unit, order, code); the year words (since, in, of,
   from). Also "a time with a leading zero" inside non-time text ("Room 01:02").
8. **Totality, determinism, cost.** At least 300,000 fuzz strings with lone surrogates, plus
   1 MB inputs. Count operations on hostile shapes for `normalisedView` (long runs of combining
   marks, invisible characters between marks) and for `longRunsIn` (many groups with 24-character
   gaps). Prototype pollution with `own()`.
9. **Tests.** At least 25 mutations on the round's changes (evidence.ts, card_grammar.ts,
   times.ts `writesTwentyFourHour`, source_prefix.ts, the money magnitude). Check whether
   `server_forms.test.ts` now imports the live sentence helpers.
10. **Gates.** In the copy: `pnpm lint`, `pnpm typecheck`, `vitest run tests/unit/speech`.
    `pnpm boundaries` read-only in the lane.
11. SPR-13, SPR-22, SPR-23, SPR-27, SPR-28 remainder, SPR-29, SPR-30, EX-1 to EX-7.
