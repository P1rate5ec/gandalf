# RD-2 rule table: independent check against invariants 6 and 7 and D-132

Document: `docs/design/2026-11-30-redaction-v2-rules.md` on `lane/rd2` at `e9d460c` (126 rows). Reviewer wrote none of it. This was a
read-only check. The probes are throwaway scripts in the scratchpad under `rd2check/`:

- `mine.mts`: my own model of sections 2 and 3 as written, built without the author's `ref.mts`.
- `mine2.mts`: the same model with the option switches used for the measurements below.
- `rates.mts`: seeded rates, 1,500 to 3,000 draws per row.
- `h.mts`: runs main's `redactCardNumbers`, `CardScreen` and `guardCallerCardTexts` (the `4d0e7a0` extract) side by side.
- `p1.mts` to `p15.mts`: single-input probes.

## Verdict

**Ready after the listed changes, and not before.** The expected outputs are right for the rules as written. I recomputed about 75 rows
with my own model and they all match. That includes every F-1 row (RD-06 to RD-15), the F-2 rows (RD-42 to RD-44), the R3-1 rows (RD-N01 to
N05, N23) and the R3-2 rows (RD-N07 to N13).

The rules themselves have four invariant-6 defects:
- Three of them keep card digits that main's live trail and provider guard remove today: changes 1, 2 and 3.
- The fourth leaves a whole Luhn window visible with no 6/7 conflict at all: change 4.

The note's default also hides the lead's call-back number where a safe alternative exists (change 8).

Changes 1 to 5 change the rules. After them, every row must be re-run through the reference model, and a non-author must re-check the rows
that flip before qa freezes anything.

## What I measured (phone lost / card digits left / glued numbers masked)

`main G` is the guard, the last check before the model. Columns: main TR, main G, the table as written, and P. P is the rules after changes
1 to 5 (P is measured with a conservative barrier; see change 4).

| Scenario (random draws) | main TR | main G | table | P |
|---|---|---|---|---|
| phone + ZIP, one text | 48.9% | 48.9% | 28.5% | 30.1% |
| phone, then ZIP next turn | 48.9% | 48.9% | 28.5% | 30.1% |
| two phones (comma / "or") | 98.3% | 98.3% | 0% | 0% |
| card then phone (one text / next turn) | 27.1% / 0% | 100% / 0% | 0% | 0% |
| phone then card (one text / next turn) | 27.8% / 0% | 100% / 99.8% | 0% | 11.9% |
| "my unit is NNNN, call me at <phone>" | 27.0% | 27.0% | 0% | 27.0% |
| "I need N boxes of NN by NN, call me at <phone>" | 0% | 0% | 0% | 0% |
| **card left:** card split by one word ("wait", "sorry") in one turn | 0% | 0% | **100%** | 0% |
| **card left:** "it's 9" + card glued into its first group | 8.6% | 0% | **59.3%** | 0% |
| **card left:** Amex said 3-3-4-5, then a second card in the run | 6.4% | 0% | **80.2%** | 0% |
| **card left:** Visa said 3-3-4-6, then expiry and CVV in the run | 0% | 0% | **7.4%** | 0% |
| **card left:** card regrouped so it starts in a phone's last group | 37.6% | 0% | **18.5%** | 0% |
| **Luhn window left whole:** phone + ZIP, 5 digits, then a card | 0% | 0% | **10.6%** | 0% |
| glued 14 / 17 / 19-digit numbers masked | 27.5 / 80.0 / 94.8% | same | 19.0 / 40.3 / 51.2% | 27.5 / 80.0 / 94.8% |

## Changes (numbered; each says what is wrong and what the table must say)

1. **RD-85 and FL-173 (invariant 6 regression).**
   - What is wrong: "ref 94111111111111111" and "my card is 94111111111111111" are kept in every path. Main TR and G mask both today.
     The same root (windows start only at group starts) leaks a card glued into its first spoken group, "it's 94111 1111 1111 1111": 59.3%
     of random cards, against 0% on main G. It also leaks a card that STT regroups to start inside a phone's last group: 18.5%.
   - The table must say: a window starts at every digit that is not strictly inside a complete phone. Inside a complete phone it starts
     at its group starts and right after its lead, as now, plus at any offset where the window is card-shaped. Card shape here only adds
     masking.
   - RD-85 becomes `ref [M]` in all paths. Delete FL-173.
   - Add rows: `it's 94111 1111 1111 1111` gives `it's [M]`; `416 555 0104 111 1111 1111 111` gives `[M]`.
   - Cost: glued numbers in TR and G stay exactly at main's level. Phone + ZIP rises from 28.5% to 30.1%.
   - D-130's "window from the group's first digit" was meant as the narrower T1 rule. It must not narrow TR or G below main.
2. **RD-53, RD-54 and FL-174 (invariant 6 regression; this also reverses D-122 R-7, which Bobby confirmed via CTO).**
   - What is wrong: under the table, `my card is 4111 1111 wait 1111 1111` and `4111 1111? 1111 1111` are kept in every path, so the model
     sees the whole card. Main TR and G mask them. A card split by any ordinary word is lost 100% of the time.
   - The table must say: within one item, two digit runs separated by ordinary words or `!` / `?` belong to one run when each holds 4 or
     more digits. A window may cross the word. Continuation may not.
   - RD-53 becomes `my unit is [M], call me at [M]`. RD-54 becomes `my unit is [M], call me at [M]` → `[M]`. The R-7 pins stand.
   - RD-69 and RD-71 are unchanged ("12" and "14" have fewer than 4 digits).
   - Replace FL-174 with the real residual, which main shares: a card split across items by a non-filler word ("my card is 4111 1111" →
     "wait 1111 1111") is kept. Add it as a row.
   - Cost: "unit NNNN, call me at <phone>" is 27.0%, the same as main TR and G.
