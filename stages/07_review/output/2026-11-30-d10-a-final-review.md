# Final security review: lane/d10-a `b7ef6d5` (D10 after round 2, D-126) against `main` `4d0e7a0`

Reviewer: a fresh Opus subagent. I wrote none of this code or its tests and did not review the earlier rounds. The review was read-only
in the lane worktree: no edit, commit, checkout or stash. Probes ran with `npx tsx` from the d10 worktree. They imported the lane's
`src` in place and compared it with main's `src/domain/safety` and `provider_card_guard.ts` extract in the scratchpad (`main/`, which is
the same as `mainsrc/`). Mutants ran on a `git archive` copy of the lane in `scratchpad/mut/`, never in the worktree. I used published
test cards and 555 numbers only. Scope: `git diff main...lane/d10-a -- src` (11 files).

**Verdict: merge after fixes.** No lane-only leak exists for a card that stands on its own (whole groups after a phone, or no phone).
But D-126's rule "after a mark, mask the next turn's leading run" takes a caller's phone or address in the next turn with no Luhn
reason at all (F-1, invariant 7, not covered by FL-157). One lane-only leak of a full card remains, by the letter of the rules: a card
that starts inside a phone's last group (F-2). The D-126 claim "no digit beside a mark" does not hold for digits *before* the window
in the same run, and those can be the card's first 4 to 12 digits (F-3, also on main). Time: every path is linear or better than
main, except the guard, which is about 2x main on main's own superlinear input (F-5). No log holds a body, digits or a phone. The
tests are not vacuous on the redaction side (10 of 13 mutants killed). The keep side is unpinned: trail phone atomicity, a keyed
entry after a mark, and the cross-turn mark path each survive a mutant (F-6).

## Findings

### F-1 high (invariant 7): after any mark, the next spoken turn's leading digits are masked, a phone included, with no Luhn window
- Where:
  - `src/domain/safety/redact_card_numbers.ts:494-500` (`splitCardAcross` mark path, the `masked` text built at `:475`).
  - `src/domain/safety/card_stream.ts:445-464` (`CardDigitTrail.push`, the `marked` flag with `leads`, `:419-426`).
  - The single-text form of the same rule is in `masksOf`, `redact_card_numbers.ts:180-182`: the mask runs to the run's end.
- Inputs. Main keeps the phone (and the other digits) in every case below. The lane masks them in CardScreen (what is stored)
  and in the guard (what the model sees):

  | Input (turns) | main CardScreen / guard | lane CardScreen / guard |
  |---|---|---|
  | `["my card is 4111 1111 1111 1111", "416 555 0101"]` | `..., "416 555 0101"` | `..., "[card number removed]"` |
  | `["4111 1111 1111 1111", "416 555 0101"]` | kept | masked |
  | `["my card is 4111 1111 1111 1111", "um 416 555 0101"]` | kept | `"um [card number removed]"` |
  | `["my card is 4111 1111 1111 1111", "1-800-555-0101"]` | kept | masked |
  | `["my card is 4111 1111 1111 1111", "4 boxes please"]` | kept | `"[card number removed] boxes please"` |
  | `["4111 1111 1111 1111", "12 main street please"]` | kept | `"[card number removed] main street please"` |
  | `["my number is 558 555 0194 50740", "416 555 0101"]` (FL-157 chance mark first) | turn 2 kept | turn 2 masked |
  | one text: `"my card is 4111 1111 1111 1111. 416 555 0123"` | `"... [mark]. 416 555 0123"` | `"my card is [card number removed]"` |
  | one text: `"4111 1111 1111 1111, 416 555 0101"` | phone kept (CardScreen) | phone masked |

- The rule is unconditional. Whatever turn follows a mark and starts with digits (or with `um`, `so`, `is`, `it's`, `the rest is` in
  CardScreen) is masked. That covers the receptionist's natural next question ("what's a good number to call you back on?") answered with
  a bare phone. The lead is lost (invariant 7), with nothing in the digits to call it a card.
- The masking chains. A masked turn ends with a mark, so the next digit-led turn goes too. In
  `["my card is 4111…", "416 555 0101", "12 Elm Street", "2"]` the lane's guard masks all three later turns.
