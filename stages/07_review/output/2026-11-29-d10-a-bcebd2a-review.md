# Security review: lane/d10-a `bcebd2a` (D10 fix round 1, wip), against `1f2ab78` and `main` 4d0e7a0

Reviewer: a fresh Opus subagent. I wrote none of this code or its tests. The review was read-only: no edit, commit or checkout in either
worktree. Probes ran with `npx tsx` from the d10 worktree. They imported the lane's source in place and compared it with an extract of main's
`src/domain/safety/` and `provider_card_guard.ts` (`git archive 4d0e7a0`) kept in the scratchpad (`probe/`, `main/`). I used published test
cards and 555 numbers only. No suite was run.

**Verdict: do not merge.** Three lane-only leaks put card digits in front of the model and into the transcript where main removes them
(R-1, R-2, R-3). R-1 and R-2 are exactly what D-118 and D-119 now forbid. R-3 and R-4 are new: the implementer's 20,000-case probe did not
report them. D-2 holds for the single-text redactor but not for the live trail (R-5). D-3 is correct.

## Findings

### R-1 blocker: a card whose end falls inside a spoken group is kept (D-118's own case), in one text, across turns and in the trail
- Where: `src/domain/safety/card_stream.ts:203-206` (`phoneAllows` takes a window only where a group ends). `src/domain/safety/redact_card_numbers.ts:128-147`
  (`windowEnd`: windows only on group boundaries, and the windows that start inside the phone, which main used, are now refused). `splitCardAcross` `:290-309` (the same).
- Failing inputs (main redacts the card, the lane keeps every digit):
  - One text: `my number is 424 242 4242 42424299`. Main: single `my number is 424 [card number removed]`, CardScreen the same, guard
    `my number is [card number removed]`. Lane: unchanged in all three, and the same in the inbound-text path (`redactCardNumbers`).
  - Two turns: `["my number is 424 242 4242", "42424299"]`. Main redacts both in `detectCrossTurnCard`, CardScreen and the guard. The lane redacts neither.
  - Three turns: `["my number is 424 242 4242", "4242", "4299"]`. Main's guard redacts all three, and main's CardScreen redacts the first two. The lane redacts none.
- Fuzz result (3,000 random cards whose first 10 digits are a NANP phone, card-shaped, said in one text, 1 to 3 more turns, or keypad): with the
  card ending on a group end, there were 0 lane-only leaks. Every leak of a card-shaped card had a card end glued to more digits.
- Fix idea: see "D-118 / D-119, minimal implementation" below.

### R-2 blocker: a Luhn window that holds the whole phone is kept unless it is card-shaped (conflicts with D-119; CTO m-2)
- Where: `src/domain/safety/complete_phone.ts:121` (`isCardShaped` in `phoneWindowAllowed`) and `card_stream.ts:202`. The header of
  `card_brands.ts:3-7` ("never to decide that digits are kept") is broken by both.
- Failing inputs (main redacts, the lane keeps):
  - `call me at 650 555 0123 4242422`: a 17-digit 6-prefix Luhn number (UnionPay issues 16 to 19). It is kept in the single text, CardScreen, the guard and the inbound store.
  - `["call me at 650 555 0123", "4242422"]`: both turns are kept by the lane, and main redacts both.
  - With random lengths in the fuzz, about one case in three with a phone-led card was a lane-only leak of this kind (14, 15, 17 or 18-digit Visa,
    Mastercard and Discover prefixes).
- Fix idea: replace `isCardShaped` with `passesLuhn` in both places. This makes the pinned "kept whole" ZIP, amount and address tests wrong (R-6).

### R-3 blocker: the run-together forms `1NXXNXXXXXX` and `+1NXXNXXXXXX` have no "right after its 1 / +cc" start in the live trail
- Where: `complete_phone.ts:77` and `:81-82` (`shapeOf` returns `lead: 0` for a single group of 11 from 1, and for `+` with 8 to 12 digits) and
  `card_stream.ts:160` (lead offset 0). The only allowed start is then the `1`, and a window starting at the area code counts as "inside the phone".