3. **Rule B, RD-04/05/45 to 52 and FL-175 (invariant 6 leak; FL-175 is mis-stated as "not measured, needs two 13+ windows").**
   - What is wrong: B drops the real card when the card is said in phone-shaped groups and another whole window follows.
     - `my card is 378 282 2463 10005, 4111 1111 1111 1111` gives `my card is 378 282 2463 [M]`, keeping 10 Amex digits. That happens to
       80.2% of random Amex. Main G: 0%.
     - `my card is 424 242 4242 424242, 12 27, 123` keeps `424 242 4242` in 7.4% to 10.1% of expiry and CVV draws.
   - The table must say:
     - B never drops a card-shaped window that starts at a complete phone's first digit or right after its lead. That is D-118's rule.
     - A card-shaped window that starts inside the phone and crosses its last digit is dropped only when a card-shaped window starts exactly
       at the phone's end, or a complete phone follows it directly.
     - Every other window keeps B as written, subject to change 4.
   - Add both inputs as rows: each gives `my card is [M]`.
   - Consequence (Q2): RD-04, RD-05, RD-49, RD-51, RD-52 and RD-59 flip to "phone masked". They hold card-shaped windows from the phone's
     first digit: `4165550101411` (Visa-13), `4165550101411111`, `4165550106424242` and `4165550106424242424`. That is 11.9% of random
     phone-then-card inputs, as D-118 and D-126 (`call me at [M]`) require. RD-45, RD-46, RD-47, RD-48 and RD-50 keep the phone.
   - Rewrite FL-175 with these figures.
4. **Rule B can leave a whole Luhn window visible (a rule 6 breach that is not a 6/7 conflict).**
   - What is wrong: with the author's own `ref.mts`, `["609 555 0140 54223", "07013", "4783 6664 4904 2848 4458 3930 8423 9167"]` keeps
     turn 1 whole. `609555014054223` is a 15-digit Luhn window and nothing of it is masked. Measured: 10.6% of such draws.
   - Cause: B's trigger ("the digits after the phone hold a whole window") may sit anywhere after the phone. The dropped window's
     non-phone digits (the ZIP) are then covered by nothing.
   - The table must say: B drops a window that crosses a phone's edge only when every digit of it outside that phone stays masked. That
     cover can come from windows that cross none of that phone's edges and are themselves taken, plus their continuation, or from a
     directly adjacent complete phone.
   - The trigger must be defined so it is not circular. The sentence "B never keeps a digit of a window that is itself masked" defines
     nothing and should be replaced.
   - Add the row above, with expected `[M]` → `[M]` → `[M]`.
   - With the order defined properly, RD-14's second phone stays kept. My P figures use the stricter "phone-free windows only" cover, so
     they are an upper bound on the loss.