- FL-157, as widened by D-126, names "digits said after a masked phone". It does not name a phone, address or quantity said in the
  turn *after a masked card*, or after a card in the same run. No test pins either way: `remainder.test.ts`'s controls cover only
  word-first turns (`"the house is 14"`).
- A smaller inconsistency: CardScreen's `EDGE_FILLER` accepts `it's` and the guard's `leads`/`GAP` does not. So
  `["my card is 4111…", "it's 416 555 0101 for a call back"]` is masked in the stored transcript and sent unmasked to the model.
  This loses nothing to the model, but the stored text and the model's view differ.
- Fix idea:
  - Mask a continuing head only when it can be a card's continuation: at most 18 digits, and not itself a complete phone shape
    (3-3-4, 1-3-3-4, ten or eleven glued digits), unless card words are in it or a Luhn window joins it to the masked digits.
  - The same applies to digits after the window in one run: they continue the card only up to 19 digits past the window's start.
  - Or ask the coordinator to extend FL-157 explicitly to "the next turn's leading digits after any mark, a phone included", with a
    measured rate and a pin.
  - Make `EDGE_FILLER` and `leads` agree.

### F-2 medium (invariant 6, lane-only leak; by the letter of D-122): a card that starts inside a phone's last group is kept whole in every path
- Where: `src/domain/safety/redact_card_numbers.ts:343-349` (`phoneCuts`: only offset 0 or a lead in the phone's groups),
  `complete_phone.ts` `phoneStartAllowed`, `card_stream.ts:227-234` (`phoneAllows`), `tailStarts` `:527-537`.
- Inputs (main redacts the card; the lane keeps all 16 card digits):
  - One text, so the inbound store, CardScreen and the guard: `"call me at 416 555 4242 4242 4242 4242"`. Main single:
    `"call me at 416 555 [card number removed]"`, main guard `"call me at [card number removed]"`. Lane: unchanged in single, CardScreen
    and guard.
  - `"text me at 416 555 4242 4242 4242 4242"`: the same.
  - Two turns: `["call me at 416 555 4242", "4242 4242 4242"]`. Main masks both turns in CardScreen and the guard. The lane masks neither.
- The phone's line number (`4242`) is the card's first group. A window from the phone's first digit fails Luhn, and the card's own
  window "starts inside the phone", so it is refused. The rule as written refuses it, but invariant 6 (and D-118's "invariant 6 wins
  over keeping a phone") says otherwise. The case is uncommon: the card's first four digits must complete a NANP phone with the six
  before them. When a chance phone-start window does pass, the lane masks it all. For example, `"call me at 905 555 4111 1111 1111 1111"`
  gives `"call me at [card number removed]"`.
- Fix idea (fail closed): when a refused window that starts inside the phone is card-shaped (`isCardShaped`, length 14 to 19), mask from
  the phone's first digit. This costs a phone only when a real brand-shaped card overlaps it. Or record it as a named limit with this
  input.

### F-3 medium (invariant 6, also on main; contradicts D-126 / FL-169 "nothing beside a mark"): a card's first 4 to 12 digits stay before the mark
- Where: `src/domain/safety/redact_card_numbers.ts:168-182`. The mask starts at the first chosen window. The longest window wins
  (`groupCuts`), so a 17 to 19 digit chance window that starts at the card's 2nd or 3rd group beats the card's own 16. The earlier groups
  of the same run are kept ("the digits of the run before that start (a phone kept whole) stay" also applies when there is no phone).
- Inputs (lane single text = inbound store = CardScreen, and the same on main):
  - `"4111 1111 1111 1111 00002"` gives `"4111 [card number removed]"`.
  - `"4111 1111 1111 1111. 416 555 0005"` gives `"4111 1111 [card number removed]"` (8 card digits).
  - Over 10,000 phones `416 555 0000..9999` said right after the card (`"<card>. <phone>"`), 1,000 (10.0%) leave 8 card digits in the
    stored text.
  - The guard masks them for the model in the first case only. In stored history it sees `"4111 1111 [mark]"`, which is no window,
    so the model sees 8 card digits too.
  - With more digits after the card, up to 12 can stay (window from the 4th group).
- Not lane-only, but the lane's FL-98 closing text and FL-169 say no digit is left beside a mark. These are card digits, more than the
  first 6 that PCI allows to be shown.
- Fix idea: in a run with no complete phone, mask from the run's first group. In a run with a phone, mask from the phone's end (or from
  the first window if that is earlier). Alternatively extend the mask start back to the earliest start of any Luhn window that overlaps
  the chosen one. Pin both inputs.

### F-4 low: digits of a 1 / +cc lead stay beside the mark
- `"call me at +1 424 242 4242 424242"` gives `"+1 [card number removed]"`, `"call me at 1 424 242 4242 424242"` gives `"1 [mark]"`, and
  `"+44 424 242 4242 4242"` gives `"+44 [mark]"`. This is the single text and CardScreen. The guard leaves only `+`. Main gives the same.
  These are country-code digits, not card digits, but they are digits beside a mark. Nit. Fix: when the window starts at a lead,
  mask from the phone's first digit.

### F-5 low (time): every path is linear or better than main, except the guard at about 2x main's superlinear cost
- Measured on 64K inputs, one run each, machine load about 100+, so the numbers are rough.

  | Pattern | single main / lane | cross-turn main / lane | CardScreen (2 x 8K) main / lane | guard 8 x 8K main / lane | guard one 64K msg main / lane |
  |---|---|---|---|---|---|
  | `call me at 424 242 4242. ` | 6 / 6 | 6 / 3 | 43 / 40 | 40 / 28 | 61 / 34 |
  | `1 ` x 32K | 57 / 62 | **7,038 / 9** | 377 / 296 | 83 / 152 | 864 / **1,859** |
  | `1` x 64K glued (no window) | 1 / 27 | 2 / 2 | 7 / 13 | 22 / 23 | 25 / 29 |
  | phone then `1 ` x 32K | 55 / 77 | 8 / 4 | 288 / 42 | 87 / 187 | not run |
  | phone then 20-digit groups | 2 / 3 | 2 / 2 | 8 / 1 | 33 / 35 | 37 / 47 |
  | `one ` x 16K | 29 / 27 | 1,718 / 7 | 100 / 81 | 32 / 59 | not run |
  | `card ` + 64K glued | 1 / 25 | 3 / 2 | 7 / 13 | 23 / 27 | not run |

  All times are in ms.
- The lane fixes main's O(tail²) cross-turn redactor. `gluedWindow` is O(7 x 19 x n) and scans each group once. `phoneCuts`
  recursion is bounded at 7.
- The inbound path (new, up to 100K bodies) costs at most about 100 ms.
- The guard regression comes from `card_stream.ts:448`: `push` calls `digitRuns(text)` a second time, unconditionally. `digitRuns` is
  quadratic in the tokens of one run (`tokens: [...previous.tokens, token]`, the same on main), so the lane doubles main's cost on one long
  run.
- Turns are bounded at 8K, so the impact is low. Fix: call `digitRuns` only when `marked` is true, or reuse the runs from `screen`.

### F-6 medium (tests): the redaction side is well pinned; the keep side is not, and three mutants survive
- The tests are not vacuous on the redaction side. 10 of 13 mutants are killed (table below), and the preconditions
  (`expectOnlyContinuation`, `expectHoldsCard`, the Luhn checks on the fixtures) guard the frozen inputs.
- Three mutants survive the unit set (card_redaction, card_stream, card_short_answers, number_not_kept, redact_card_numbers):
  - **M6.** `phoneAllows` always returns true, so the live trail and the guard have no phone atomicity at all. The only D-109
    behaviour left in the trail (refuse a window that starts inside a phone, or takes part of one) is unpinned at unit level. Every
    trail test asserts redaction, none asserts a kept phone. `["my number is 416 555 0101", "4242 4242 4242 4242"]` is one keep case to
    pin: main's guard masks the phone, the lane keeps it.
  - **M10.** `marked` ignores `keyed`, so a keypad entry after a mark is masked. A keyed phone after a masked card is kept today (probed),
    but no test pins it.
  - **M3.** `splitCardAcross`'s mark path is disabled. In CardScreen the trail's `marked` path masks the same turns, and no test calls
    `detectCrossTurnCard` / `splitCardAcross` directly on a turn after a mark, or with a lead-in only `EDGE_FILLER` accepts (`it's 1111`).