- Failing inputs (main redacts both turns in CardScreen and the guard, the lane keeps both):
  - `["my number is +14242424242", "424242"]`
  - `["my number is 14242424242", "424242"]`
  - In one text, `my number is +14242424242 424242`: main's CardScreen and guard redact it, the lane's keep it. Main's single-text redactor misses it too, because the window does not start on a group boundary.
- The D-1 ruling and D-118 both say "or right after its 1 / +cc group". The joined form is what a smart-formatting transcriber is likely to write.
- Fix idea: make the phone's lead a set of digit offsets. For a group of 11 from `1`, allow {0, 1}. For `+` and one group, allow {0, 1, 2, 3}: the cc length is unknown, so fail closed.
  `PhoneSpan.lead` becomes `leads: number[]`, and `phoneAllows` accepts a start at `phone.start` or any lead.

### R-4 major: card words said after the phone do not lift its atomicity in the trail (a stale phone)
- Where: `card_stream.ts:423-429` (`phones` is decided only when a piece is pushed) and `:447-448`, `:189-209` (`about` is not passed to
  `phoneAllows`). The header `card_stream.ts:52-54` says "Not when the input or the live digits are about a card". `splitCardAcross` does honour
  that (`hasCardWords(before) || hasCardWords(after)`, `redact_card_numbers.ts:282`). The trail does not.
