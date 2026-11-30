# RD-2, redaction v2: the rule table (2026-11-30)

Status: spec, step 1 of D-132. No code. Next comes step 2: qa turns every row into a frozen RED, and an Opus check confirms the table
against invariants 6 and 7. Written by the RD-2 spec author, who writes none of the code.

Every expected output here was computed with a throwaway reference model of these rules. The model is not product code. It lives in the
session scratchpad (`rd2/ref.mts`). The rates come from seeded probes in the same place (`rd2/rates.mts`, `rd2/mainrates.mts`,
`rd2/note.mts`, 3,000 to 4,000 draws each). The `main` figures come from the `4d0e7a0` extract of `src/domain/safety/`. All inputs are
fictional: 555 numbers, published test cards (4111..., 4242..., 378282246310005), and the 424 242 4242-style "phones" that the frozen tests
use to test card-shaped digits.

## 1. Purpose and scope

D10 and F-01 both parked on the same root: overlapping digit-window rules patched one round at a time. RD-2 replaces both with one rule set.
Each case in the table is one row, and a row names the entry points it covers:

| Code | Entry point (today's function) | What it guards |
|---|---|---|
| T1 | one text (`redactCardNumbers`) | each caller turn, inbound texts, finalised transcripts, the spool, web submissions, tool arguments |
| T2 | across turns (`detectCrossTurnCard` / `splitCardAcross`) | two consecutive spoken turns |
| TR | the live trail (`CardScreen`, `CardDigitTrail`) | every input of a call, as stored |
| G | the provider guard (`guardCallerCardTexts`) | the history before every model request; keypad entries are `[keypad: ...]` |
| K | keypad entries, through TR and G | keyed digits |
| IN | inbound texts (`inbound_messages.ts`, through T1) | one message at a time (FL-158 is unchanged) |
| NT / NP | the call note's text / its page, plus the call page's "Called from" | what the owner reads |

"all" means T1, T2, TR and G, wherever the input fits that path. One rule set covers every path. A path is never stricter or looser than
another, except where a row says so.

## 2. Definitions

- **Caller digit.** A digit the caller said, typed or keyed. That covers speech, keypad entries, inbound text bodies, and the caller's fields
  in the note (name, product names, request words, saved number with extension, caller ID, which an attacker can spoof). System-written text
  is never read: booking days and clocks, counts, fixed note words, owner-configured service names, ids, the business's own number.
- **Normaliser (one, shared).** Steps, in order:
  1. Strip zero-width, soft-hyphen and bidi characters.
  2. Apply NFKC.
  3. Turn every Unicode decimal digit (`\p{Nd}`) into ASCII.
  4. Turn the CJK numerals 〇 零 一 to 九 into digits.
  5. Make exotic spaces " " and exotic dashes "-".
  6. Read the digit words zero to nine and "oh", `double X` and `triple X`, and words glued to digits ("four111").

  This is `normalizeSpokenText` plus `digit_runs.ts`, extended by the CJK map. Number words outside this set (tens, 壹 to 玖, other
  languages) are FL-163 and unchanged.
- **Group.** One token from the normaliser: a run of ASCII digits, one digit word, or `double X` / `triple X`.
- **Separator list (the one list, for every path).** Two groups of one item belong to one run when nothing stands between them but at most
  24 characters of the following:
  - whitespace;
  - `.` `,` `-` `/` `_` `·` `:` `;` `(` `)` (en and em dashes and full-width forms reach this list through the normaliser);
  - the words dash, hyphen, slash, dot, point, and, then, space, comma, ext, extension, x;
  - the fillers uh, um, er, ah, hmm.

  Anything else ends the run: `!`, `?`, `#`, `*`, `+`, quotes, and every other word. Ordinary words end a run in the trail and the guard too
  (see Q1).
- **Item join.** An item's first run continues the last run of the items before it when one of these holds:
  - the item is a keypad entry;
  - only edge filler stands before its first digit: the separator list, plus `! ? * #`, plus so, okay, ok, yes, yeah, it's, its, it is, is,
    the rest is, next;
  - card words (card, visa, mastercard, amex, credit, debit) are live in the joined items, and main's `LEAD_IN` list stands before the
    digits (the, numbers, digits, last, part, ...).

  Items with no digits do not break a join; eight of them in a row clear it, as on main. CardScreen, the two-turn function and the guard
  share this one list. That ends F-1's `EDGE_FILLER` / `leads` mismatch. In the note, all caller fields are one run, in print order, whatever
  system words stand between them.
- **Complete phone.** Consecutive whole groups of one run in one of these shapes: NXX NXX XXXX (3-3-4, N = 2 to 9); one NANP group of 10; a
  `1` group in front of either; one group of 11 that starts with 1; `+1` in front of these; or `+` and one glued group of 8 to 15 digits.
  Its **lead** is the `1`, `+1` or `+cc`. Phone words ("my number is") are no longer needed: no rule keeps a card because it looks like a
  phone.
- **Window.** 13 to 19 consecutive digits of one run. It starts at a group's first digit, or right after a complete phone's lead (R-3). It
  may end at any digit (D-118). For the wider choice, see Q1.
- **Card-shaped.** `isCardShaped`: issuer prefix plus length, and Luhn. It is used only to name a card for withdrawal. It never decides that
  a digit is kept (D-119).
- **Mark.** `[card number removed]`, written `[M]` below. Masked groups that stand next to each other, with only separators between them,
  become one mark.
- **Continuation.** The masking that grows out of a window `[s, e)`: forward to digit `s + 19`, back to digit `e − 19`, rounded out to whole
  groups, inside the run, across joined items. A card that starts at the window can hold no digit beyond that.
- **Touched phone.** A complete phone that holds a digit of a taken window. It is masked whole, together with its lead and its `+`.

## 3. Rules

The fixed rules of D-132:

1. Only caller digits count. System-written text never counts.
2. One shared normaliser (section 2).
3. Continuation reaches only within 19 digits of the window's start, and never over a complete phone.
4. Digits on both sides of a mark are masked: nothing of the card is left before or after the mark, and a `+1` / `1` / `+cc` prefix goes
   with it.
5. A complete phone said alone is never masked (invariant 7).
6. A Luhn-valid 13 to 19 digit window is always masked (invariant 6).
7. Where 6 and 7 conflict, 6 wins, and the case is a named limit.

How this spec applies them (each row cites these by letter):

- **A (windows).** Every Luhn-valid window is masked: the union of all of them, not a choice among overlapping ones. No exception is made for
  brand shape, for phone words, or for a window that starts inside a phone (F-2). Rules 6 and 7.
- **B (barrier; Q2).** A complete phone is one number. A window that crosses the phone's first digit from before is not taken when the digits
  before the phone hold a whole window (one that ends at or before the phone) or end in an adjacent complete phone. The same holds
  mirror-wise for the phone's last digit. Without B, rules 6 and 7 read literally would undo F-1 (measured in Q2). B never keeps a digit of
  a window that is itself masked.
- **C (continuation).** Rule 3, as defined above. A complete phone that no taken window touches stops it.
- **D (touched phone).** It is masked whole, with its lead and its `+` (rule 4, F-4). A fragment of a phone is never left.
- **E (rounding).** A group that holds a masked digit is masked whole. Fail closed: a glued group of 20 or more digits goes whole (FL-169).
- **F (joins).** The item join of section 2. In the note, all caller fields form one run.
- **G (note fields).** A note field that holds a masked digit is not shown, in its own words:
  - "a name was given (not shown)"
  - "a product (name not shown)"
  - "a number not shown (it may be a card number)"

  The digits are judged as printed: the unprinted country code `1` of a stored E.164 never counts, and a printed `+cc` does. The text that
  is sent is judged again after the 480-character cut, on the fields it keeps.
- **H (unchanged).** Several rules stay as they are:
  - The security-code rule: a labelled 3 or 4 digit code goes only when the same text holds a card.
  - Card naming for withdrawal: whole inputs, or card-shaped windows.
  - The note's 5-digit name and product rule (S-5, D-116).
  - D-123's 13-digit count over the free text.
  - Inbound texts are screened one message at a time (FL-158).
- **L (time).** Every path is linear in the length of its input, and pinned against main (D-2, R-5, F-5).

## 4. The rule table

`[M]` is the mark. "→" separates turns. "k" marks a keypad entry. Under "differs from", "main" is `4d0e7a0`, "lane" is
`lane/d10-a` / `lane/w1-f01b`, and "pin" is a frozen test (its file is given in section 7).

### 4a. Plain cases

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-01 | all | `my number is 416 555 0101` | unchanged | 5 | plain | 7: kept | no | – |
| RD-02 | all, IN | `my card is 4111 1111 1111 1111` | `my card is [M]` | A | plain | 6 | no | – |
| RD-03 | all | `the card is 3782 822463 10005` | `the card is [M]` | A | plain | 6 | no | – |
| RD-04 | T1, TR, G | `my number is 416 555 0101 4111 1111 1111 1111` | `my number is 416 555 0101 [M]` | A, B | plain (phone then card) | 6 and 7 both held | no | main: the phone is lost in 27.6% of such draws |
| RD-05 | T2, TR, G | `my number is 416 555 0101` → `4111 1111 1111 1111` | turn 1 unchanged → `[M]` | A, B, F | F-6 (M6 keep pin) | 7: kept | no | main guard masks the phone |
| RD-06 | T1, TR, G | `my card is 4111 1111 1111 1111. 416 555 0123` | `my card is [M]. 416 555 0123` | A, B, C | F-1 (one text) | 7: kept | no | lane: phone masked |
| RD-07 | T2, TR, G | `my card is 4111 1111 1111 1111` → `416 555 0101` | `my card is [M]` → unchanged | B, C | F-1 | 7: kept | no | lane |
| RD-08 | T2, TR, G | `4111 1111 1111 1111` → `um 416 555 0101` | `[M]` → unchanged | B, C, F | F-1 | 7 | no | lane |
| RD-09 | T2, TR, G | `my card is 4111 1111 1111 1111` → `1-800-555-0101` | `my card is [M]` → unchanged | B, C | F-1 | 7 | no | lane |
| RD-10 | TR and G alike | `my card is 4111 1111 1111 1111` → `it's 416 555 0101 for a call back` | `my card is [M]` → unchanged, the same in both paths | B, F (one list) | F-1 (EDGE_FILLER vs leads) | 7 | no | lane: TR masked, G kept |
| RD-11 | T1, TR, G | `4111 1111 1111 1111, 416 555 0101` | `[M], 416 555 0101` | B, C | F-1 | 7 | no | lane |
| RD-12 | T2, TR, G | `my card is 4111 1111 1111 1111` → `4 boxes please` | `my card is [M]` → `[M] boxes please` | C (the 17th digit) | F-1 | 7: short digits lost | FL-177 | main keeps "4" |
| RD-13 | T2, TR, G | `4111 1111 1111 1111` → `12 main street please` | `[M]` → `[M] main street please` | C | F-1 | 7 | FL-177 | main keeps |
| RD-14 | T2, TR, G | `my number is 558 555 0194 50740` → `416 555 0101` | `my number is [M]` → unchanged | A, B | F-1 (FL-157 chance mark first) | 7: the second phone kept | FL-171 (turn 1) | lane masks turn 2 |
| RD-15 | TR, G | `my card is 4111 1111 1111 1111` → `416 555 0101` → `12 Elm Street` → `2` | `my card is [M]` → `[M]` → `[M] Elm Street` → `[M]` | A, B, F | F-1 (chain) | 6 wins: `4165550101122` passes Luhn by chance | FL-171 | lane masks all, unconditionally |

### 4b. Phone with other digits (ZIP, house number, amount, extension, two phones)

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-16 | T1, IN, TR, G | `my number is 416 555 0103, 90210` | `my number is [M]` | A, D | D-119, FL-157 | 6 wins | FL-171 | – |
| RD-17 | all | `my number is 416 555 0103, 90211` | unchanged (not Luhn) | 5 | D-119 control | 7 | no | – |
| RD-18 | T1, TR, G | `my number is 416 555 0101, 742 Evergreen Terrace` | `my number is [M] Evergreen Terrace` | A, D | D-1 pins | 6 wins | FL-171 | – |
| RD-19 | T1, TR, G | `my number is 416 555 0107 and 2500 is my budget` | `my number is [M] is my budget` | A, D | D-119 | 6 wins | FL-171 | – |
| RD-20 | T1, TR, G | `call me at 416 555 0123 extension 1007` | `call me at [M]` (one mark: "extension" is a separator) | A, D | D-119, D-116 | 6 wins | FL-171 | pin: `call me at [M] extension [M]` |
| RD-21 | all | `call me at 416 555 0123 ext 07` | unchanged | 5 | control | 7 | no | – |
| RD-22 | T1, TR, G | `my number is +1 416 555 0101, 1200 Main Street` | `my number is [M] Main Street` (the `+` goes too) | A, D | D-1 pins, F-4 | 6 | FL-171 | pin: `+[M]`; main `+[M]` |
| RD-23 | T1, TR, G | `my number is +14165550101, 1200 Main Street` | `my number is [M] Main Street` | A, D | R-3, F-4 | 6 | FL-171 | pin: `+[M]` |
| RD-24 | T2, TR, G | `my number is 416 555 0103` → `90210` | `my number is [M]` → `[M]` | A, D, F | D-119 | 6 wins | FL-171 | – |
| RD-25 | T2, TR, G | `my number is 416 555 0101` → `742 Evergreen Terrace` | `my number is [M]` → `[M] Evergreen Terrace` | A, D, F | D-1 | 6 wins | FL-171 | – |
| RD-26 | TR, G, K | `call me at 416 555 0104` → `456#` (k) | `call me at [M]` → `[M]#` | A, D, F | D-1 | 6 wins | FL-171 | – |
| RD-27 | T1, TR, G | `my number is 416 555 0101, 416 555 0199` | unchanged | B (adjacent phones) | plain (two phones) | 7: both kept | FL-175 | main single masks 44.9% of such pairs, CardScreen 98.5% |
| RD-28 | all | `my number is 416 555 0101 or 416 555 0199` | unchanged ("or" ends the run) | separator list | plain | 7 | no | – |
| RD-29 | T1, IN | 4,000 random `my number is NXX 555 01NN NNNNN` | masked when a window from a group start passes Luhn: 27.9% | A, D | FL-157 re-measured | 6 wins | FL-171 | main single 10.8%, CardScreen 47.7% |

### 4c. Card first digits shaped like a phone; leads; the card that overlaps a phone

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-30 | all, IN | `my number is 424 242 4242 424242` (also dashed, dotted, `4242424242 424242`, `call me at 378 282 2463 10005`, `the number is 555 555 5555 554444`, the Diners, JCB and 13-digit Visa of `phone_atomic`) | `my number is [M]` | A, D | D-1 | 6 wins over 7 | no | – |
| RD-31 | all | `my number is 424 242 4242 424242 exp 12/27` | `my number is [M] exp 12/27` | A | D-1 | 6 | no | – |
| RD-32 | all | `my number is 424 242 4242 four two four two four two`; full-width `my number is ４２４ ２４２ ４２４２ ４２４２４２` | `my number is [M]` | 2, A | D-1 | 6 | no | – |
| RD-33 | T1, TR, G | `call me at +1 424 242 4242 424242`; `call me at 1 424 242 4242 424242`; `+44 424 242 4242 4242` | `call me at [M]`; `call me at [M]`; `[M]` | A, D (lead goes) | F-4 | 6 | no | pin: `+1 [M]`, `1 [M]`; main the same as pin |
| RD-34 | all | `my number is 14242424242 424242`; `my number is +14242424242` → `424242` | `my number is [M]`; `[M]` → `[M]` | A (start after the lead) | R-3 | 6 | no | main T1 keeps the one-text form |
| RD-35 | all | `my number is 424 242 4242 42424299` | `my number is [M]` | A (ends inside a group), E | D-118, R-1 | 6 wins | no | main `my number is 424 [M]`; lane kept |
| RD-36 | T2, TR, G | `my number is 424 242 4242` → `42424299` (also after `1 ` / `+1 `) | `my number is [M]` → `[M]`; the lead goes too | A, D, E, F | D-118 | 6 wins | no | pin keeps `1 ` / `+1 ` |
| RD-37 | TR, G | `my number is 424 242 4242` → `424` → `242`; G: `…` → `4242` → `42` | `[M]` in every turn | A, F | D-1 | 6 | no | – |
| RD-38 | T1, TR, G | `call me at 650 555 0123 4242422` | `call me at [M]` | A (Luhn alone, 17 digits) | D-119, R-2 | 6 | no | lane kept |
| RD-39 | T2, TR, G | `call me at 650 555 0123` → `4242422` | `[M]` → `[M]` | A, F | R-2 | 6 | no | lane kept |
| RD-40 | TR, G | `my number is 555 424 2424` → `242` → `424242 that's my card` | `my number is [M]` → `[M]` → `[M] that's my card` | A (the card starts at a group inside the phone), D | R-4 | 6 wins | no | lane kept |
| RD-41 | TR, G | `my number is 555 424 2424` → `242424242 is my card number` | `my number is [M]` → `[M] is my card number` | A, D | R-4 | 6 | no | lane G kept |
| RD-42 | T1, TR, G, IN | `call me at 416 555 4242 4242 4242 4242` | `call me at [M]` | A (starts in the phone's last group; no whole window after it), D | F-2 | 6 wins | no | lane kept all; main T1 `416 555 [M]` |
| RD-43 | T2, TR, G | `call me at 416 555 4242` → `4242 4242 4242` | `[M]` → `[M]` | A, D, F | F-2 | 6 wins | no | lane kept |
| RD-44 | all | `call me at 905 555 4111 1111 1111 1111` | `call me at [M]` | A, D | F-2 | 6 wins | no | – |
| RD-45 | T1, TR, G | `call me at 416 555 0108 4111 1111 1111 1111` | `call me at 416 555 0108 [M]` | A, B, C | D-125, D-126 (the CTO's example) | 6: no card digit left; 7: phone kept | FL-175 | main `call me at [M] 1111 1111`; pin `call me at [M]` |
| RD-46 | T1, TR, G | `call me at 416 555 0108 4111 1111 1111 1111 22` | `call me at 416 555 0108 [M]` | A, B, C | D10-Q3 guard | 6, 7 | no | qa guard expects `call me at [M]` |
| RD-47 | T2, TR, G | `call me at 416 555 0108` → `4111 1111 1111 1111` | unchanged → `[M]` | B, F | D-126 | 6, 7 | no | T2 pin `call me at [M]`; TR/G pins accept either |
| RD-48 | T1, TR, G | `call me at 416 555 0104 4111 1111 1111 1111` | `call me at 416 555 0104 [M]` | A, B | complete_phone pin | 6, 7 | no | – |
| RD-49 | T1, TR, G | `call me at 416 555 0106 4242 4242 4242 4242` | `call me at 416 555 0106 [M]` | A, B | complete_phone pin | 6, 7 | no | pin `call me at [M]` |
| RD-50 | T1, T2, TR, G | `my number is 416 555 0123 4242 4242 4242 424299`; `… 416 555 0123 4242 4242 4242` → `424299` | `my number is 416 555 0123 [M]`; `… 416 555 0123 [M]` → `[M]` | A, B, E | D-118 pins | 6, 7 | no | – |
| RD-51 | TR, G, K | `my number is 416 555 0106` → `42424242#` (k) → `42424242#` (k) | unchanged → `[M]#` → `[M]#` | A, B, F | complete_phone (keyed halves) | 6: card whole; 7: phone kept | no | pin: phone masked |
| RD-52 | TR, G | `my number is 416 555 0106` → `4242 4242` → `4242 4242` | unchanged → `[M]` → `[M]` | A, B, F | D-126 (spoken halves) | 6, 7 | no | pin: phone masked |
| RD-53 | T1, TR, G | `my unit is 4106, call me at 416 555 0101` | unchanged ("call me at" ends the run) | separator list | R-7 | 6: a card split by words is not seen | FL-174 (Q1) | D-122 R-7 and pins: masked; main TR/G masked |
| RD-54 | TR, G, K | `my unit is 1007, call me at 416 555 0101` → `316` (spoken or k) | unchanged → unchanged | separator list | R-7 | as RD-53 | FL-174 (Q1) | pins: masked |
| RD-55 | T1, TR, G | `my card number is 416 555 0101 742` | `my card number is [M]` | A, D | D-1 guard | 6 | no | – |
| RD-56 | T2, TR, G | `my number is 4111 1111 11` → `11 1111`; `my number is 4111 1111` → `1111 1111` | `[M]` → `[M]` | A, F | D-1 guards | 6 | no | – |
| RD-57 | TR, G | `my number is 42424242424` → `42424` | `[M]` → `[M]` (11 digits not from 1 are no phone) | A | M4 | 6 | no | – |
| RD-58 | TR, G | `my card starts with 4242 42` → `the numbers are 424 242 4242` | `my card starts with [M]` → `the numbers are [M]` | A, F (lead-in while card words are live) | M6b | 6 | no | – |
| RD-59 | T1, TR, G | `my number is (416) 555-0101, 4111 1111 1111 1111` | `my number is (416) 555-0101, [M]` | separator list (parentheses), B | D10 "not checked" | 7 | no | – |

### 4d. Continuation, the mark's both sides, separators

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-60 | T1, TR, G | `it is 4111 1111 1111 1111 00002` | `it is [M]` | A, C | F-3 | 6 | no | main `4111 [M]` |
| RD-61 | T1, TR, G | `4111 1111 1111 1111. 416 555 0005` | `[M]. 416 555 0005` | A, B, C | F-3 | 6: no card digit left; 7: phone kept | no | main `4111 1111 [M]` |
| RD-62 | T1, TR, G | `my card is 4111 1111 1111 1111 22 33` | `my card is [M]` ("33" holds the 19th digit) | C, E | D10-Q3 guard | 6 | no | – |
| RD-63 | T1, TR, G | `… 1111 two two`; `… 1111 double one`; `… 1111–22` (en dash); `…—22` (em dash); `…/22`; NBSP; thin space; `… ٢٢`; `…／22` | `my card is [M]` | 2, C | D10-Q3 guards | 6 | no | – |
| RD-64 | T1, TR, G | `my card is 4111 1111 1111 1111 4242 4242 4242 4242` | `my card is [M]` | A | D10-Q3 guard | 6 | no | – |
| RD-65 | T1, TR, G | `it is 4111 1111 1111 1111 1111` | `it is [M]` | C, E | D-126 (20 digits) | 6 | no | – |
| RD-66 | T1, TR, G | `it is 4111 1111 1111 1111 1111 11`; `it is 4111 1111 1111 1111 1111 1111` | `it is [M] 11`; `it is [M] 1111` | C (19-digit bound) | D-126 (22 and 24 digits) | 6: no card that starts at the window holds them | FL-176 | pins `it is [M]` |
| RD-67 | T1, TR, G, IN | `it is 4111_1111_1111_1111`; `it is 4111·1111·1111·1111` | `it is [M]` | separator list, A | D10-Q3 RED | 6 | no | main and lane keep |
| RD-68 | T1, TR, G | `it is 4111 1111 1111 1111_1111`; `…·1111` | `it is [M]` | separator list, C | D10-Q3 RED | 6 | no | lane `[M]_1111` |
| RD-69 | all paths, G included | `my card is 4111 1111 1111 1111! 12 boxes` | `my card is [M]! 12 boxes` | separator list ("!" ends a run) | D10-Q3 guard | 7 | no | lane G masks the 12 (not pinned) |
| RD-70 | T1, TR, G | `my card is 4111 1111 1111 1111. 12 boxes` | `my card is [M] boxes` | separator list (the dot joins), C | D10-Q3 guard | 7: the 12 is lost | FL-177 | – |
| RD-71 | all paths, G included | `my card is 4111 1111 1111 1111 for 14 boxes` | `my card is [M] for 14 boxes` | separator list | remainder control | 7 | no | lane G masks the 14 (not pinned) |
| RD-72 | T2, TR, G | `my card number is 4111 1111 1111 1111` → `the house is 14` | `… [M]` → unchanged | F | remainder control | 7 | no | – |
| RD-73 | T2, TR, G | `my card number is 4111 1111 1111 1111` → `1111`; `…` → `four five` | `… [M]` → `[M]` | C, F | D-126 | 6 | no | – |
| RD-74 | TR, G, K | `my card number is 4111 1111 1111 1111` → `1111` (k) | `… [M]` → `[M]` | C, E, F | D10-Q3 RED | 6 | no | lane kept the 1111 |
| RD-75 | TR, G, K | `my card number is 4111 1111 1111 1111` → `1111` (k) → `45` | `… [M]` → `[M]` → `45` | C (`45` is past the 19th digit) | D10-Q3 RED | 6: `45` is part of no card that starts at the window | FL-176 | qa RED expects `45` masked |
| RD-76 | TR, G | `my card number is 4111 1111 1111 1111` → `22 33` → `44` | `[M]` → `[M]` → `[M]` | A, C: the chance window `1111111111112` (the card's 2nd group + "2") carries continuation to the 23rd digit | D10-Q3 guard | 6 | no | passes for a chance reason (see section 7) |
| RD-77 | TR, G, K | `my card is 4111 1111 1111 1111` → `416 555 0101#` (k) | `… [M]` → unchanged | B, C | F-6 M10 | 7 | no | – (new keep pin) |
| RD-78 | TR, G, K | `4111 1111 1111 1111#` (k) → `416 555 0101` | `[M]#` → unchanged | B, C | final review, kept paths | 7 | no | – |
| RD-79 | TR, G | `4111 1111` → `okay` → `1111 1111` | `[M]` → `okay` → `[M]` | A, F | card_stream pins | 6 | no | – |
| RD-80 | T1, TR, G | `my card is 4111 1111 1111 1111 cvv 123` | `my card is [M] cvv [security code removed]` | H | main | 6 | no | – |
| RD-81 | T1, TR, G | `my card is 4111 1111 1111 1111 123` | `my card is [M]` | C | plain | 6 | no | – |
| RD-82 | T1 | `"a " × 80` + `my card is 4111 1111 1111 1111 22` | holds `[M]`, no digit | C | D10-Q3 guard | 6 | no | – |

### 4e. Glued groups, digit words, Unicode

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-83 | all, IN | `call me on 4222222222222`; `my number is 4111111111111111`; `text me at +4111111111111111` | `… [M]` (the `+` goes) | A, D | N1 directed | 6 | no | – |
| RD-84 | all, IN | `my code is 41111111111111111`; `ref 42424242424242421`; `my account 37828224631000512` | `my code is [M]`; `ref [M]`; `my account [M]` | A (a window from the group's first digit), E | D-130 | 6 | FL-172 (over-masking) | main and lane keep (FL-170) |
| RD-85 | all, IN | `ref 94111111111111111` (the card glued after a 9) | unchanged | window definition | D-130 | 6: kept | FL-173 (Q1) | main TR/G mask it |
| RD-86 | all, IN | `41111111111111111111`; `card 4111111111111111123`; `it is 41111111111111111111112222` | `[M]`; `card [M]`; `it is [M]` | A, E | D-126, FL-169 | 6 | no | main keeps (FL-169) |
| RD-87 | T2, TR, G | `it is 4111` → `11111111111111111111`; `my card number is` → `41111111111111111111` | `it is [M]` → `[M]`; unchanged → `[M]` | A, E, F | D-126 | 6 | no | – |
| RD-88 | T1, IN | random glued order numbers of 14 / 17 / 19 digits | masked 19.1% / 42.4% / 52.2% | A, E | D-130 | 6 wins | FL-172 (Q1) | main T1 9.8%; main TR 27.9% / 81.7% / 94.9% |
| RD-89 | all | `my number is four one one one one one one one one one one one one one one one` | `my number is [M]` | 2, A | D-1 guard | 6 | no | – |
| RD-90 | all, IN | `四一一一 一一一一 一一一一 一一一一` | `[M]` | 2 (CJK) | D-129 | 6 | no | main keeps |
| RD-91 | all, IN | `4111​1111​1111​1111` (zero-width spaces) | `[M]` | 2 | D-132 rule 2 | 6 | no | – |
| RD-92 | T1 | 5,000 spaced zeros; `1x` × 100,000 | one `[M]`; unchanged, within the linear bound | L | D-2, N1 | – | no | – |
| RD-93 | TR, G | `call me at 424 242 4242. ` × 2,600 (64K) | linear, bounded against main | L | R-5, F-5 | – | no | – |

### 4f. Inbound texts

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-94 | IN | `Hi, card 4111 1111 1111 1111 thanks` | stored as `Hi, card [M] thanks` (normalised text) | A | FL-98 | 6 | no | main stores it as it came |
| RD-95 | IN | message 1 `4242 4242`, message 2 `4242 4242` (same sender) | each stored as it came | one message at a time | D-120 | 6: kept | FL-158 (unchanged) | – |
| RD-96 | IN | message 1 the card, message 2 `cvv 123` | message 1 `[M]`, message 2 as it came | H | D-120, m-3 | 6 | FL-158 | – |

### 4g. The call note (text, page, call page)

The fields are named as printed. "hidden" means the field's own "not shown" words. The system lines are not items.

| Id | Entry | Exact input (note records) | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-N01 | NT, NP | name `Maria Lopez`, saved `+14165550100`, booked Tue 1 Jan 00:05 (Toronto) | everything shown: `Booked Tue 1 Jan 00:05.`, `Call back 416 555 0100`, the name | 1, G | R3-1 | 7 | no | lane hides 16% |
| RD-N02 | NT, NP | the same, two bookings (Tue 1 Jan 08:00, Sun 6 Jan 09:05) | everything shown | 1 | R3-1 | 7 | no | lane hides 41.8% |
| RD-N03 | NT, NP | caller ID `+14165550100`, name `Maria Lopez`, one booking | `They called from 416 555 0100` and the name shown | 1 | R3-1 | 7 | no | lane |
| RD-N04 | NT, NP | saved `+14165550123`, 100 messages waiting | `100 messages to approve` and `Call back 416 555 0123` shown | 1 | R3-1 | 7 | no | lane |
| RD-N05 | NT, NP | 300 seeded `+141655501NN` with random bookings, no caller digits | none lost | 1 | R3-1 | 7 | no | – |
| RD-N06 | NT, NP | name `Maria Lopez` (or product `Deck boards`) with a booking | shown | G (hide only fields with a masked digit) | R3-4 | 7 | no | lane hid digit-free fields |
| RD-N07 | NT, NP | name `Unit 4111`, saved `+14165550123 ext 07` (`4111416555012307`, Luhn) | name hidden, number hidden | A, D, G | C-1 | 6 wins | FL-178 (Q3) | pin (whole_text, D-124): number shown |
| RD-N08 | NT, NP | name `Unit four one one one`, saved `+14165550123 ext 07` | both hidden | 2, A, D, G | R3-2 | 6 wins | FL-178 (Q3) | pin: number shown |
| RD-N09 | NT, NP | product `Bolt four one one one`, saved `1111 1111 1111` | product hidden, number hidden ("Product inquiry" kept) | 2, A, G | R3-2 | 6 | FL-178 (Q3) | pin: number shown |
| RD-N10 | NT, NP | name `四二四二`, caller ID `+424242424242` | both hidden; "They called from a number not shown" | 2, A, D, G | R3-2 | 6 wins | FL-178 (Q3) | pin: caller ID shown |
| RD-N11 | NT, NP | name `four two four two` (or `4242`), saved `+424242424242` | both hidden | 2, A, D, G | R3-2, C-1 | 6 wins | FL-178 (Q3) | pin: number shown |
| RD-N12 | NT, NP | name `four one`, product `one one`, saved `+14165550123 ext 07` | all three hidden | 2, A, G | R3-2 | 6 wins | FL-178 (Q3) | pin: number shown |
| RD-N13 | NT, NP | name `4-111` / `４１１１` / `Visa 4111`, saved `1111 1111 1111` | name hidden, number hidden | 2, A, G | caller_digits, C-1 | 6 | FL-178 (Q3) | pins: number shown |
| RD-N14 | NT, NP | name `four one one one`, products `one one one one a`, `… b`, `… c` | all hidden, "Product inquiry" kept | 2, A, G | D-123 | 6 | FL-161 | – |
| RD-N15 | NT, NP | saved `+14165550100 ext 0005` (also `ext 00056`, `ext 000500`) | `Call back 416 555 0100 ext 0005` shown whole (printed `41655501000005` holds no window; the unprinted 1 does not count) | G (printed digits) | C-2, R3-3, F-01c | 7: kept whole | no | pin: `(extension not shown)` |
| RD-N16 | NT, NP | saved `+14165550101 ext 12`, `+14165550109 ext 123` (Luhn only through the unprinted 1) | shown whole with the extension | G | C-2 (extension.test) | 7 | no | pin: `(extension not shown)` |
| RD-N17 | NT, NP | saved `+14242424242 ext 424242` (printed `4242424242424242`) | number not shown | A, D, G | D-116, S-1 | 6 wins | FL-159 | – (D-116 pins stand) |
| RD-N18 | NT, NP | F-01c contradiction 2: 300 seeded `+141655501NN ext NN..NNNNNN` | hidden exactly when the printed number plus extension holds a Luhn window from a group start (17 of the draws are card-shaped Visa-16, others Luhn-only windows); measured share hidden over ext 2 to 6: 18.8% | A, D, G; Luhn alone (D-119) | F-01c blocked report | 6 wins | FL-178 | pin: "never hidden unless the number itself may be a card" |
| RD-N19 | test only | F-01c contradiction 1: `HIDDEN = "not shown"` also matches `(extension not shown)` | test bug: `HIDDEN` becomes `is not shown (it may be a card number)`, which only the hidden-number lines carry | – | F-01c blocked report | – | no | pin (caller_digits.test.ts:26) |
| RD-N20 | NT, NP, CP | caller ID `+378282246310005`; `+4222222222222` | "a number not shown (it may be a card number)" in the text, on the page and in the call page's "Called from" | A, D, G | D-116, C-6 | 6 wins | FL-159 | – |
| RD-N21 | NT, NP | saved `+4111111111111111`, `+378282246310005`, `3782 822463 10005` | number not shown | A, G | D-116 | 6 | no | – |
| RD-N22 | NT, NP | name in CJK numerals `四一一一一一一一一一一一一一一一`; digit words spread so that no seven stand together | hidden | 2, A, G (and S-5) | F01-A edge tests | 6 | no | – |
| RD-N23 | NT, NP | saved `+14165550123` and caller ID `+14165550199`, both printed | both shown | B (adjacent phones), G | R3-1 (51.7% page loss) | 7 | FL-175 | lane hid 51.7% |
| RD-N24 | NP | Who card: name `4242`, a fine saved number, caller ID `+424242424242` | name hidden and caller ID hidden on the page | A, G (the caller ID is one of the page's fields) | R3-7 | 6 | no | lane: page shows it |
| RD-N25 | NT | the sent text after the 480-character cut (`cut_recheck` cases) | the fields the cut keeps are screened again as one run; the sent text holds no window | G | FL-164 | 6 | no | – |
| RD-N26 | NT, NP | services configured as `4111`, `1111a`, `1111b`, `1111c` | shown (owner data is never read) | 1 | D-127, FL-166 | – | FL-166 (unchanged) | – |
| RD-N27 | NT, NP | three bookings Fri 4 Jan 13:56, Fri 4 Jan 07:44, Mon 28 Jan 05:29 | shown; booking digits are never read | 1 | D-127, FL-167 | 7 | FL-167 closes | lane hid them |
| RD-N28 | NT, NP | name `security code is 123`, no card | shown | H | D-127 | – | FL-168 (unchanged) | – |
| RD-N29 | NT, NP | name `forty-one eleven eleven …`, `肆壹壹壹…` | shown | 2 (outside the set) | C-7 | 6: kept | FL-163 (unchanged) | – |
| RD-N30 | NT, NP | 3,000 names `Unit NNNN` beside a saved `+141655501NN` | the number is hidden in 18.3% | A, D, G | C-1 measured | 6 wins | FL-178 (Q3) | pin direction (D-124: number kept) |

**Row count: 126.** That is 96 voice, text and inbound rows (RD-01 to RD-96, two of them rate rows: RD-29 and RD-88) and 30 note rows
(RD-N01 to RD-N30). A row that lists alternatives (dash, dot, words, full-width) asks for one RED per alternative.

## 5. Named limits to write (`docs/limitations.md`, with RD-2's docs)

| FL | Limit (measured with the reference model; seeds in the scratchpad probes) | Replaces |
|---|---|---|
| FL-171 | A phone said in one run with other digits (same text, or the next item that continues it) is masked whole when a window from a group start passes Luhn. Measured, 4,000 draws each: ZIP 27.9%, house number 18.2%, `extension` + 3 digits 9.7%, `ext` + 4 digits 19.6%, ZIP said next turn 27.9%. Main: one text 10.8%, CardScreen 47.7% (ZIP). Rows RD-14 to RD-26, RD-29 | FL-157 |
| FL-172 | A glued group of 14 to 19 digits with a Luhn window from its first digit is masked whole. Random order numbers: 14 digits 19.1%, 17 digits 42.4%, 19 digits 52.2% (inbound texts included). Rows RD-84, RD-88 | the over-masking side of FL-170 |
| FL-173 | A card glued after other digits in one token ("ref 94111111111111111") is kept in every path. Main's live trail catches it today. Row RD-85; Q1 | the leak side of FL-170 |
| FL-174 | A card split by ordinary words inside one item is kept (R-7: "my unit is 4106, call me at 416 555 0101"). Main's live trail joins across words. Rows RD-53, RD-54; Q1 | – |
| FL-175 | Rule B's residual. Suppose a card starts or ends inside a complete phone, and the digits on the phone's other side happen to form their own whole Luhn window (or an adjacent phone). Then the phone's digits, up to 10, stay. This needs two 13+ digit windows beside one phone. Not measured. Rows RD-27, RD-45, RD-N23; Q2 | – |
| FL-176 | Digits past the 19th from a window's start are kept beside the mark: "it is [M] 1111" for 24 digits, and "45" after a card and a keyed 1111. No card that starts at the window holds them. Rows RD-66, RD-75 | – |
| FL-177 | Continuation masks short digits said right after a card, up to the 19th digit, rounded to whole groups: "4 boxes please" becomes "[M] boxes please", and "1111. 12 boxes" loses the 12. Rows RD-12, RD-13, RD-70 | – |
| FL-178 | Note: a number whose printed digits, with its extension or with the caller's other fields, hold a Luhn window is not shown at all. Extension of 2 digits 0.0%, 3 digits 10.0%, 4 digits 20.5%, 5 digits 27.9%, 6 digits 43.3%. A 4-digit name beside a number: 18.3%. Rows RD-N07 to RD-N13, RD-N18, RD-N30; Q3 | FL-152's C-2 text, the step-down order in FL-161 |

Closed by RD-2 once it merges: FL-169 (RD-86), FL-167 (RD-N27), FL-98 (RD-94). FL-159 is reworded: a Luhn window, not only a card-shaped one
(D-119). Unchanged: FL-158, FL-160, FL-161 (D-123 count), FL-163, FL-166, FL-168.

## 6. Open questions for Bobby (true conflicts only)

- **Q1. How far a run and a window reach.** Rules 2 and 6 do not say. The table's default is the one separator list (ordinary words end a run
  in every path) and windows that start at a group (or after a phone's lead). The alternative is main's live-trail reach: any digit offset,
  with words not ending a run inside one item.
  - What the alternative closes: FL-173 and FL-174, and the R-7 pins pass.
  - What it costs: phone + ZIP masked in 47.7% (the default: 27.9%), glued 17-digit numbers in 81.7% (default: 42.4%), two phones joined by
    "or" in 98.5% (default: 0%), and "unit NNNN, call me at <phone>" in 28.0% (default: 0%), on every path, inbound texts included.
  - Under the default, two things main's trail catches today are not caught (rows RD-53, RD-54, RD-85). That is a narrowing below main in
    TR and G.
- **Q2. Rule B, the phone barrier.** Rule 6 says "always", and rule 3 covers continuation only. Read literally, chance windows that mix a
  masked card's digits with a neighbouring complete phone mask that phone. Measured without B:
  - card then phone in one text: phone lost in 87.6%;
  - card then phone in the next turn: 87.6%;
  - phone then card in the next turn: 86.9%;
  - phone then card in one text: 97.2%;
  - two phones: 81.3%.

  That would leave F-1 unfixed. With B, every one of these is 0.0%, no table row leaves a card digit, and the residual is FL-175. Confirm
  B, or say that rule 6 is literal (then rows RD-04 to RD-11, RD-27, RD-45 to RD-52, RD-61 and RD-N23 flip to "phone masked").
- **Q3. The note: a window across a caller's free-text field and a number.** Rules 4 and 6 hide both (the table's default; FL-178). D-124
  C-1, and F-01c's frozen REDs (D-129), hide only the free text and show the number. That shows up to 12 of a window's digits.
  - Default cost: a 4-digit name beside a number hides the number in 18.3% of draws.
  - Confirm the default, or choose "free text first". Then rule 4 is narrowed for the note, and rows RD-N07 to RD-N13 show the number.

## 7. Frozen tests that must change

By file and test name (`lane/w1-f01c` `b330093` holds D10's tests and F-01c's; `remainder_edges` is on `lane/d10-a` `a4b1882`). Each change
needs a test-author commit, kept apart from the code.

- `tests/unit/card_stream/complete_phone.test.ts`
  - "%s: the window from the phone's first digit is card-shaped, so it is redacted as main redacts it", the cases "E.164 with a country
    code, spaced" and "E.164 with a country code, run together": `+[M]` becomes `[M]` (RD-22, RD-23).
  - "call me at %s, then %s": the cases `416 555 0108` / `4111…` and `416 555 0106` / `4242…`, where the phone is now kept (RD-45, RD-49).
  - "%s: the window from the phone's first digit is card-shaped, so both are redacted as on main", the case "E.164, then an address":
    `+[M]` becomes `[M]`.
  - "an extension in the same sentence: the 14-digit Luhn window is redacted (D-119)": now one mark (RD-20).
  - "a card in two keyed halves after the phone: …": the phone is now kept (RD-51).
  - "a card in two %s halves after the phone: the 18-digit Luhn window takes the phone and the first half (D-119)": the phone is now kept
    (RD-52).
  - "a card in one sentence after the phone: the 18-digit Luhn window from the phone is redacted (D-119)": the phone is now kept (RD-45).
- `tests/unit/card_stream/phone_atomic.test.ts`
  - "D-1, one text: …", the cases "after +1" and "after 1": the lead goes (RD-33).
  - "D-118: … / one text, %s", the cases "after 1" and "after +1".
  - "detectCrossTurnCard, %s" and "CardScreen, %s", the cases "after 1" and "after +1" (RD-36).
- `tests/unit/card_stream/trail_edges.test.ts`
  - "R-7: … / one text: %s", "two turns, spoken: %s" and "two turns, the rest on the keypad: %s". These flip only if Q1 keeps the default
    (RD-53, RD-54).
- `tests/unit/card_redaction/remainder.test.ts`
  - "the CTO's example: a phone, then a card; …": the phone is now kept (RD-45).
  - "%s with no phone: the card and the digits after it are one mark", the cases "22 digits" and "24 digits" (RD-66).
  - "detectCrossTurnCard: the CTO's example over two turns leaves no digit of the card": `previous` is unchanged (RD-47).
- `tests/unit/card_redaction/remainder_edges.test.ts` (`lane/d10-a` `a4b1882`)
  - "a phone, a card and the digits after it are one mark" (RD-46).
  - "speech digits after that keypad are left beside the mark": `45` is kept (RD-75).
  - "three turns of continuing digits leave none" passes only through a chance window (RD-76). Reword its comment, or pick a tail whose
    continuation is certain.
  - "an exclamation mark is not a joiner, so the count stays": add the guard path, now that the list is one list (RD-69).
- `tests/unit/card_redaction/n1_redaction_equivalence.test.ts` with `n1_reference.ts`
  - The reference becomes RD-2's rules.
  - "directed: %s", the case "a phone, then a card, the old window inside the phone" (`refused` 1): RD-2 refuses no window for starting
    inside a phone.
  - "directed guard: the ruling refuses a window that starts inside a phone, so (b) is not vacuous": replace it with a guard on rule B.
  - "directed: the CTO's example and a 24-digit run leave no digit beside the mark" (RD-45, RD-66).
- `tests/unit/call_note/caller_digits.test.ts`
  - `HIDDEN` at line 26 (RD-N19).
  - "a card said as digit words beside a saved number is not shown"; "a card said as digit words on a product beside a saved number is not
    shown"; "a card said as Chinese numerals beside the caller ID is not shown"; "a card said as digit words beside a saved twelve-digit
    number is not shown"; "digit words split across the name and a product, beside the saved number, are not shown"; "dashed digits beside a
    saved number are not shown"; "full-width digits beside a saved number are not shown". In all of these the number is hidden too, if Q3
    keeps the default.
  - "a domestic number whose extension completes a card shows the number without the extension": now shown whole (RD-N15).
  - "seeded 555 numbers with an extension are never hidden unless the number itself may be a card": the oracle becomes RD-N18's.
- `tests/unit/call_note/whole_text.test.ts`
  - "the number, fine on its own, still shows" (every CASE). This changes if Q3 keeps the default.
- `tests/unit/call_note/extension.test.ts`
  - "the number is shown, the extension is not" and "never agreed to: the page shows it the same way, marked": now shown whole (RD-N16).
- Re-run, and change if they break (read in part or not at all for this spec):
  - `tests/unit/card_stream/card_chance_rate.test.ts`. It bounds card naming, which RD-2 does not change.
  - `tests/integration/follow_ups/inbound_card_screen.test.ts`.
  - `tests/integration/http/text_card_screen.test.ts`.
  - `tests/unit/receptionist/card_short_answers.test.ts`.
  - `tests/unit/receptionist/number_not_kept.test.ts`, with m-4's GIVEN cases added back.
- These stay as they are: `tests/integration/delivery/call_note_edge.test.ts` (all nine), `details.test.ts`, `joined_digits.test.ts` and
  `cut_recheck.test.ts`.
