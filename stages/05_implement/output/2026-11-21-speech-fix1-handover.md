# Speech rendering, fix round 1: hand-over, stopped 2026-11-21 before any fix was written

The lane is clean at the review commit. Rulings: session log `docs/sessions/2026-11-21-wave3-policy.md`
on `k1/kernel`, "Speech rendering, rulings for its fix round 1". Review:
`stages/07_review/output/2026-11-21-speech-rendering-review.md` (SPR-1 to SPR-30, 20 surviving
mutants). All findings: not started.

## Golden file (in the main repository's git-ignored `var/handover/speech-fix1/`)
`golden.ts` renders every string literal in `tests/unit/speech/*.ts` under six option sets;
`golden_before.jsonl` (6,084 rows at `9fb71dc`), `golden_before.jsonl.inputs` (1,014 inputs).
Re-render after the fixes: `pnpm exec tsx <dir>/golden.ts <out.jsonl> <dir>/golden_before.jsonl.inputs`
and diff: only rows named by a finding may change.

## Facts established
1. The redactor's grammar is NOT importable: `src/domain/safety/redact_card_numbers.ts` exports only
   `CARD_REDACTION_MARK`, `SECURITY_CODE_REDACTION_MARK`, `SEPARATOR_WORDS`, `passesLuhn`,
   `redactCardNumbers`, `detectCrossTurnCard`. Mirror it and tie the two by a property test
   (Luhn-valid and same-shape Luhn-invalid). `normalizeSpokenText` is importable from
   `../safety/normalize_text.js`.
2. Grammar to mirror: groups `\d+|\b(?:(double|triple)\s+)?(zero|oh|one|...|nine)\b`,
   case-insensitive, on the normalised text; gap at most 24 characters matching
   `^(?:[\s.,/-]|\b(?:SEPARATOR_WORDS)\b)*$`; a gap holding a separator word joins only groups of at
   most 6 digits each; protect every run of 13 or more digits, no Luhn test. Plan: a per-code-point
   normalised view with an index map back to the original.
3. Consequence to report: two phone numbers joined by "and", or two ISO dates in a list, become one
   protected run left as written.
4. Helpers for tying `server_forms.test.ts` to live code: `describeQuoteForSpeech` in
   `src/domain/pricing/speech.ts`; `quoteProduct`, `evaluateOffer`, `parseNegotiationPolicy`,
   `summarizeProposedAgreement` from `src/domain/pricing/index.js`; `buildCallerDetailsReadBack` in
   `src/domain/contact/read_back.ts`; fixtures in `tests/unit/pricing/agreement.test.ts`, `quote.test.ts`.

## Planned API
`HeardPrefix = { prefix, segmentsHeard, complete }`; `sourcePrefixForSegments(result, n)`,
`sourcePrefixForWords(result, n)`, `sourcePrefixForHeardText(result, heard)`;
`sourcePrefixForLength` kept returning `HeardPrefix`; the character-comparing `sourcePrefixFor`
removed; `toSsml(result, { marks: true })`; `Segment.spokenContentEnd`, `Segment.speakable`.

## Mutant pins worked out, not run
M28 `"+123 (456) 789 0123"` stays as written, 12 digits render; M30 `"$4111 1111 1111 1111"` equals
its source; M29 a web address over 128 characters with dot-free path parts has no `url` segment; M47
`"ABCD$5.00"` stays; M45 `"$200 -$300"` has no " to "; M43 `"2/2 inch"` stays; M10 a configured
currency with no `minor` (`"KWD 1.500"`) says the plural after "point"; M11 `"$5.00 ABC"` keeps
"ABC"; M02 `"1,050"` with `hundredsAnd` is "one thousand and fifty"; M08 `"-$0.00"` is "zero
dollars"; M19 `"2100-02-29"` invalid, `"2000-02-29"` valid; M20 `"November 17 1999"` takes the year;
M21 `"due 11/21."` with `month_day` is a date; M22 `"+1234567"` not a phone, `"+12345678"` is; M23
`"+123456789012"` in threes; M52 `"3000-01-01"` untouched; M49, M50 `resolveSpeechOptions` throws on
an extra noun key and on a pause token holding letters; M26, M27 replaced by the rebuild: pin the
new boundaries (gap 24 against 25; word gap with 6-digit against 7-digit groups; 13 against 12).

## Order of work
1. Failing pins in new test files (`recognition_evidence`, `review_low`, `protected_runs`,
   `heard_prefix`, `mutants`), red lines recorded. 2. SPR-3 rebuild. 3. SPR-1. 4. SPR-12, SPR-14, the
   SPR-4 note. 5. SPR-2, SPR-10. 6. SPR-9. 7. SPR-15, 18, 19, 20. 8. SPR-7, 8, 11. 9. SPR-13.
   10. SPR-16, 17, 28. 11. Options (`dayParts`, `bareYears`, `\p{Sc}` in symbol keys, frozen
   defaults, `Object.hasOwn`). 12. SPR-5, 6, 21: the API, the 6,000-sentence recovery property, every
   result accepted by the real `matchWordPrefix`. 13. `server_forms.test.ts`. 14. The document and the
   `index.ts` header. 15. The 20 mutants in a scratch copy, the golden diff, `tests/unit/speech`,
   lint, typecheck, boundaries, the report.

Planned to be left, with the reason: "40 lb bag" (noun or adjective is a guess); "R-30", "F-150",
"120V" (digit by digit is never wrong); "Ship to 90210" (no identifier word).