- Failing inputs (card 4242424242424242 starts at the phone's 4th digit; main redacts all of it in CardScreen and the guard; the lane keeps every digit in both):
  - `["my number is 555 424 2424", "242", "424242 that's my card"]`
  - Two turns, guard only: `["my number is 555 424 2424", "242424242 is my card number"]`. The lane's CardScreen catches this one through `splitCardAcross`. The lane's guard keeps it, and main's guard redacts it.
- The window starts inside the "phone", so a literal reading of D-118's last bullet lets it through. By the lane's own definition, though, there is
  no phone once card words are live. This needs the coordinator's word, and I recommend the stricter reading.
- Fix idea: in `push`, when `about` is true (and also on `hasCardWords` of any live piece, because `ABOUT_A_CARD` is narrower than `CARD_WORDS`), judge
  every window without phones: pass `about` into `completed`, and from there into `phoneAllows`, which returns true.

### R-5 minor: D-2 is not met in the live trail; `phoneAllows` is O(windows × phones) and rebuilds the ends set per window
- Where: `card_stream.ts:189-209`, called for every Luhn window at `:325-327` and every shaped window at `:280`.
- Measured with `"call me at 424 242 4242. "` repeated:

  | Text length | Guard, main | Guard, lane | CardScreen, main | CardScreen, lane |
  |---|---|---|---|---|
  | 8K | 5 ms | 23 ms | | |
  | 64K | 41 ms | 1,198 ms | 887 ms | 2,068 ms |

  The guard runs over the whole history before every model request. Turns are bounded at 8K (`MAX_TURN_TEXT`), so this is low impact.
- The pinned D-2 test (`phone_atomic.test.ts:205`) covers only `redactCardNumbers` with `"1x"`.
- The single-text redactor is linear: 200K characters on 5 adversarial patterns (many phones, one-digit groups, a 200K-digit group) gave the lane 3 to 67 ms against main's 3 to 70 ms.
- Fix idea: once per `completed()` call, map each joined digit to the phone that covers it, then test a window in O(1). R-1's fix also drops the ends set.

### R-6 minor: frozen lane tests encode the opposite of D-118 and D-119, and m-4 is still open
- These pins expect a Luhn window from the phone's first digit to be kept. Each asserts `passesLuhn(joined)`, so each flips under D-118 and D-119:
  - `tests/unit/card_stream/complete_phone.test.ts:66-100`: six single-text "kept whole" cases (ZIP, amount, address).
  - `complete_phone.test.ts:255-290`: three CardScreen "nothing is redacted" cases.
  - `complete_phone.test.ts:340`: `extension 1007`.
  - `complete_phone.test.ts:361-380`: the spoken halves, "the phone is kept". The 18-digit `416555010642424242` passes Luhn.
  - `tests/integration/follow_ups/inbound_card_screen.test.ts:538`: the ZIP stored as it came.
  - `tests/integration/http/text_card_screen.test.ts:189`: "the model sees both".
- The N1 reference model (`tests/unit/card_redaction/n1_reference.ts`) must take the same rule.
- m-4: `card_short_answers.test.ts` and `number_not_kept.test.ts` still carry only the `BARE` variants. Under D-118 the `GIVEN` variants should match main again; add them back as extra cases.
- What D-118 and D-119 together mean: the only behaviour left of D-109 unit 2 is refusing a window that starts inside a phone, or takes part of
  one. The ZIP, amount and address protection that unit 2 was built for goes back to main's behaviour. Bobby should know that before the test author flips these.

### R-7 nit: a window that starts before the phone and holds all of it needs an explicit ruling
- `my unit is 4106, call me at 416 555 0101`: main's CardScreen and guard redact both runs (a chance 14-digit Luhn window across words). The lane keeps both (`card_stream.ts:200`).
- D-1 says "starting at its first digit ... or none of it", which means refuse. The D-118 bullet ("refuses only for a window that starts inside a phone or takes only part of it") reads as redact.
- This can happen only in the trail. In one text and across turns a phone is found only at the start of a run.

### R-8 nit: D-3 `stricter()` keeps the raw reading for a reading that is not a hold
- `inbound_messages.ts:125-129`. For `help` against `other` the row can say the raw reading while the engine reads the stored body. Neither is a hold, so this has no effect.

## D-2 and D-3 (asked)
- **D-2, the 40-character look-back (`complete_phone.ts:46-65`), is correct.** A `PHONE_LEAD` match is at most 9 + 24 = 33 characters ending at
  `at`. Its leading `\b` reads the character before the word, which is at index `at - 34` or later, still inside the 40-character slice. So the slice reads the same as the whole prefix.
- `CARD_WORDS` is read once per text (`spansOf`, `pieceOf`).
- `findCardSpans` stays O(7 × 19 × groups).
- `splitCardAcross` is still O(tail²) through the `tail.slice(from).join` loop. That is the same on main, so it is not this lane's doing.
- The trail is not linear (R-5).
- **D-3 is correct.** The engine holds max(words(stored), recorded) (`stops.ts` `inboundReading`), with over_long taken from the stored length
  (`claim_attribution.ts:65`). The row records max(raw, stored-with-length). For a hold these are equal in every direction I checked:
  - The mark adds words, so 6 words become 8: still held as uncertain.
  - A card in single-digit groups (17 words) becomes 4 words: now uncertain, and recorded as uncertain.
  - NFKC pushes the stored body past the bound: uncertain, and the owner can clear it.
  - Redaction pulls the stored body under the bound: uncertain from the raw reading, and clearable.
- `clearUncertainStop` therefore never meets an engine hold that the row disagrees with.

## Logs and leaks of digits (asked)
- No new log, console, audit or error line in the 8 changed source files carries a body, digits or a phone.
- The audit row holds the channel and the classification only.
- `TrailPush.digits` and `burned_digits` hold digits in memory only, as on main.
- The inbound path stores the NFKC text (n-2, still true).
- The inbound path is strictly better than main, which stores bodies unredacted. Its leaks are R-1 and R-2 relative to main's redactor.
- Other `redactCardNumbers` callers inherit R-1 and R-2 by construction: call turns, finalize transcripts, spool, website submissions, resale, tool invocations.

## D-118 / D-119, minimal implementation on top of bcebd2a (no code written)
1. **`complete_phone.ts`, `phoneWindowAllowed`.** Replace `isCardShaped(digits)` with `passesLuhn(digits)` (D-119). Keep `to >= phone.groups - 1`; it is vacuous at 13 or more digits.
   Add the digit-level leads from R-3 to `PhoneShape`.
2. **`redact_card_numbers.ts`, `windowEnd`.** When `phone.groups > 0` and `from` is the phone's start group (0, or the lead group), do not return
   -1 when the joined digits overshoot `count`. Luhn-test the first `count` digits and return `to`, the group that holds the last digit. The span then
   covers that whole group, which fails closed. The greedy order (longest first) stays.
   - Give the span the window's own digits, so `cardNumbersIn` names the card (for withdrawal) rather than the whole groups. Otherwise
     `isCardShaped` fails and a saved number made from the card is not withdrawn.
   - Change the N1 reference model the same way.
3. **`redact_card_numbers.ts`, `splitCardAcross`.** For `from` at the phone's start or lead, test every prefix of 13 to 19 digits as the head groups are
   added, not only the group-aligned totals, and check before the `> MAX_CARD_DIGITS` break. Cut to the end of the head group that holds the last digit. Use Luhn alone.
4. **`card_stream.ts`, `phoneAllows`.** Drop the `isCardShaped` and `ends.has(end)` checks. Allow an overlapping window if and only if it starts at
   `phone.start` or a lead and ends at or after `phone.end`. `luhnWindows` already tests Luhn; `shapedWindows` and `cardWindows` keep the shape test only to name cards.
   - `Piece.ends`, the keypad per-key ends, and the `kind` plumbing (`card_screen.ts:67`, `provider_card_guard.ts:35-39`) then become dead and can be reverted.
   - Add R-4: ignore phones when `about`. Add R-5: an O(1) phone lookup.
5. **What is hard.** The code change is small. The work is the test flips in R-6 and the loss of unit 2's purpose: in the trail, phone plus ZIP,
   amount or address gets burned by chance about as often as on main, about 10% per window length that fits. Single-text windows that end inside a
   group are new to the finder (main never had them), so the N1 equivalence proof needs the matching change in its model.

## Not checked
- The full suites, `tests/postgres` and `pnpm check`.
- The two sweep files that failed at about 800 s, and the 3 batches that were not run.
- Real transcriber grouping of spoken cards and of E.164.
- Digit words and full-width digits next to a phone. By reading, `ASCII_DIGITS` makes these fail safe: no phone, judged as main.
- Parenthesised area codes `(416) 555-...`. By reading, there is no phone and they are judged as main.
- End to end through POST /v1/text/messages, or the other `redactCardNumbers` callers (by construction only).
- Mutants: I ran none.
- Whether `parseEvent` is ever fed an unbounded stored body (the MAX+1 character): this is the same as on main.

## Coordinator's rulings on this review (orch-gandalf, 2026-11-29 22:35; D-122, coordinator's, not Bobby's)

- R-1, R-2: D-118 and D-119 as written. R-3: the run-together forms (`1NXXNXXXXXX`, `+1NXXNXXXXXX`, `+cc...`) get the same "right after its
  1 / +cc" start as the spaced forms, in every path, the live trail included. R-4: the stricter reading: card words anywhere in the turns
  the trail holds lift a phone's atomicity (no window is refused for it). R-5: required: the live trail is linear (a once-per-call digit to
  phone map), pinned by a 64K test bounded against `main`. R-6: the test author flips the pins that encode the opposite and adds m-4's
  GIVEN cases. R-7: a window that starts before the phone and holds all of it is redacted when Luhn-valid, as on `main` (it neither starts
  inside the phone nor takes only part of it). R-8: no change.
- Consequence, sent to Bobby (needs-bobby): with D-118 and D-119, D-109's second unit keeps only one behaviour (a window that starts inside
  a phone or takes part of it is refused); a phone followed by digits whose joined window passes Luhn is masked, as `main` does today.
  The alternative (CTO m-2 option b: keep the brand-shape test, widen the 6-prefix lengths to 16 to 19, and record a named limit) is
  not taken unless he says so.