5. **RD-66 and RD-75 / FL-176 (contradicts fixed rule 4 and D-126; the conflict with rule 3 is not stated).**
   - RD-66, what is wrong: it keeps `it is [M] 11` and `it is [M] 1111` beside the mark in one run. Main G masks them, and the D-126
     pins expect `it is [M]`. No Luhn window from any offset holds those digits, so this is not a card leak, but it breaks rule 4 as
     written.
   - RD-66, the table must say: in one item, the whole separator-run beside a mark is masked, up to an untouched complete phone (rule 4).
     The 19-digit bound of rule 3 applies across items and ordinary words.
   - RD-66 becomes `it is [M]` in both forms.
   - RD-75, what is wrong: the "4" of `45` lies inside the Luhn window `111111111111111114` (from digit 3, 18 digits).
   - RD-75: after change 1, `45` gives `[M]` (qa's RED stands).
   - FL-176 shrinks to "digits past the 19th, in a later item or after an ordinary word, that no Luhn window holds".
6. **Phones said alone in their own turn (invariant 7; "said alone" is undefined).**
   - What is wrong: RD-15, RD-24 to RD-26, RD-39 to RD-41 and RD-43 mask a phone said alone in its turn because later items complete a
     window. This is D-118's direction and the same as main TR and G, so it is acceptable.
   - Section 2 must define rule 5's "said alone" as "in a run with no other digits".
   - FL-171 must say plainly that it covers these phones.
   - Add a row for the fallback that invariant 7 needs: a masked, unconfirmed number is asked for again (S-1's `burned_digits`), or the
     caller ID is kept for the call-back. No row covers this now.
7. **FL-171 size.**
   - The figures are correct: I get 28.0% to 28.5%, and 30.1% after change 1.
   - Bobby accepted "about 1 in 10" in D-122. The table should state:
     - T1 and inbound texts rise from main T1's 10.5%.
     - TR and G fall from main's 48.9%.
     - The cause is D-118 and D-119: windows from the phone's first digit that end inside the ZIP. That cannot be reduced without breaking
       those rulings.
   - Show the figure to Bobby. It does not block the REDs.
8. **The note rows: RD-N07 to N13, N18, N30, and FL-178 (avoidable invariant-7 loss; the default contradicts D-124 C-1/C-2 and D-129).**
   - Hiding the caller's free text first leaves no Luhn window in the shown text, so invariant 6 holds and there is no 6/7 conflict.
   - The order must be:
     1. Hide the caller's free text first.
     2. Then hide the extension, when the number plus the extension holds a window (C-2).
     3. Hide the number only when it holds a window by itself, with any printed `+cc` (D-116).
   - The rows then read:
     - N07, N08, N13: name hidden, number shown.
     - N09: product hidden, number shown.
     - N10, N11: name hidden, number or caller ID shown.
     - N12: name and product hidden, number shown.
     - N18: extension not shown, number shown.
     - N30: name hidden, number shown.
   - N15, N16, N17 and N20 to N24 are unchanged. N15 and N16 have no window over the printed digits (checked).
   - FL-178 becomes the free-text and extension limit. The lead's number is never hidden for another field's digits.
   - The listed `caller_digits`, `whole_text` and `extension` test changes "if Q3 keeps the default" drop out.
9. **The spec and `ref.mts` disagree.** Say which one governs, and align the other.
   - The spec's edge filler includes `(` and `)` (the separator list). `ref.mts`'s EDGE omits them.
   - `ref.mts` limits edge filler to 24 characters. The spec says nothing.
   - `ref.mts` also accepts "rest is", "and the rest is" and "then" as edge filler, beyond the spec's list.
10. **Q1's cost line is wrong.** "Two phones joined by 'or' in 98.5%" is main CardScreen, which has no B. With B, main's reach gives
    0.0%, measured.
11. **Testability.**
    - Rate rows (RD-29, RD-88, RD-N05, RD-N18, RD-N30) need the generator, seed, N and a tolerance.
    - RD-92 and RD-93 need a numeric bound: input sizes, and at most k times main's time.
    - RD-30, RD-N22 and RD-N25 need literal inputs, not "the Diners, JCB … of `phone_atomic`", "spread so that no seven stand together" or
      "the `cut_recheck` cases".
    - RD-63 and RD-91 must name their code points (U+00A0, U+2009, U+0662, U+FF0F, U+200B). They are invisible in Markdown.
    - Note rows need the exact expected strings, or the exact hidden words per field.
    - RD-N01 needs the year and the time zone.
    - RD-N19 is a test fix, not a rule row. Mark it as such.

Main's own live trail also leaks a little: RD-52 leaves `4242 4242`, and a card plus expiry leaves digits in 9.8% of draws. The table
fixes both. Keep those rows.

## Open questions

- **Q1: mostly not Bobby's.**
  - For TR and G, main's reach is required, because a narrower reach regresses invariant 6 and reverses R-7. Take changes 1 and 2.
  - Bobby's part is only whether T1 and inbound texts (also web forms and tool arguments) may stay narrower to spare order numbers. That
    choice is glued 17-digit numbers masked 40% versus 80%. It would not regress main T1.
  - Safe default: one rule set in every path. T1 also guards finalised transcripts and the spool.
- **Q2: B is needed, and it is unsafe as written.**
  - Without B, 86% to 88% of phones beside a card are lost.
  - The constrained B of changes 3 and 4 is not optional.
  - Bobby's part: whether a phone said just before a card is kept when a card-shaped window starts at that phone (11.9% of such phones,
    and the F-6 M6 keep pin). Keeping them reopens the leaks of change 3.
  - Safe default: mask them (D-118, "6 wins").
- **Q3: not Bobby's.**
  - Default: free text first, then the extension (change 8). The shown text then holds no window, and the lead's number stays.
  - Bobby only needs to rule if he wants rule 4 applied literally to the note. That would cost 18.3% of call-back numbers beside a
    4-digit name.

## Re-check of revision 2 (`lane/rd2` `0e2e807`, 138 rows, `rd2/ref2.mts`)

New probes are in `rd2check/`:
- `q1.mts`: changed rows run through `ref2.mts` and through my own model;
- `q2.mts` and `q3.mts`: FL-174 and FL-176 run against main;
- `q5.mts`: the cost of Q2(b).

### 1. The 11 changes

All 11 are applied as asked. I re-ran 36 changed and new rows through `ref2.mts`, and all 36 match the table:
- RD-04, 05, 14, 49, 51, 52, 53, 54, 59, 66 (both), 69, 71, 75, 85 (both);
- RD-45 to RD-48, RD-50, RD-27, RD-28;
- RD-97, RD-99 to RD-106, RD-108;
- RD-06, RD-15.

My own model gives the same 36 outputs with two small differences, and both are in my model, not the table:
- RD-59: my model leaves the `(` before the mark. Revision 2 now puts the `(` into the mark, which my model does not do.
- RD-14: my model's simpler barrier also masks the second phone. Revision 2's ordered B5 keeps it, and that is correct: the Maestro window's
  other digits are covered.

How each change landed:

| Change | What revision 2 does | Status |
|---|---|---|
| chk-1 | windows start at any digit (FL-173 withdrawn) | applied |
| chk-2 | word joins of 4+ digits | applied |
| chk-3 | B2 and B3 | applied |
| chk-4 | B4 cover and B5 order | applied |
| chk-5 | rule 4 inside one separator-run | applied |
| chk-6 | "said alone" defined; RD-98 fallback row added | applied |
| chk-7 | FL-171 figures | applied |
| chk-8 | note order G1 to G3 | applied, with one addition |
| chk-9 | the spec governs over the model | applied |
| chk-10 | Q1 figures | applied |
| chk-11 | generators, code points, exact strings | applied |

The chk-8 addition: G2 hides the whole number when a card-shaped window starts at its first printed digit (RD-N17, N18). That is Q2(a)'s
principle applied to the note. It is acceptable, and Bobby's Q2(a) answer should cover it too.

### 2. FL-174 and FL-176 against main

**FL-174 still holds two invariant-6 regressions.** In both, main's live trail and provider guard mask the whole card, and revision 2
keeps it in every path.

- **(a) A short aside between the parts of a card** (main's S-1 rule):

  | Input | Main (live trail and guard) | Revision 2 |
  |---|---|---|
  | `4111 1111` → `I have 2 decks` → `1111 1111` | `[M]` → `I have 2 decks` → `[M]` | all three kept |
  | `my card is 4111 1111` → `hold on 1 second` → `1111 1111` | masked the same way | kept |
  | `4111 1111` → `give me 2 minutes` → `1111 1111` | masked the same way | kept |
  | `my card is 4111 1111` → `about 3 of them` → `1111 1111` | masked the same way | kept |

  **The rule must say:** while a run is live, an item whose digits number 1 or 2 and that holds no card word neither joins the run nor
  breaks it. Windows are also tried with such items left out, as main's second join does.

  **Add these rows**, each with expected output `[M]` → unchanged → `[M]`:
  - `4111 1111` → `I have 2 decks` → `1111 1111`
  - `my card is 4111 1111` → `hold on 1 second` → `1111 1111`
- **(b) A count word in a lead-in.**

  | Input | Main | Revision 2 |
  |---|---|---|
  | `my card is 4111 1111` → `the last eight are 1111 1111` | `my card is [M]` → `the last [M] are [M]` | kept |
  | the same with `the last eight digits are` | masked | kept |

  Revision 2 reads "eight" as a digit, and that digit breaks the card.

  **The rule must say:** while card words are live, these are counts, not digits:
  - a lone digit word right after last, next, first, other or final (main's `isCount`);
  - the words two, three, four, five, six or eight in the lead-in before an item's digits (main's `ledIn`).

  **Add this row:** `my card is 4111 1111` → `the last eight are 1111 1111`, expected `my card is [M]` → `the last eight are [M]`.

**What FL-174 may then name:** only splits that main keeps too. I checked these, and main keeps every one:
- "wait 1111 1111";
- "sorry the rest is 1111 1111";
- "hold on 1111";
- "it ends 1111";
- "ends in 1111";
- "the next ones are 1111 1111";
- "the other four are … / and the final four are …".

**FL-176 is a true limit, not a regression.**
- RD-105, `my card is 4111 1111 1111 1111 for 1111 boxes`: main's T1 and live trail keep the `1111` as the table does. Main's guard masks it,
  but only because the guard masks every run of an input it touches. No Luhn window from any start reaches those digits (checked), so no
  card digit is kept.
- RD-106: main keeps both `159` and `four five`. The table masks more than main here.
- The tail `→ 1111 → 1111`: main keeps both items. The table masks the first and keeps the second, which no window holds.

### 3. Q2(b): two adjacent complete phones

Setup: my model with revision 2's rules, 4,000 draws, seed 11. Each figure is the share of two-phone utterances that lose a phone (in
practice both). The figures are the same for a comma, for "or", and across two turns.

| Rule for a Luhn window across two adjacent phones | 555 phones | random NANP phones |
|---|---|---|
| keep (revision 2's default) | 0.0% | 0.0% |
| **mask (D-132 rule 7 read literally)** | **86.6%** | **83.8%** |
| mask only when the window is card-shaped | 40.6% | 37.5% |
| mask only a card-shaped window that starts at a phone's first digit or lead | 13.4% | 11.2% |
| main, live trail and guard (for comparison) | 98.5% | 97.9% |

What masking costs:
- **In speech it is no regression against main.** Main already loses 98% of these pairs.
- **In the call note it is a large cost to invariant 7.** All caller fields are one run, so a note that prints both a saved number and a
  caller ID (RD-N23) would hide the call-back number in about 84% to 87% of notes. That is worse than the 51.7% page loss that blocked R3-1.
  I see no realistic invariant-6 risk across those two fields. One is the network's caller ID; the other is a number the caller confirmed
  on read-back.

Is any narrower rule safe for invariant 6?
- **Card-shaped only** is the narrowest rule that never leaves a card-shaped window visible. It keeps Luhn-only windows, which relaxes D-119
  ("Luhn alone"). That is Bobby's call.
- **The phone-start variant is not safe.** It can leave visible a card-shaped window that starts inside the first phone.
- **Keep** can leave any window visible.

What the table must say:
- **Default: mask** (rule 7). Then RD-27, RD-28 and RD-N23 flip to "masked", and FL-175(b) is restated with the 86.6% and 83.8% figures.
- If Bobby wants the alternative, offer "card-shaped only", for speech and the note alike.
- Also offer, as a separate choice for Bobby: in the note, the saved number and the caller ID are not joined to each other. They are still
  joined to the free-text fields.

### 4. Verdict

**Not ready for REDs.**

Everything else in revision 2 is correct. Ready for REDs needs only these items:
- Add the two FL-174 fixes above and their three rows.
- Re-state Q2(b) with mask as the default, or get Bobby's ruling first, and flip RD-27, RD-28 and RD-N23 to match.

## Re-check 2 (`lane/rd2` `b05faba`, 146 rows, `rd2/ref3.mts`, D-133)

New probes are in `rd2check/`:
- `r1.mts`: the fixed leak cases;
- `r2.mts`: a random sweep with phones in some calls (20,000 draws, deduplicated);
- `r5.mts`: the same sweep with no phones;
- `r3.mts` and `r4.mts`: count-word lead-ins.

I also read the note's print rules on `lane/w1-f01c` (`note.ts`, `details.ts`, `view_call.ts`).

### 1. Leaks

**Both FL-174 leaks are closed.** Revision 2 now masks the card exactly as main does in all of these:
- the asides, "I have 2 decks", "hold on 1 second", "give me 2 minutes" and "about 3 of them" (RD-109, RD-110);
- the count words, "the last eight are" and "the last eight digits are" (RD-111).

Every earlier leak case is still masked:
- RD-85, RD-100, RD-101, RD-102, RD-103, RD-108;
- RD-99, where revision 2 masks more than main's guard.

**Random sweep.** Each draw is a random Visa-16 split over 1 to 4 turns, with fillers, words, asides and count-word lead-ins.
- **With no phone in the call: 0 of 20,000** draws leave a card piece that main's live trail or guard masks.
  In 4,513 draws both main and revision 2 leave a piece. Those are FL-174's shared class.
- **With a phone said in the same call: 88 of 20,000** draws are flagged. A few are false hits, where the phone shares four digits with
  the card. The rest are FL-174-class splits: a lead-in such as "the last four are" with no card word, or a word across turns.
  - Main catches those only by chance. Main starts windows at any digit inside a phone, so a window that happens to mix the phone and
    the card's first half passes Luhn. The rest of the card is then masked with it.
  - The same split with other phones is masked by main in 0 of 460 cases (`r4.mts`).
  - Closing these would need main's any-offset starts inside phones. That would raise phone + ZIP loss from 30% back to 49%.
  - **Change R2-1:** add one sentence to FL-174 that names this residual and its rate. No rule change is needed.

### 2. The note's choice for two adjacent phones (G3, caller ID first; RD-N23)

**Invariant 6.**
- Hiding the caller ID does not cover every digit of the Luhn window. The 10 digits of the window that lie in the saved number stay shown.
- What makes it safe is the re-screen. The shown fields are checked again as one run until no window is left, so nothing shown can
  complete a card with anything else that is shown.
- This is the same standard as G1 (free text first), which keeps a number's share of a name-plus-number window. It is also the same as
  B4's kept phone.
- It holds only if every surface the owner sees together hides the same field. Today it does not:
  - The call page shows `Called from <caller ID>` beside the note (`view_call.ts`). It has only its own single-number card check (C-6).
  - The Who card shows the caller ID too (RD-N24).
  - With a confirmed call-back in the note and the caller ID on the call page, the window comes back on one screen.
  - **Change R2-2:** RD-N23's entry must include CP and the Who card. Expected: `Called from a number not shown (it may be a card
    number)` and the Who card hides the caller ID. The call page's check must use the same joined screen as the note, with the call-back
    number in it.

**Invariant 7.**
- The shown "Call back X (confirmed on this call)" is the saved number the caller agreed on read-back (`phoneOf`: the last committed row).
  It is a callable number in its own right, not the caller ID renamed. It can equal the caller ID when the caller says "this number"; then
  nothing callable is lost.
- But the note never prints `They called from` when a confirmed call-back exists (`note.ts` `numberLines`). So RD-N23's expected output,
  which prints both lines, does not match the note's own print rules.
- In the note itself, the pair only appears together on the page, with an **unconfirmed** number: `Number given X (not confirmed)` (a
  page-only line) next to `They called from Y`. In that case, hiding the caller ID first keeps a number nobody confirmed and drops the line
  that actually rang in.
- **Change R2-3:** keep G3's order as "the confirmed call-back, then the caller ID, then an unconfirmed number". That means:
  - With a confirmed call-back, hide the caller ID (on the call page and the Who card).
  - With an unconfirmed number, hide the unconfirmed number and keep the caller ID.
- Rewrite RD-N23 to match:
  - (a) confirmed: note text `Call back 416 555 0123 (confirmed on this call).` plus the safety line; the call page and the Who card hide
    the caller ID.
  - (b) unconfirmed: the page hides `Number given …` and keeps `They called from 416 555 0199`, plus the safety line.
- Re-measure its rate on the printed pairs.

D-133 was ruled on "about 85% of those notes hide the call-back number". This design loses 0% with the same invariant-6 standard as G1, so
it is within D-133. The coordinator should note in the session log that the cost turned out lower than ruled.

### 3. The safety line

The safety line is present wherever rule G or rule D hides a whole number: RD-N17, N18 (each of the 34), N20, N21, N23, N31 and N32.
The 480-character cut never drops it.

There is one gap. The note has a third way to hide a whole number. `details.ts` `isHidden` hides a number given before card digits on the
call, and prints `A number was given and is not shown: card digits were given on this call.` That is a whole phone hidden, which D-133's
wording ("said, caller ID or call-back") covers, but rule G's two cases do not.

**Change R2-4:** add a third case to the safety line, and a row for it: a number given, then a card on the call, the number not shown, and
the safety line printed once.

### 4. Verdict

**Ready for REDs once R2-1 to R2-4 land.**
- They are row and text edits only. No rule changes, except R2-3's order for an unconfirmed number.
- After them, only RD-N23 (both variants) and the new R2-4 row need a check before freezing.
- Every other row is ready now.

## Re-check 3 (`lane/rd2` `51f5375`; `d2ea6b7` merges code only)

**Scope.** `git diff b05faba 51f5375 -- docs/design` holds only these changes:
- the G3 text (R2-3), with its "one screen, one screening" rule (R2-2);
- the safety line's third case (R2-4);
- RD-N23 (both forms), RD-N33, RD-N34 and RD-N35;
- the FL-174 and FL-175 texts;
- the row count;
- the section 7 test notes.

The later merges (`0ffdb30`, `d2ea6b7`) change nothing under `docs/design`. The merged note (`lane/w1-f01b`) still prints `They called from`
only when there is no confirmed call-back. The call page's "Called from" still uses C-6's own check alone. The rows below therefore need the
one-screening code they describe.

**Invariant 6, row by row.** I checked every shown remainder for a Luhn window from any start; none holds one.

| Row | What stays shown | Window? |
|---|---|---|
| RD-N23(a) | `4165550123` on every surface; the caller ID is hidden in "Called from" and on the Who card | none (`41655501234165550199` holds a window; `4165550123` alone holds none) |
| RD-N23(b) | `4165550199`; printed with its `+1` on the call page and the Who card it is `14165550199` | none |
| RD-N33 | page body without `4165550199` | none |
| RD-N34 (N23(a)) | as N23(a) | none |
| RD-N34 (N24) | `424242424242` (12 digits) with the name hidden | none |
| RD-N35 | no number shown | none |

The `call_note_page.test.ts` pair `41655501074165550199` holds windows (1+13, 1+14, 2+17, 6+14, 7+13), so that test must change as section
7 says.

**Changes (small; they apply to the REDs being written):**
- **R3-1, safety-line placement in RD-N23(b).** The rule says the line goes "right after the call-back line, or in its place when there is
  none". RD-N31 puts it right after the hidden-number line and before `They called from`. RD-N23(b) puts it after `They called from`.
  Make N23(b) read: hidden-number line, then the safety line, then `They called from 416 555 0199 (not proof of who called).`
- **R3-2, the text (NT) of RD-N23(b).** Only the page is given. The unconfirmed number is page-only, so the text never showed it. State
  what the text holds. I recommend `They called from 416 555 0199 (not proof of who called).` plus the safety line, once, in the same
  place as on the page. Also state that `A number was given and is not shown (it may be a card number).` stays page-only, as the line it
  replaces was.

The safety line is placed correctly in every other row: N17, N18, N20, N21, N23(a), N31, N32 and N35.

**Final verdict: the table is ready for REDs, with R3-1 and R3-2 applied to RD-N23(b).** Nothing else needs to change.

## Ruling on the `call_note_page.test.ts` fixture (saved `+14165550107`, caller ID `+12295550184`)

**Showing both numbers is wrong.**
- Under R2-2 (one screening), the note text, the note page, "Called from" and the Who card are screened as one run, in print order.
  Adjacency does not matter.
- The joined pair holds Luhn windows, so the RD-N23 rule applies:
  - in form (a), "Called from" and the Who card hide the caller ID;
  - in form (b), the unconfirmed number is hidden.
- `ref3.mts`'s `note()` does not model the call page or the Who card, which is why it shows both.

**No caller ID can fix the fixture.** I checked all 80,000 `NXX 555 01NN` caller IDs (`rd2check/s5.mts`) against these printed forms:
- saved then caller ID;
- caller ID then saved;
- saved then the page's `+1` caller ID;
- saved, then the caller ID, then `+1` caller ID.

None is clean in all of them.

**Fix:** give these two tests a call with no caller ID (`from_e164` null). S-8 then expects `Number given 416 555 0107 (not confirmed).`
and no `They called from` line. The caller-ID cases are tested by the RD-N23(a) and (b) REDs.

## Build 1 rulings (lane/rd2 at c66d380)

Run: `lockf … vitest run tests/unit/card_redaction tests/unit/call_note tests/unit/receptionist tests/unit/redaction_v2` gives 24 failed
of 1,777 (log: `scratchpad/rd2check/b1.log`). The "7 older card_redaction tests" are in `tests/unit/safety/redact_card_numbers.test.ts`
(run separately: 7 failed of 528). Probes: `scratchpad/rd2check/b107.mts`, `b1/{k,r,w,rate6,s7,s8,s9,t2raw}.mts`.

**1. RD-05 against RD-47 (T2). Test wrong.** The harness redacts each turn with T1 and then calls `detectCrossTurnCard`. That is main's
old contract. RD-05 masks the phone because `4165550101` plus the card's `411` is a card-shaped window (B2). Once turn 2 is `[M]` that
window cannot be seen, and both rows reduce to the same input. Keeping the phone there leaks nothing: the shown text holds no window.
The build's `detectCrossTurnCard` normalises and screens both turns itself.
- Change: in `table.ts` `textsOf`, T2 becomes `detectCrossTurnCard(first.text, second.text)` on the raw turns.
- With raw turns, all 28 T2 samples pass, RD-05 and RD-47 included (`t2raw.mts`). With redacted turns, 27 pass and RD-05 fails.
- Also fix the comment in `src/receptionist/cross_turn_card.ts`, "Both texts must already be redacted": it should say raw turns. Nothing
  in `src/` calls that adapter.

**2. RD-107. Table wrong.** I counted independently, with the generator of section 5 (seed 11, N 4,000, Visa-16, then `rnd(10000)`). I
took the union of every Luhn window of 13 to 19 digits that crosses into NNNN, with starts at any digit. The rate is **93.65%**. The
build and today's `ref3.mts` agree exactly. With starts only at group starts the rate would be 51.8%.
- Change RD-107 and FL-177 from "90.7% ±2.0" to "93.7% ±2.0".
- Change `table.ts:329` to target 93.7, and the summary at line 1402 to match.
- `docs/limitations.md` FL-177 must match.

**3. RD-N11. Test wrong.** For the name `4242`, the line `Call back +424242424242 (confirmed` contains the string `4242 (confirmed`, so
the assertion contradicts the row. Replace
`expect(shown, shown).not.toContain(\`${name} (confirmed\`)` with
`expect(shown, shown).not.toMatch(new RegExp(\`(?<![+\\d])${name} \\(confirmed\`))`.
This still fails if the name line is printed.

**4. The 7 older `redact_card_numbers.test.ts` tests. Test wrong, all 7.** On every input the build equals `ref3.mts`, and each change
follows from a fixed rule (chk-1, chk-2, E, item join). Section 7 omits this file; add it.
- "a card glued to a preceding phone": `555 123 4567` is not a complete phone (its exchange starts with 1), so the whole run is one
  mark. Use `call 416 555 0104 4242 4242 4242 4242`, which gives `call 416 555 0104 [M]` on the build. Assert `toContain("416 555
  0104")`.
- "Luhn-invalid 16-digit run" and "16-digit non-Luhn": windows start at any digit (chk-1), and both inputs hold one. Use
  `4242 4242 4242 0110` and `4242424242420110`. Both have no window and are kept.
- "20-digit run with no valid window": rule E masks a glued group of 20 or more digits whole. Move it to the redacted cases (`[M]`), or
  keep it spaced: `1234 5678 9012 3450 1110` is kept.
- "digits split by ordinary words": a word join joins groups of 4 or more digits (chk-2). Move the input to the redacted cases as
  `[M] apples [M] pears [M] plums [M]`. Keep the case with `… plums 0110`, which is kept.
- `detectCrossTurnCard` "non-Luhn 16 digits": use the current `4242 0110` (kept).
- `detectCrossTurnCard` "not at the end of the turn": an item join continues the previous item's last run even when words follow it.
  Move the case to the redacted cases, expecting `[M] is my code, ok` → `[M]`.

**5. The call-note fixture pair (13 tests in `details`, `note` and `text`). Intended. Fixture change.**
- G3 hides the caller ID beside a confirmed call-back, and hides an unconfirmed number beside the caller ID. The safety line follows the
  call-back line, which moves `at(-2)` in the line-order test.
- How often (FL-175(b), section 5 generator): the caller ID is hidden in 86.6% of 555 pairs and 83.8% of random NANP pairs. The
  call-back number is hidden in 0.0%. An unconfirmed number is hidden in 86.6%. The share of real calls where the caller gives a number
  other than the one they call from is not known; this is simulation only.
- Change: give every test whose subject is not RD-N23 a call with no caller ID (`call: { from_e164: null }`), as already done for
  `call_note_page`. Do not change their expectations; RD-N23's own REDs cover the pair.

**6. The receptionist tests (7 in 4 files, not 6). RD-15 is right. The cases split in two.**
- **RD-15 is consistent with D-132.** The phone is not "said alone": the card before it and `12` / `2` after it join its run (rule 5,
  chk-6). It is masked by the card-shaped window `4165550101122` from its first digit (B2, FL-171), not by continuation. Continuation
  never enters an untouched phone. Table and code agree.
- **(i) `card_extra_keys` "fallback keeps a genuine phone…" and `failures` "mid-call outage".**
  - What happens: a lone keyed `1` after a whole card is the 17th digit, so continuation masks it (FL-177, the RD-74 form). The text is
    right.
  - **Code wrong:** `input_handlers.ts` takes `card_removed` as a card entry. The caller hears "no payment details" and the yes is never
    read.
  - Fix: an entry whose own digits hold no taken window's digit (masked only by continuation; expose `windowed` on `Screened`) does not
    take the card path. Its decisive 1 or 2 is read from the entry as received (Ruling I), in fallback and normal mode alike. The
    transcript keeps `[M]`.
- **(ii) `card_withdrawn_read_back` "default country, keyed, after a card that began like a phone" and `card_other_issuers` "the number
  is asked again" ×4.**
  - What happens: the phone keyed after a card is kept (RD-77). Then the yes key `1` completes a Luhn window that runs from the card's
    tail, through the phone, to the `1`. Under B4 the `1` is uncovered, so the window is taken and the phone is masked. `ref3.mts` does
    the same.
  - Measured with the section 5 generator: keyed Visa-16, then a keyed 555 phone. The phone is lost in 0.0% before the key, 50.2% after
    `1` and 53.5% after `2`. It repeats on every re-ask, so the lead is lost.
  - **Table wrong:** this case is not named, and it breaks invariant 7.
  - Add to B4: "A window that starts before a complete phone and ends in a later item of 1 or 2 digits, that item being the run's last,
    is dropped when its other non-phone digits stay masked. It is judged again if more digits join." What is shown is then the phone
    plus at most 2 digits, 12 at most, so no window is shown.
  - Add a row: `my card is 4111 1111 1111 1111` → `416 555 0101#` (k) → `1` (k) gives `my card is [M]` → unchanged → unchanged (TR, G,
    K).

**7. qa's edge review (`edge_review.test.ts`).**
- **E1 to E5: table wrong.** My rc-b(b) was wider than main. In main, `ledIn` removes the count words only from a prefix that, after
  `isCount` filtering, already holds no digit run. Main's effective rule is `isCount` alone.
  - Replace both kinds with one: "While card words are live, a digit word is a count, not a digit, only when it comes right after last,
    next, first, other or final (whitespace between), and its own separator-run holds just that one digit. A word other than a
    separator, or the item's end, follows it before any other digit."
  - Delete (b). An empty prefix then makes nothing a count.
  - The narrower rule fixes E1, E2, E3 and E5 (the first digit word starts a run) and E4. RD-111 still masks: "eight" follows "last"
    and is followed by "are" or "digits". RD-112 likewise.
  - E6 is masked too. "one" is followed by digits, so it is not alone, and the word join across "next" joins `4111` to the 12 digits
    after it.
  - The code follows the new rule. Add E1 to E6 as rows.
- **E7 and E8: code wrong.** Principle L sets the limit: at most 1 s for 200,000 characters. The cover and drop check must stop at
  `COVER_LOOK` and not walk the whole separator-run.
- **`+cc` numbers of 13 to 15 digits said alone: yes, a named limit.** Rule 5's "said alone is never masked" can only hold for phones of
  12 digits or fewer. A 13 to 15 digit number holds 1 to 6 windows, and it cannot be told from a card of that length. Card numbers win
  (D-119, the same reasoning as FL-172).
  - Reword rule 5: "a complete phone of 12 digits or fewer said alone is never masked".
  - Add an FL: "a `+` number of 13 to 15 digits is masked whole when a window inside it passes Luhn, about 9% at 13 digits and about
    half at 15". Measure it with the section 5 generator.
  - Bobby's morning item "card-shaped only" would lower this cost.

## Round 1 rulings (qa report rd2-q4, lane/rd2 at 8d62b09)

**F1 and F2: code wrong. Agreed.** Read `windowed` by the item's index taken before `trim()`.

**F3: my ruling 6(i) was wrong. It is replaced as follows.** "No window digit of its own" fails because windows end at any digit. With
section 5's LCG (seed 11), 2,000 cards per brand, a key straight after a card is lost in 32 to 47% of cases (Visa 43.7 / 39.7, MC 43.9
/ 47.0, Amex 31.6 / 33.4). That agrees with qa's figures.

**The rule.** A keypad entry that is one key, 1 or 2 (a `#` or `*` may follow), is read as the key only when both of these hold:
- (a) **A card was complete before it.** A card-shaped window taken before this key ends at the last digit of an earlier item.
- (b) **The key completes no card.** No card-shaped window that ends at this key starts where a card may begin. A card may begin at an
  item's first digit or at the first digit of a group of 4 or more digits. This is the build's `named` start.

Otherwise the key is card entry: the card path runs, and no answer is read. The transcript keeps `[M]` either way.

Checked with an independent model (`rd2check/b1/f3d.mts`). Six brands: Visa-16, Visa-19, MC 51 to 55, MC 2-series, Amex, UATP. 2,000
cards each, in each of these layouts:
- nothing before the card, a 555 phone before it, or 45 sevens before it;
- the card keyed whole, or spoken in groups of 4.

Results:
- **A genuine yes or no is lost:**
  - keyed cards: 0.0% in every cell;
  - spoken grouped cards: 0 to 2.0% for 15 and 16 digits, 4.2% at most for Visa-19;
  - a second press after a lost one is lost again in at most 1.4%.
  The caller is asked again, so no lead is lost.
- **A card's last digit, keyed alone, is read as the key: 0.0% in all 36 cells.** That holds whether the rest was keyed whole, split
  10 to 13 / rest, or spoken.
- **Without the group starts in (b):** answers lost fall to 0.0%. But a card that starts in the middle of an item would then fall to
  (a) alone, which is 1.4 to 4.9% chance. So keep the group starts.

On the reported inputs:
- F2 (`7`×45, `411111111111111`, then `1`) fails (a), so the key is card entry.
- F3 (card, then `2#`) is read as "no".

**qa's notes, "seen, not pinned".**
- **The last card digit said as "next one" in its own turn: yes, name it.**
  - It is main's lone-count rule, and main keeps the digit too. The card is then readable as 15 digits plus a word.
  - Narrowing the rule would leak more: "the last four" → `1111` would join "four" as a digit and break the card's window.
  - Add to FL-174: "A card's last digit said as a lone count word after last, next, first, other or final ('next one') is kept, as on
    main." Add a pin row.
- **A second card's first key read as yes or no: yes, name it** (FL-177's neighbour, or a new FL).
  - Under (a) and (b), a key alone after a complete card is read as the key. This happens when a UATP (1) or 2-series Mastercard (2)
    second card is keyed one digit per entry: the first key was read in 92 to 97% of cards in my run.
  - The digit is never stored (it is masked once the card completes), so invariant 6 holds.
  - The cost falls on invariant 3: a read-back may be confirmed or declined by a card digit. The card that completes later withdraws
    what it touches.

## Round 2 rulings (qa report RD2-Q5, lane/rd2 at 5dfd289)

**RD-118: table and test wrong; the build is also wrong.**
- The row's "every item [M]" contradicts rule C.
- I wrote an independent model (`rd2check/b1/rd118.mts`): the union of Luhn windows, starts at any digit, continuation back to `e − 19`
  rounded to whole items. It finds 10 windows; the earliest is `[29, 46)`. So it masks items 27 to 46 and keeps items 0 to 26, 27 sevens
  in all. That equals ref4.
- The build's `screenItems` also masks item 0. That is a code bug: no window or continuation reaches it.
- **Expected:** 27 × `7` unchanged, then 18 × `[M]`, then `[M]` for the card, `hmm` unchanged, and `[M]` for the key. Rule K makes the
  key card entry.
- **Input:** yes, put `hmm` (speech) before the `1`. Without it, the row does not catch F2.
- **Summary:** "a key that completes a card is card entry; the 18 keys within 19 digits of the card's windows are masked, the 27 before
  them are kept (rule C)".

**F3's assertion: the test pins a field, not rule K.**
- Drop `expect(last.windowed).toBe(false)`.
- Observe path K through the session instead. After `my card is 4111 1111 1111 1111`, the read-back is heard again, then `2#`.
- Assert: `LINES.no_payment_details` is not spoken, and the awaited action is declined. The fallback reads "no".
- The stored text stays `[M]#` (RD-119).

**The field for rule K.** Add `answer_key: "1" | "2" | undefined` to `Screened` on `CardScreen`. It is rule K's decision: set only when
(a) and (b) hold, and `undefined` for card entry.
- `input_handlers.ts` reads only this field.
- RD-121's rate test counts `answer_key !== undefined` over its 2,000 draws.
- If `windowed` is removed, F1 and F2 should be rewritten:
  - F1: the card input reports `cards.length === 1`.
  - F2: `answer_key === undefined` for the completing `1`.

## Fresh review rulings (review be54a70, findings 1, 2, 3, 6)

The spec model ref4 reproduces findings 1, 2, 3 and 6 exactly, so each is a table gap, not only code.
- I measured with `rd2check/ref5.mts`, which is ref4 plus the option flags below, and `fr7.mts` / `fr10.mts` (section 5's LCG, seed 11,
  N 2,000).
- Leak means 8 or more contiguous card digits visible.
- With all four rules on, every non-huge table sample is unchanged: 160 of 160 (`fr8b.mts`). Inputs over 3,000 characters were skipped
  because ref is quadratic.

**Finding 1 (blocker): table wrong. Add an item join, case 4, to section 2.**
- Wording: "An item that holds 1 or 2 digits and a card word joins the run before it when card words were live before it and that run
  holds no card-shaped window yet (the card is not complete). It is a short item for the second join." This is main's S-1
  `aside && aboutACard`.
- The "not complete" clause stops a later "the card fee is 25" from being masked. Without the clause that costs 100%.

| Input | Leak now | Leak with the rule |
|---|---|---|
| head 14 → `my card is NN` | 75.6% | 0.0% |
| head 15 → `the visa ends with N` | 54.8% | 0.0% |
| 8 → `and the card is NN` → 6 | 100% | 0.0% |

The cost (card → `the card fee is NN`) is 0.0% masked.

Rows:
- **RD-122** (TR, G): `visa 4111 1111` → `my card is 11` → `11 1111` gives `visa [M]` → `my card is [M]` → `[M]`.
- **RD-123** (TR, G): `my card is 4111 1111 1111 1111` → `the card fee is 25` gives `my card is [M]` → unchanged.

**Finding 2 (blocker): table wrong. Add B6, the end-side mirror of B2.**
- Wording: "A card-shaped window that starts at a group's first digit outside every phone, and ends at a phone's last digit, is never
  dropped against that phone."
- The two conditions, the group start and the phone's last digit, are what make it cheap. The reviewer's broader form (any
  card-shaped window into a phone) loses the phone in 9.2 to 10.6% of RD-06 and RD-07 shapes.

| Input | Now | With B6 |
|---|---|---|
| 555 phone, then a card 6 + 10 with a NANP tail (leak) | 42.4% | 0.0% |
| the same, card said 4-2-3-3-4 (leak) | 41.3% | 0.0% |
| RD-06, RD-07, glued phone after a card (phone lost) | 0.0% | 0.0% |

- The real phone in the reviewer's example goes because `5385550128547260` is itself a Mastercard-16 from the phone's first digit
  (B2, FL-175(a)). That is not B4.

Rows:
- **RD-124** (T1, TR, G): `my number is 538 555 0128, my card is 547260 5749277608` gives `my number is [M], my card is [M]`.
- **RD-125** (TR, G): `my number is 538 555 0128` → `it's 547260 5749277608` gives `my number is [M]` → `it's [M]`.

**Finding 3 (major, invariant 7): table wrong. Extend "complete phone".**
- Wording: "A separator-run's digits in one item that number exactly 10, or 1 then 10, include at least one single-digit group (digit
  words or digits said one by one), and have NANP shape, form a complete phone. Its group starts are at its 1st, 4th and 7th digits
  (after the lead)."
- Measured (now / with the rule):
  - card → phone in words: 100% / 1.1% lost;
  - card → `it's` + words: 100% / 1.0% lost;
  - T1 `card. my number is <words>`: 100% / 1.1% lost;
  - card → mixed `416 five five five 0101`: 100% / 1.1% lost;
  - the same phone said alone: 0.0% / 0.0% lost.
- The 1.1% is B6's chance window. Add it to FL-175(a).
- Leaks: 0.0% now and 0.0% with the rule, for a card's tail of 10 said in words or mixed, a card half in words, and all in words over
  two turns.

Rows:
- **RD-126** (TR, G): `my card is 4111 1111 1111 1111` → `four one six five five five zero one zero one` gives `my card is [M]` →
  unchanged.
- **RD-127** (T1, TR, G): `my card is 4111 1111 1111 1111. my number is four one six five five five zero one zero one` gives `my card
  is [M]. my number is four one six five five five zero one zero one`.
- **RD-128** (TR, G): `my card is 4111 1111 1111 1111` → `416 five five five 0101` gives `my card is [M]` → unchanged.

**Finding 6 (minor): the table is right; name the limit.**
- Chk-1 limits windows that start inside a phone to card-shaped ones on purpose: any-offset starts raise phone + ZIP loss from 30.2%
  to 49% (FL-174's note).
- Measured: of random `NXX NXX XXXX-XXXXX-XX-XX` inputs, 13.8% are kept whole while they hold a Luhn-only window that starts inside the
  phone. Every one is a Luhn-only number, not an issued card's shape.
- Add **FL-181**: "A Luhn-only (not card-shaped) number of 13 to 19 digits that starts inside a complete phone shape is kept: 13.8% of
  `NXX NXX XXXX` + 10 more digits."
- Row **RD-129** (T1, TR, G): `call me at 290 824 6402-08482-64-41` → unchanged (FL-181).

Findings 4, 5 and 7 to 9: code or test. I agree, no ruling. Also take the review's point on the LCG's low bits in section 10: draw from
the high bits next time the generators change.