- No test pins the invariant-7 side of the continuation rule (F-1), nor F-2 or F-3.
- I did not run the integration files under M6 and M10. By their test names, they too assert only redaction.
- Fix idea: add keep pins for M6 and M10, a direct mark-path test for `splitCardAcross`, and pins for F-1 to F-3 once ruled.

## Logs and leaks (asked)
- No log, console, audit or error line was added in the 11 changed files (`git diff … -- src | grep log/console/audit/warn/error/throw`:
  none).
- The inbound audit row holds the channel and the classification only.
- `TrailPush.digits` and `burned_digits` are in memory only, as on main.
- The inbound body is stored as the NFKC text with marks, cut after screening. A cut can only drop text, never expose digits.
- D-3: `stricter(raw, stored)` and `inboundReading` only ever add a hold. They are correct, as the earlier review found.

## Paths checked with no lane-only leak found
- A card said whole after a complete phone (one text, across turns, keypad, guard) is caught: windows start at every group after
  the phone.
- The D-118 case `my number is 424 242 4242 42424299` and its two-turn form are masked with no fragment.
- A keyed phone after a masked card is kept in CardScreen and the guard (`keyed` does not continue the mark).
- A spoken phone after a keyed card is kept.
- Glued 20+ groups are masked whole. Glued 14-19 groups with no card words are kept on both (D-130 / FL-170, accepted). The same goes for
  `call me at +14242424242424242` (17 glued digits, no phone shape): kept by the single redactor and so by the inbound store; the lane's
  CardScreen and guard catch it.

## Mutants (scratch copy, test set: `tests/unit/card_redaction`, `tests/unit/card_stream`, `card_short_answers`, `number_not_kept`, `tests/unit/safety/redact_card_numbers.test.ts`; baseline 448 passed)

The first run had 63 failures in the copy because `references/` was missing. That data was added and the baseline was green
(448 / 448) before the runs below.

| Mutant | Change | Result |
|---|---|---|
| M1 | one-text mask ends at the last window, not the run's end | killed (24) |
| M2 | no glued-group search | killed (4) |
| M3 | `splitCardAcross` mark path off | **survives** |
| M4 | trail `marked` path off | killed (2) |
| M6 | `phoneAllows` always true (no phone atomicity in trail / guard) | **survives** |
| M7 | card words never lift a phone in the trail | killed (5) |
| M8 | `phoneAt` never finds a phone | killed (23) |
| M9 | no 1 / +cc leads | killed (12) |
| M10 | keypad entries continue a mark | **survives** |
| M11 | glued threshold 21 instead of 20 | killed (3) |
| M13 | guard does not normalise full-width digits | killed (1) |
| M14 | windows may start anywhere inside the phone | killed (11) |
| M15 | cross-turn mask stops after the head's first group | killed (8) |

## Not checked
- The full suites, `tests/integration` (inbound, text card screen, HR-5), `tests/postgres` and `pnpm check`.
- The inbound path end to end. It was checked by reading and through `redactCardNumbers` only.
- Other `redactCardNumbers` callers. They inherit F-1 (single-text part), F-2 and F-3 by construction.
- A random fuzz of lane against main over all paths. Only targeted inputs and the one 10,000-phone sweep in F-3 were run.
- The over-masking rate of F-1 in real calls (how often a digit-led turn follows a mark).
- Real transcriber grouping. Parenthesised area codes. Non-NANP phones (they are judged as main, by reading).
- Timing on a quiet machine. The load average was 80 to 150 during the runs.

## Coordinator's ruling (orch-gandalf, 2026-11-30 00:00; D-131)

Round 2 was D10's last (two fix rounds). The review's F-1 (high, invariant 7: the next turn's leading digits are masked after any mark, so
a phone said after a card is lost where `main` keeps it) and F-2 (a lane-only leak: a card starting at a phone's last group is kept) mean
D10 parks here and stays out of `main`; the work stays on `lane/d10-a`. A redesign for a new unit (Bobby's or the CTO's call):
- continuation across turns masks only digits that could still be the same card (joined with the masked run, within 19 digits of the
  window's start, with no complete phone among them); a complete phone in a later turn is never masked by continuation (F-1);
- a window that starts inside a phone's last group and passes Luhn is redacted, as on `main` (F-2; fail closed);
- the digits of the same run before a mark are masked too (F-3), and a `+1` / `1` / `+cc` prefix beside a mark goes with it (F-4);
- tests that kill the three surviving mutants (F-6); qa's D10-Q3 edge tests feed the new unit.
