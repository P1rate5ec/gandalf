# RD-2, redaction v2: the rule table (2026-11-30, revision 8)

Status: this is step 1 of D-132, the spec. It contains no code.

Revision 2 applies every numbered change of the independent check
(`stages/07_review/output/2026-11-30-rd2-table-check.md`, `46085ad`). Its change numbers are cited as "chk-1" to "chk-11". The next step is
step 2: qa turns every row into a frozen RED, after a non-author has re-checked the rows that flipped (chk, verdict).

Revision 3 applies the re-check (the "Re-check" section of the same check) and D-133 (Bobby via the CTO). It takes main's aside and
count-word rules (rc-a, rc-b), adds their rows, and masks a Luhn window across two adjacent phones (D-133). It also adds the note's safety
line (RD-N31).

Revision 5 applies the independent checker's "Build 1 rulings" (`2026-11-30-rd2-table-check.md`, `404bed8`, from line 457), cited as
"b1-2" to "b1-7": RD-107's rate, the B4 addition for a yes key after a keyed phone, the count-word rule narrowed to main's `isCount`, and
rule 5 bounded to phones of 12 digits or fewer.

Revision 6 applies the checker's "Round 1 rulings" (the last section of the same file, on qa report rd2-q4), cited as "r1". They withdraw
build-1 ruling 6(i) and add rule K, how a lone yes or no key after a card is read.

Expected outputs come from a reference model of this spec (`rd2/ref4.mts` in the session scratchpad; revision 3 used `ref3.mts`). It is not product code. **This spec
governs, and the model follows it** (chk-9). Rates come from seeded probes in the same place (`rates3.mts`, `note3.mts`, `t7.mts`, `t8.mts`, `t12.mts`, `t13.mts`).
The `main` figures are from the `4d0e7a0` extract.

All inputs are fictional: 555 numbers, published test cards, and the 424 242 4242-style "phones" that the frozen tests use for
card-shaped digits.

## 1. Purpose and scope

D10 and F-01 both parked on the same root: overlapping digit-window rules, patched one round at a time. RD-2 replaces both with one rule set.
There is one row per case, and each row names its entry points:

| Code | Entry point (today's function) | Guards |
|---|---|---|
| T1 | one text (`redactCardNumbers`) | each caller turn, inbound texts, finalised transcripts, the spool, web submissions, tool arguments |
| T2 | across turns (`detectCrossTurnCard` / `splitCardAcross`) | two consecutive spoken turns |
| TR | live trail (`CardScreen`, `CardDigitTrail`) | every input of a call, as stored |
| G | provider guard (`guardCallerCardTexts`) | the history before every model request; keypad entries as `[keypad: ...]` |
| K | keypad entries, through TR and G | keyed digits |
| IN | inbound texts (`inbound_messages.ts`, through T1) | one message at a time (FL-158 unchanged) |
| NT / NP | the call note's text, its page, and the call page's "Called from" | what the owner reads |

"all" means T1, T2, TR and G, wherever the input fits the path. The same rules hold in every path (Q1).

## 2. Definitions

- **Caller digit.** A digit the caller said, typed or keyed. That covers speech, keypad entries and inbound bodies. It also covers the note's
  caller fields: name, product names, request words, the saved number with its extension, and the caller ID (spoofable).
  - System-written text is never read: booking days and clocks, counts, fixed note words, owner-configured service names, ids, the business's
    own number.
- **Normaliser (one, shared).** It applies these steps, in order:
  1. Strip zero-width, soft-hyphen and bidi characters (U+00AD, U+061C, U+180E, U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069,
     U+FEFF).
  2. Apply NFKC.
  3. Map every `\p{Nd}` digit to ASCII.
  4. Map the CJK numerals 〇 零 一 to 九 to digits.
  5. Turn exotic spaces into " " and exotic dashes into "-".
  6. Read digit words: zero to nine and "oh", `double X` / `triple X`, and words glued to digits ("four111").

  This is `normalizeSpokenText` plus `digit_runs.ts`, plus the CJK map. Other number words are FL-163, unchanged.
- **Group.** One token from the normaliser.
- **Separator list (one list for every path).** Two groups of one item are one *separator-run* when nothing but at most 24 characters of the
  following stands between them:
  - whitespace;
  - `.` `,` `-` `/` `_` `·` `:` `;` `(` `)`;
  - the words dash, hyphen, slash, dot, point, and, then, space, comma, ext, extension, x;
  - the fillers uh, um, er, ah, hmm.

  Anything else ends a separator-run: `!`, `?`, `#`, `*`, `+`, quotes, and other words.
- **Word join (chk-2).** Within one item, two consecutive separator-runs that each hold **4 or more digits** belong to one *run* whatever
  stands between them: ordinary words, `!`, `?`. A window may cross such a join. Continuation may not.
- **Item join.** An item's first separator-run continues the last run of the items before it in any of these cases:
  - It is a keypad entry.
  - At most 24 characters of edge filler stand before its first digit. Edge filler is the separator list plus `! ? * #` plus these words:
    so, okay, ok, yes, yeah, it's, its, it is, is, the rest is, rest is, and the rest is, next.
  - Card words (card, visa, mastercard, amex, credit, debit) are live in the joined items, and at most 40 characters of main's lead-in words
    stand before the digits. Those words are the edge filler plus: right, now, are, that's, the, rest, of it, last, second, third, final,
    part, bit, digit(s), numbers, please, thanks, thank you.

  - (Case 4, fresh review finding 1, main's S-1 `aside && aboutACard`.) The item holds 1 or 2 digits and a card word, card words were
    live before it, and the run before it holds no card-shaped window yet (the card is not complete). It is then a short item for the
    second join. The "not complete" clause keeps a later "the card fee is 25" (RD-123).

  Items with no digits do not break a join. Eight of them in a row clear it, as on main. In the note, all caller fields join in print order.
- **Aside (rc-a, main's S-1).** An item that does not join, holds only 1 or 2 digits and no card word, and comes while a run is live neither
  joins the run nor breaks it. Its digits are a run of their own, and the next item may join the run from before it ("4111 1111" → "I have 2
  decks" → "1111 1111").
- **Second join (rc-a).** When a run holds items of only 1 or 2 digits that did join ("um 2"), windows are also tried over the run with
  those items left out. A window found there masks the digits it holds and any phone it touches. Without it, a one-digit aside joined by
  filler leaves a card group visible in 27.3% of random cards (20.4% for a bare digit); with it, 0.0%.
- **Count words (rc-b, narrowed to main's `isCount` in revision 5, b1-7).** While card words are live, a digit word is a count, not a
  digit, only in this case:
  - it comes right after last, next, first, other or final, with only whitespace between;
  - its own separator-run holds just that one digit, so a word other than a separator, or the item's end, follows it before any other
    digit ("the last four is 1111", "the last eight are 1111 1111").

  A count neither joins nor breaks a run, and it is never masked. No other digit word is a count. Revision 3's wider lead-in rule (two,
  three, four, five, six, eight before an item's digits) is deleted: it was wider than main and kept cards read out in words (qa's E1 to
  E5, RD-115). An empty prefix makes nothing a count. For the item join's lead-in test only, the count words are left out of the text
  before an item's first digit, as main's `ledIn` does.
- **Complete phone.** Consecutive whole groups of one separator-run in one of these shapes:
  - NXX NXX XXXX (3-3-4, with N = 2 to 9);
  - one NANP group of 10;
  - `1` in front of either of those;
  - one group of 11 that starts with 1;
  - `+1` in front of these;
  - `+` and one glued group of 8 to 15 digits.

  - (Fresh review finding 3.) The digits of one separator-run in one item that number exactly 10, or `1` then 10, include at least one
    single-digit group (digit words or digits said one by one), and have NANP shape. Its group starts are at its 1st, 4th and 7th
    digits after the lead (RD-126 to RD-128).

  Its **lead** is the `1`, `+1` or `+cc`. Phone words are not needed.
- **Said alone (rule 5; chk-6).** A complete phone of 12 digits or fewer in a run that holds no other digit, after the joins (b1-7).
- **Window (chk-1).** 13 to 19 consecutive digits of one run. Where a window may start:
  - at every digit that is not strictly inside a complete phone;
  - inside a phone: at its group starts and right after its lead;
  - inside a phone, at any other digit, only when the window is card-shaped.

  A window may end at any digit (D-118).
- **Card-shaped.** `isCardShaped`: an issuer prefix, a length for that prefix, and Luhn. It only ever adds masking or protects a window from
  rule B. It never keeps a digit (D-119).
- **Mark.** `[card number removed]`, written `[M]` here. Masked groups joined only by separators become one mark. A `+`, or a `(` that opens
  a masked phone, goes into the mark.
- **Continuation (rule 3, rule 4; chk-5).** What a taken window `[s, e)` masks beyond itself:
  - In the window's own item: the whole separator-run beside it, on both sides.
  - In other items, through item joins: forward to digit `s + 19` and back to digit `e − 19`.
  - Never across a word join.
  - Never into a complete phone that no taken window touches.
  - Rounded out to whole groups.
- **Touched phone.** A complete phone that holds a digit of a taken window. It is masked whole, with its lead.

## 3. Rules

The fixed rules of D-132:

1. Only caller digits count.
2. One shared normaliser.
3. Continuation stays within 19 digits of the window's start and never goes over a complete phone.
4. Digits on both sides of a mark are masked. A +1 / 1 / +cc prefix goes with them.
5. A complete phone of 12 digits or fewer said alone is never masked (invariant 7). A `+` number of 13 to 15 digits holds 1 to 6
   windows and cannot be told from a card of that length, so 6 wins there (FL-179, b1-7).
6. A Luhn-valid window of 13 to 19 digits is always masked (invariant 6).
7. Where 6 and 7 conflict, 6 wins, and the case is a named limit.

How rules 3 and 4 fit together (chk-5): rule 4 governs inside one item's separator-run. Rule 3's 19-digit bound governs across items. Neither
rule crosses a word join.

How the spec applies the fixed rules (rows cite these letters):

- **A, windows.** Every Luhn-valid window is a candidate. Every candidate is taken unless rule B drops it. No exception is made for brand,
  for phone words, or for a window that starts inside a phone (F-2).
- **B, the phone barrier (chk-3, chk-4; Q2).** B is decided in this order, so that it is not circular:
  1. A candidate that crosses no edge of any complete phone is taken. A window *crosses* a phone's edge when it holds digits on both sides of
     the phone's first digit, or on both sides of its last digit.
  2. A card-shaped candidate that starts at a phone's first digit, or right after its lead, is never dropped against that phone (D-118).
  3. A card-shaped candidate that starts strictly inside a phone and crosses its last digit is dropped against that phone only when a
     card-shaped window starts exactly at the phone's end. Otherwise it is kept against that phone.
  4. Against every other phone whose edge it crosses, a candidate is dropped only when **every digit of it outside that phone stays masked**.
     The digits count as masked when they are covered by taken windows that cross none of that phone's edges, together with those windows'
     continuation. An adjacent complete phone does **not** count (D-133). A Luhn window across two adjacent phones is therefore taken, and
     both phones are masked (FL-175(b)). The rule is Luhn only, with no brand-shape exception (D-119, D-122).

     **Addition (b1-6).** A window that starts before a complete phone and ends in a later item of 1 or 2 digits, that item being the
     run's last, is dropped when its other non-phone digits stay masked. It is judged again if more digits join. What is shown is then
     the phone plus at most 2 digits, 12 at most, so no window is shown. This keeps a phone keyed after a card when the caller then keys
     a 1 or 2 for yes or no (RD-114).
  5. Order: drops are applied until none applies. Then the remaining candidate that crosses the fewest phone edges (leftmost first, longest
     first) is taken, and step 4 runs again.

  6. **B6 (fresh review finding 2; the end-side mirror of B2).** A card-shaped window that starts at a group's first digit outside every
     phone, and ends at a phone's last digit, is never dropped against that phone (RD-124, RD-125). The group start and the phone's last
     digit keep it cheap: the broader form (any card-shaped window into a phone) loses the phone in 9.2% to 10.6% of RD-06 and RD-07
     shapes.

  B therefore never drops a window whose non-phone digits would stay visible (the change-4 row RD-99).
- **C, continuation.** As defined in section 2.
- **D, touched phone.** A touched phone is masked whole, with its lead (F-4). No fragment of a phone is ever left.
- **E, rounding.** A group that holds a masked digit is masked whole. A glued group of 20 or more digits goes whole (FL-169).
- **F, joins.** The item join and the word join (section 2).
- **G, the note (chk-8).** The fields are screened as one run, in print order. Fields are hidden in this order until the shown fields hold
  no taken window:
  1. Every caller free-text field (name, products, request) that holds a masked digit.
  2. A saved number's extension, when the number plus the extension holds a window. The exception: when a card-shaped window starts at the
     number's first printed digit (D-116), the whole number is hidden instead.
  3. A number only when it holds a window by itself, with any printed `+cc`. When the printed numbers hold a window only together, the
     order of what to keep is: the confirmed call-back number, then the caller ID, then an unconfirmed number (R2-3).
     - With a confirmed call-back, the caller ID is hidden. The note never prints `They called from` beside a confirmed call-back
       (`note.ts`), so the caller ID is hidden on the call page's "Called from" and on the Who card.
     - With an unconfirmed number (the page-only `Number given … (not confirmed)`), that number is hidden and the caller ID is kept.

     **One screen, one screening (R2-2).** Every surface the owner sees together is screened as one run with the note's fields: the note
     text, the note page, the call page's "Called from", and the Who card. The call-back number is part of that run. A field the note hides
     is hidden on every one of them. The call page's own single-number check (C-6) stays as an extra check.

  Digits are judged as printed: the unprinted `1` of a stored E.164 never counts. The sent text is screened again after the 480-character
  cut, on the fields that remain.

  Exact words for each hidden field:
  - name: the line `A name was given (not shown).`;
  - product: `a product (name not shown)`;
  - saved number: `A number was given and is not shown (it may be a card number).`;
  - caller ID: `a number not shown (it may be a card number)` in place of the number;
  - extension: `Call back 416 555 0101 (extension not shown) (confirmed on this call).`

  **The safety line (D-133, RD-N31).** A note carries the line `A number was removed for safety; please check the call recording or call
  back.` exactly once, in two cases:
  - rule G hides a whole saved number, an unconfirmed number or the caller ID;
  - rule D masked a complete phone in a caller item of the call (the transcript lost a number the caller said);
  - the note hides a number because card digits came later on the call (`details.ts` `isHidden`, line `A number was given and is not
    shown: card digits were given on this call.`) (R2-4).

  It holds no digit, so it can never complete a window. It goes right after the call-back line, or in its place when there is none. It is
  counted in the 480 characters and is never cut.
- **H, unchanged.**
  - The security code rule: a labelled 3 or 4 digit code goes only when the same text holds a card.
  - Card naming for withdrawal.
  - S-1: `burned_digits`, so that a masked number is asked for again.
  - The note's 5-digit name and product rule (S-5, D-116).
  - D-123's 13-digit count.
  - Inbound texts are screened one message at a time (FL-158).
- **K, a lone yes or no key after a card (r1; replaces build-1 ruling 6(i)).** A keypad entry that is one key, `1` or `2` (a `#` or `*`
  may follow), is read as the key only when both of these hold:
  - (a) **A card was complete before it.** A card-shaped window taken before this key ends at the last digit of an earlier item.
  - (b) **The key completes no card.** No card-shaped window that ends at this key starts where a card may begin: at an item's first
    digit, or at the first digit of a group of 4 or more digits.

  Otherwise the key is card entry: the card path runs, and no answer is read. The decision is exposed as `answer_key: "1" | "2" |
  undefined` on `CardScreen`'s `Screened`: set only when (a) and (b) hold, `undefined` for card entry. `input_handlers.ts` reads only
  this field, and RD-121's rate counts `answer_key !== undefined` (round 2). Either way the transcript keeps what rules A to E give
  (usually `[M]`), and the key's digit is never stored. Rule K decides only how the key is read, never what is masked.
  - Cost to invariant 7 (checker, section 5 LCG, seed 11, 2,000 cards per brand, six brands, three layouts): a genuine yes or no is lost
    in 0.0% after a keyed card; after a card spoken in groups of 4, 0 to 2.0% for 15 and 16 digits and at most 4.2% for Visa-19. A
    second press after a lost one is lost again in at most 1.4%. The caller is asked again, so no lead is lost.
  - Invariant 6: a card's last digit keyed alone is read as the key in 0.0% of all 36 cells.
  - Without the group starts in (b), answers lost fall to 0.0%, but a card that starts in the middle of an item would rely on (a) alone,
    which reads its last digit as a key by chance in 1.4% to 4.9%. The group starts stay.
- **L, time.** Every path is pinned linear:
  - T1 on 200,000 characters: at most 1 s of CPU time.
  - TR and G on 64K characters: at most 1 s of CPU time.

  These are absolute CPU limits (the lead's ruling, revision 8). The earlier "at most 3× main" is withdrawn: a relative limit cannot be
  measured under this machine's load (review finding 4 measured 1.2× to 27× with load about 85).

## 4. The rule table

`[M]` is the mark. "→" separates turns, and "(k)" marks a keypad entry. Under "differs from", "main" is `4d0e7a0`, "lane" is `lane/d10-a` /
`lane/w1-f01b`, and "pin" is a frozen test (section 7).

"Rev 2" in the Source column marks a row added or changed by this revision.

### 4a. Plain cases

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-01 | all | `my number is 416 555 0101` | unchanged | 5 | plain | 7 | no | – |
| RD-02 | all, IN | `my card is 4111 1111 1111 1111` | `my card is [M]` | A | plain | 6 | no | – |
| RD-03 | all | `the card is 3782 822463 10005` | `the card is [M]` | A | plain | 6 | no | – |
| RD-04 | T1, TR, G | `my number is 416 555 0101 4111 1111 1111 1111` | `my number is [M]` | A, B2 (`4165550101411` is a Visa-13 shape from the phone's first digit), D | plain, chk-3 (rev 2) | 6 wins | FL-175 | rev 1 kept the phone |
| RD-05 | T2, TR, G | `my number is 416 555 0101` → `4111 1111 1111 1111` | `my number is [M]` → `[M]` | A, B2, D, F | F-6 M6, chk-3 (rev 2) | 6 wins | FL-175 | rev 1 kept the phone; main's G masks it too |
| RD-06 | T1, TR, G | `my card is 4111 1111 1111 1111. 416 555 0123` | `my card is [M]. 416 555 0123` | A, B4, C | F-1 | 7 kept | no | lane: masked |
| RD-07 | T2, TR, G | `my card is 4111 1111 1111 1111` → `416 555 0101` | `my card is [M]` → unchanged | B4, C | F-1 | 7 | no | lane |
| RD-08 | T2, TR, G | `4111 1111 1111 1111` → `um 416 555 0101` | `[M]` → unchanged | B4, C, F | F-1 | 7 | no | lane |
| RD-09 | T2, TR, G | `my card is 4111 1111 1111 1111` → `1-800-555-0101` | `my card is [M]` → unchanged | B4, C | F-1 | 7 | no | lane |
| RD-10 | TR, G (both alike) | `my card is 4111 1111 1111 1111` → `it's 416 555 0101 for a call back` | `my card is [M]` → unchanged | B4, F (one list) | F-1 | 7 | no | lane: TR masked, G kept |
| RD-11 | T1, TR, G | `4111 1111 1111 1111, 416 555 0101` | `[M], 416 555 0101` | B4, C | F-1 | 7 | no | lane |
| RD-12 | T2, TR, G | `my card is 4111 1111 1111 1111` → `4 boxes please` | `my card is [M]` → `[M] boxes please` | C (the 17th digit) | F-1 | 7 lost | FL-177 | main keeps |
| RD-13 | T2, TR, G | `4111 1111 1111 1111` → `12 main street please` | `[M]` → `[M] main street please` | C | F-1 | 7 lost | FL-177 | main keeps |
| RD-14 | T2, TR, G | `my number is 558 555 0194 50740` → `416 555 0101` | `my number is [M]` → unchanged | A, B4 (the Maestro-shaped `5019450740416555010` drops against the second phone: its other digits are covered by the taken window `558555019450740`) | F-1, chk-4 | 7 kept (turn 2) | FL-171 (turn 1) | lane masks turn 2 |
| RD-15 | TR, G | `my card is 4111 1111 1111 1111` → `416 555 0101` → `12 Elm Street` → `2` | `my card is [M]` → `[M]` → `[M] Elm Street` → `[M]` | A (`4165550101122` passes Luhn), D, F | F-1 chain | 6 wins | FL-171 | lane masks every one, unconditionally |

### 4b. Phone with other digits

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-16 | T1, IN, TR, G | `my number is 416 555 0103, 90210` | `my number is [M]` | A, D | D-119 | 6 wins | FL-171 | – |
| RD-17 | all | `my number is 416 555 0103, 90211` | unchanged | 5 | control | 7 | no | – |
| RD-18 | T1, TR, G | `my number is 416 555 0101, 742 Evergreen Terrace` | `my number is [M] Evergreen Terrace` | A, D | D-1 | 6 wins | FL-171 | – |
| RD-19 | T1, TR, G | `my number is 416 555 0107 and 2500 is my budget` | `my number is [M] is my budget` | A, D | D-119 | 6 wins | FL-171 | – |
| RD-20 | T1, TR, G | `call me at 416 555 0123 extension 1007` | `call me at [M]` | A, D | D-119 | 6 wins | FL-171 | pin: `[M] extension [M]` |
| RD-21 | all | `call me at 416 555 0123 ext 07` | unchanged | 5 | control | 7 | no | – |
| RD-22 | T1, TR, G | `my number is +1 416 555 0101, 1200 Main Street` | `my number is [M] Main Street` | A, D | F-4 | 6 | FL-171 | pin and main: `+[M]` |
| RD-23 | T1, TR, G | `my number is +14165550101, 1200 Main Street` | `my number is [M] Main Street` | A, D | R-3, F-4 | 6 | FL-171 | pin `+[M]` |
| RD-24 | T2, TR, G | `my number is 416 555 0103` → `90210` | `my number is [M]` → `[M]` (a phone said alone in its turn, masked by the next: rule 5 does not apply, chk-6) | A, D, F | D-119 | 6 wins | FL-171 | – |
| RD-25 | T2, TR, G | `my number is 416 555 0101` → `742 Evergreen Terrace` | `my number is [M]` → `[M] Evergreen Terrace` | A, D, F | D-1 | 6 wins | FL-171 | – |
| RD-26 | TR, G, K | `call me at 416 555 0104` → `456#` (k) | `call me at [M]` → `[M]#` | A, D, F | D-1 | 6 wins | FL-171 | – |
| RD-27 | T1, TR, G | `my number is 416 555 0101, 416 555 0199` | `my number is [M]` (`4165550101416555019` passes Luhn across both phones) | A, B4 (an adjacent phone gives no cover), D | plain, D-133 (rev 3) | 6 wins | FL-175(b) | rev 2 kept both; main T1 masks 44.9%, TR 98.5% |
| RD-28 | all | `my number is 416 555 0101 or 416 555 0199` | `my number is [M] or [M]` (word join) | F, A, B4, D | plain, D-133 (rev 3) | 6 wins | FL-175(b) | rev 2 kept both; main TR 98.5% |
| RD-28r | T1, TR, G | rate: two random phones (section 5), joined by `, ` or ` or `, or said in two turns | a phone lost in 86.6% ±2.0 (555 phones); 83.8% with random NANP phones (check) | A, B4, D | D-133 (rev 3) | 6 wins | FL-175(b) | main 98.5% / 97.9% |
| RD-29 | T1, IN, TR, G | rate: `my number is NXX 555 01NN NNNNN` (generator in section 5) | masked in 30.2% ±2.0 | A, D | FL-157 re-measured, chk-7 (rev 2) | 6 wins | FL-171 | main T1 10.8%, main TR 47.7% |
| RD-97 | T1, TR, G | `I need 4 boxes of 12 by 30, call me at 416 555 0101` | unchanged (no run of 4 or more digits before the phone) | F | chk table (rev 2) | 7 | no | – |
| RD-98 | TR | `my number is 416 555 0103` → `90210`, the number still unconfirmed | both `[M]`; `burned_digits` holds `416555010390210`, so the read-back asks for the number again; the call's caller ID is not screened and stays for the call-back | H (S-1) | chk-6 (rev 2) | 7: the lead is not lost | no | – |

### 4c. A phone's shape in a card; leads; a card beside a phone

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-30 | all, IN | `my number is 424 242 4242 424242`; `my number is 424-242-4242-424242`; `my number is 424.242.4242.424242`; `my number is 4242424242 424242`; `the number is 555 555 5555 554444`; `call me at 378 282 2463 10005`; `my number is 401 288 8888 881881`; `my number is 510 510 5105 105100`; `my number is 305 693 0009 020004`; `my number is 356 600 2020 360505`; `my number is 422 222 2222 222` | the lead words, then `[M]` (for example `my number is [M]`) | A, B2, D | D-1 | 6 wins | no | – |
| RD-31 | all | `my number is 424 242 4242 424242 exp 12/27` | `my number is [M] exp 12/27` | A | D-1 | 6 | no | – |
| RD-32 | all | `my number is 424 242 4242 four two four two four two`; `my number is ４２４ ２４２ ４２４２ ４２４２４２` (U+FF14 etc.) | `my number is [M]` | 2, A | D-1 | 6 | no | – |
| RD-33 | T1, TR, G | `call me at +1 424 242 4242 424242`; `call me at 1 424 242 4242 424242`; `+44 424 242 4242 4242` | `call me at [M]`; `call me at [M]`; `[M]` | A, D | F-4 | 6 | no | pins and main: `+1 [M]`, `1 [M]` |
| RD-34 | all | `my number is 14242424242 424242`; `my number is +14242424242` → `424242` | `my number is [M]`; `[M]` → `[M]` | A, B2 | R-3 | 6 | no | main T1 keeps the first |
| RD-35 | all | `my number is 424 242 4242 42424299` | `my number is [M]` | A, E | D-118, R-1 | 6 wins | no | main `424 [M]` |
| RD-36 | T2, TR, G | `my number is 424 242 4242` → `42424299`, and the same after `1 ` / `+1 ` | `my number is [M]` → `[M]` (the lead goes) | A, D, E, F | D-118 | 6 wins | no | pins keep `1 ` / `+1 ` |
| RD-37 | TR, G | `my number is 424 242 4242` → `424` → `242`; and for G `my number is 424 242 4242` → `4242` → `42` | `[M]` in every turn | A, F | D-1 | 6 | no | – |
| RD-38 | T1, TR, G | `call me at 650 555 0123 4242422` | `call me at [M]` | A | D-119, R-2 | 6 | no | lane |
| RD-39 | T2, TR, G | `call me at 650 555 0123` → `4242422` | `[M]` → `[M]` | A, F | R-2 | 6 | FL-171 | lane |
| RD-40 | TR, G | `my number is 555 424 2424` → `242` → `424242 that's my card` | `my number is [M]` → `[M]` → `[M] that's my card` | A, D | R-4 | 6 wins | FL-171 | lane |
| RD-41 | TR, G | `my number is 555 424 2424` → `242424242 is my card number` | `my number is [M]` → `[M] is my card number` | A, D | R-4 | 6 | FL-171 | lane G |
| RD-42 | T1, TR, G, IN | `call me at 416 555 4242 4242 4242 4242` | `call me at [M]` | A, B3, D | F-2 | 6 wins | no | lane kept; main T1 `416 555 [M]` |
| RD-43 | T2, TR, G | `call me at 416 555 4242` → `4242 4242 4242` | `[M]` → `[M]` | A, B3, D, F | F-2 | 6 wins | FL-171 | lane |
| RD-44 | all | `call me at 905 555 4111 1111 1111 1111` | `call me at [M]` | A, D | F-2 | 6 | no | – |
| RD-45 | T1, TR, G | `call me at 416 555 0108 4111 1111 1111 1111` | `call me at 416 555 0108 [M]` | A, B4 (`416555010841111111` is not card-shaped; the card covers its other digits), C | D-125, D-126 | 6: no card digit; 7: kept | no | main `[M] 1111 1111`; pin `call me at [M]` |
| RD-46 | T1, TR, G | `call me at 416 555 0108 4111 1111 1111 1111 22` | `call me at 416 555 0108 [M]` | A, B4, C | D10-Q3 guard | 6, 7 | no | qa guard `call me at [M]` |
| RD-47 | T2, TR, G | `call me at 416 555 0108` → `4111 1111 1111 1111` | unchanged → `[M]` | B4, F | D-126 | 6, 7 | no | T2 pin `call me at [M]` |
| RD-48 | T1, TR, G | `call me at 416 555 0104 4111 1111 1111 1111` | `call me at 416 555 0104 [M]` | A, B4 | complete_phone pin, N1 directed | 6, 7 | no | – |
| RD-49 | T1, TR, G | `call me at 416 555 0106 4242 4242 4242 4242` | `call me at [M]` | A, B2 (`4165550106424242424`, card-shaped from the phone's first digit), D | complete_phone pin, chk-3 (rev 2) | 6 wins | FL-175 | rev 1 kept the phone; equals the pin |
| RD-50 | T1, T2, TR, G | `my number is 416 555 0123 4242 4242 4242 424299`; `my number is 416 555 0123 4242 4242 4242` → `424299` | `my number is 416 555 0123 [M]`; `my number is 416 555 0123 [M]` → `[M]` | A, B4, E | D-118 pins | 6, 7 | no | – |
| RD-51 | TR, G, K | `my number is 416 555 0106` → `42424242#` (k) → `42424242#` (k) | `my number is [M]` → `[M]#` → `[M]#` | A, B2 (`4165550106424242`), D, F | complete_phone, chk-3 (rev 2) | 6 wins | FL-175 | rev 1 kept the phone; equals the pin |
| RD-52 | TR, G | `my number is 416 555 0106` → `4242 4242` → `4242 4242` | `my number is [M]` → `[M]` → `[M]` | A, B2, D, F | D-126, chk-3 (rev 2) | 6 wins | FL-175 | rev 1 kept the phone; main TR leaves `4242 4242` |
| RD-53 | T1, TR, G | `my unit is 4106, call me at 416 555 0101` | `my unit is [M], call me at [M]` | A, F (word join), D | R-7, chk-2 (rev 2) | 6 wins | FL-171 | rev 1 kept; equals R-7 pins and main TR/G |
| RD-54 | TR, G, K | `my unit is 1007, call me at 416 555 0101` → `316` (spoken or keyed) | `my unit is [M], call me at [M]` → `[M]` | A, F, D | R-7, chk-2 (rev 2) | 6 wins | FL-171 | rev 1 kept; equals R-7 pins |
| RD-55 | T1, TR, G | `my card number is 416 555 0101 742` | `my card number is [M]` | A, D | D-1 guard | 6 | no | – |
| RD-56 | T2, TR, G | `my number is 4111 1111 11` → `11 1111`; `my number is 4111 1111` → `1111 1111` | `[M]` → `[M]` | A, F | D-1 guards | 6 | no | – |
| RD-57 | TR, G | `my number is 42424242424` → `42424` | `[M]` → `[M]` | A | M4 | 6 | no | – |
| RD-58 | TR, G | `my card starts with 4242 42` → `the numbers are 424 242 4242` | `my card starts with [M]` → `the numbers are [M]` | A, F (lead-in) | M6b | 6 | no | – |
| RD-59 | T1, TR, G | `my number is (416) 555-0101, 4111 1111 1111 1111` | `my number is [M]` | A, B2 (`4165550101411111`), D | D10 "not checked", chk-3 (rev 2) | 6 wins | FL-175 | rev 1 kept the phone |
| RD-99 | TR, G | `609 555 0140 54223` → `07013` → `4783 6664 4904 2848 4458 3930 8423 9167` | `[M]` → `[M]` → `[M]` (`609555014054223` is never left visible) | A, B4, B5 | chk-4 (rev 2) | 6 | no | rev 1 kept turn 1 |
| RD-100 | T1, TR, G | `my card is 378 282 2463 10005, 4111 1111 1111 1111` | `my card is [M]` | A, B2 (the Amex starts at the phone shape's first digit) | chk-3 (rev 2) | 6 | no | rev 1 left 10 Amex digits |
| RD-101 | T1, TR, G | `my card is 424 242 4242 424242, 12 27, 123` | `my card is [M]` | A, B2, C | chk-3 (rev 2) | 6 | no | rev 1 left the card in 7.4% |
| RD-102 | all, IN | `416 555 0104 111 1111 1111 111` (a card regrouped to start in a phone's last group) | `[M]` | A (card-shaped window inside the phone), B3, D | chk-1 (rev 2) | 6 | no | rev 1 left digits (check, 18.5% of regrouped cards) |

### 4d. Continuation, both sides of the mark, separators

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-60 | T1, TR, G | `it is 4111 1111 1111 1111 00002` | `it is [M]` | A, C | F-3 | 6 | no | main `4111 [M]` |
| RD-61 | T1, TR, G | `4111 1111 1111 1111. 416 555 0005` | `[M]. 416 555 0005` | A, B4, C | F-3 | 6, 7 | no | main `4111 1111 [M]` |
| RD-62 | T1, TR, G | `my card is 4111 1111 1111 1111 22 33` | `my card is [M]` | C | D10-Q3 | 6 | no | – |
| RD-63 | T1, TR, G | the card followed by each of: ` two two`; ` double one`; U+2013 then `22`; U+2014 then `22`; `/22`; U+00A0 then `22`; U+2009 then `22`; ` ` then U+0662 U+0662; U+FF0F then `22` | `my card is [M]` | 2, C | D10-Q3 guards | 6 | no | – |
| RD-64 | T1, TR, G | `my card is 4111 1111 1111 1111 4242 4242 4242 4242` | `my card is [M]` | A | D10-Q3 | 6 | no | – |
| RD-65 | T1, TR, G | `it is 4111 1111 1111 1111 1111` | `it is [M]` | C | D-126 | 6 | no | – |
| RD-66 | T1, TR, G | `it is 4111 1111 1111 1111 1111 11`; `it is 4111 1111 1111 1111 1111 1111` | `it is [M]` (both) | C (rule 4: the whole separator-run in one item) | D-126, chk-5 (rev 2) | 6 | no | rev 1 left digits |
| RD-67 | T1, TR, G, IN | `it is 4111_1111_1111_1111`; `it is 4111` U+00B7 `1111` U+00B7 `1111` U+00B7 `1111` | `it is [M]` | separator list | D10-Q3 RED | 6 | no | main and lane keep it |
| RD-68 | T1, TR, G | `it is 4111 1111 1111 1111_1111`; the same with U+00B7 | `it is [M]` | C | D10-Q3 RED | 6 | no | lane `[M]_1111` |
| RD-69 | all, G included | `my card is 4111 1111 1111 1111! 12 boxes` | `my card is [M]! 12 boxes` | `!` ends a separator-run; `12` has fewer than 4 digits, so there is no word join | D10-Q3 | 7 | no | lane G masks it |
| RD-70 | T1, TR, G | `my card is 4111 1111 1111 1111. 12 boxes` | `my card is [M] boxes` | C | D10-Q3 | 7 lost | FL-177 | – |
| RD-71 | all, G included | `my card is 4111 1111 1111 1111 for 14 boxes` | `my card is [M] for 14 boxes` | F (fewer than 4 digits) | remainder control | 7 | no | lane G |
| RD-72 | T2, TR, G | `my card number is 4111 1111 1111 1111` → `the house is 14` | `my card number is [M]` → unchanged | F | remainder control | 7 | no | – |
| RD-73 | T2, TR, G | `my card number is 4111 1111 1111 1111` → `1111`; the same → `four five` | `my card number is [M]` → `[M]` | C, F | D-126 | 6 | no | – |
| RD-74 | TR, G, K | `my card number is 4111 1111 1111 1111` → `1111` (k) | `my card number is [M]` → `[M]` | C, E, F | D10-Q3 RED | 6 | no | lane |
| RD-75 | TR, G, K | `my card number is 4111 1111 1111 1111` → `1111` (k) → `45` | `my card number is [M]` → `[M]` → `[M]` (window `111111111111111114` from digit 3) | A, E | D10-Q3 RED, chk-5 (rev 2) | 6 | no | rev 1 kept `45` |
| RD-76 | TR, G | `my card number is 4111 1111 1111 1111` → `22 33` → `44` | `[M]` → `[M]` → `[M]` | A, C | D10-Q3 guard | 6 | no | – |
| RD-77 | TR, G, K | `my card is 4111 1111 1111 1111` → `416 555 0101#` (k) | `my card is [M]` → unchanged | B4, C | F-6 M10 | 7 | no | new keep pin |
| RD-78 | TR, G, K | `4111 1111 1111 1111#` (k) → `416 555 0101` | `[M]#` → unchanged | B4, C | final review | 7 | no | – |
| RD-79 | TR, G | `4111 1111` → `okay` → `1111 1111` | `[M]` → `okay` → `[M]` | A, F | card_stream | 6 | no | – |
| RD-80 | T1, TR, G | `my card is 4111 1111 1111 1111 cvv 123` | `my card is [M] cvv [security code removed]` | H | main | 6 | no | – |
| RD-81 | T1, TR, G | `my card is 4111 1111 1111 1111 123` | `my card is [M]` | C | plain | 6 | no | – |
| RD-82 | T1 | `"a " × 80`, then `my card is 4111 1111 1111 1111 22` | holds `[M]`, no digit | C | D10-Q3 | 6 | no | – |
| RD-103 | T1, TR, G | `my card is 4111 1111 wait 1111 1111`; `4111 1111? 1111 1111` | `my card is [M] wait [M]`; `[M]? [M]` | A, F (word join) | chk-2 (rev 2) | 6 | no | rev 1 kept the whole card |
| RD-104 | T2, TR, G | `my card is 4111 1111` → `wait 1111 1111`; also `sorry the rest is 1111 1111`, `the next ones are 1111 1111`, and `my card is 4111 1111 1111` → `hold on 1111` | each unchanged | (no join: these words are neither edge filler nor lead-in) | chk-2, rc (rev 3) | 6: kept | FL-174 | main keeps every one too |
| RD-109 | TR, G | `4111 1111` → `I have 2 decks` → `1111 1111` | `[M]` → `I have 2 decks` → `[M]` | A, F (aside) | rc-a (rev 3) | 6 | no | rev 2 kept all three; equals main |
| RD-110 | TR, G | `my card is 4111 1111` → `hold on 1 second` → `1111 1111`; also with `give me 2 minutes` and `about 3 of them` as the aside | `my card is [M]` → the aside unchanged → `[M]` | A, F (aside) | rc-a (rev 3) | 6 | no | rev 2 kept; equals main |
| RD-111 | TR, G | `my card is 4111 1111` → `the last eight are 1111 1111`; also `the last eight digits are 1111 1111` | `my card is [M]` → `the last eight are [M]` (and `the last eight digits are [M]`) | A, F (count words: "eight" follows "last", and "are" or "digits" follows it) | rc-b (rev 3); rule narrowed in rev 5 (qa E1 to E5), still masked | 6 | no | rev 2 kept; main the same digits masked |
| RD-112 | TR, G | `my card is 4111 1111 1111 1111` → `the last four is 1111` | `my card is [M]` → `the last four is [M]` ("four" is a count) | C, F (count words) | rc-b (rev 3); rule narrowed in rev 5 (qa E1 to E5), still masked | 6 | no | rev 2 masked "four" as a digit |
| RD-113 | TR, G | rate: a random Visa-16 said `my card is AAAA BBBB` → `um N` (or `N`) → `CCCC DDDD`, seed 11, N 2,000 | no card group left: 0.0% | A, F (second join) | rc-a (rev 3) | 6 | no | rev 2 left a group in 27.3% (20.4% bare) |
| RD-114 | TR, G, K | `my card is 4111 1111 1111 1111` → `416 555 0101#` (k) → `1` (k); also with `2` (k) as the last key | `my card is [M]` → unchanged → unchanged | B4 addition, C (continuation stops at the untouched phone) | b1-6 (rev 5) | 7: the phone and the yes are kept; 6: no window shown | no | rev 3: phone and key masked (a random Visa-16 then a 555 phone: lost 60.3% after `1`, 24.4% after `2`; checker, keyed card: 50.2% / 53.5%); rev 5: 0.0%, no window shown |
| RD-115 | TR, G (E1 to E4), T1 (E5) | E1: `can I pay by card` → `four one one one one one one one one one one one one one one one`. E2: `can I pay by card` → `four one one one 1111 1111 1111`. E3: `my card number` → `three seven eight two eight two two four six three one zero zero zero five`. E4: `my card number is` → `four one one one` → `one one one one` → `one one one one` → `one one one one`. E5: `four two four two 4242 4242 4242 visa` | E1, E2, E3: the card turn is `[M]`. E4: every card turn is `[M]`. E5: `[M] visa`. The card is also named | 2, A, F (no count word: none follows last, next, first, other or final) | qa edge review E1 to E5 (rev 5) | 6 | no | rev 3 kept all five (its lead-in count rule, wider than main); main masks them |
| RD-116 | T1, TR, G | `my card is 4111 next one one one one 1111 1111` | `my card is [M] next [M]` | A, F (word join; "one" after "next" is followed by digits, so it is no count) | qa edge review E6 (rev 5) | 6 | no | rev 3 kept it |
| RD-117 | T1, IN, TR, G | rate: `call me at +D…` with 12, 13, 14 and 15 digits (section 5 generator: `+`, then `1 + rnd(9)`, then `rnd(10)` digits); and the fixed `call me at +4222222222222` | masked in 0.0% / 10.0% / 20.8% / 29.4%, ±2.0 each; the fixed one `call me at [M]` (13 digits, Luhn from its first digit) | 5 (12 digits or fewer), 6, A, D | b1-7 (rev 5) | 6 wins | FL-179 | – |
| RD-118 | TR, G, K | `7` (k), each key its own entry, × 45 → `411111111111111` (k) → `hmm` (speech) → `1` (k) | the first 27 `7` entries unchanged, the next 18 each `[M]`; the card `[M]`; `hmm` unchanged; the `1` `[M]`, and it is card entry (`answer_key` undefined): it fails (a), since no card-shaped window ends at the end of an earlier item, and (b), since `4111111111111111` starts at the card item's first digit. A key that completes a card is card entry; the 18 keys within 19 digits of the card's windows are masked and the 27 before them kept (rule C; earliest window `[29, 46)`) | A, C, K | qa rd2-q4 F2, r1, round 2 (rev 7) | 6 | no | the build read the `1` as yes, and masks item 0 too (code bug, round 2) |
| RD-119 | TR, G, K | `my card is 4111 1111 1111 1111` → `2#` (k) | `my card is [M]` → `[M]#`; the key is read as "no" ((a) holds: `4111111111111111` ends at item 1's last digit; (b) holds: no card-shaped window ending at the `2` starts at an item's first digit or a 4-digit group's first digit). The same with `1` is read as "yes". Rate: a genuine key after a keyed card lost 0.0%; after a spoken grouped card 0 to 2.0% (15, 16 digits), at most 4.2% (Visa-19); a card's last digit read as a key 0.0% (checker) | C, K | qa rd2-q4 F3, r1 (rev 6) | 7 kept, 6 held | no | build 1: the key went the card path, 32% to 47% of answers lost |
| RD-120 | TR, G | `my card is 4111 1111 1111 111` → `next one` | unchanged → unchanged (the last digit is a count, rule rc-b; the 15 digits hold no window) | rc-b, A | r1 (rev 6), qa "seen, not pinned" | 6 kept | FL-174 | main the same |
| RD-121 | TR, G, K | rate: a complete first card (six brands; keyed whole with `#`, or spoken in groups of 4), then a second card keyed one digit per entry, first key `1` (UATP) or `2` (MC 2-series); seed 11, 2,000 cards per cell (`t17.mts`) | the first key is read as an answer in 98.8% overall, 88.0% to 100.0% by cell, ±2.0; every item's transcript text as rules A to E give | K | r1 (rev 6) | 6 held; invariant 3 cost | FL-183 | – |
| RD-122 | TR, G | `visa 4111 1111` → `my card is 11` → `11 1111` | `visa [M]` → `my card is [M]` → `[M]` | F (item join, case 4), A | fresh review finding 1 (rev 8) | 6 | no | ref4 kept all three. Leak (8+ card digits shown), section 5 LCG seed 11, N 2,000 (checker): head 14 → `my card is NN` 75.6% → 0.0%; head 15 → `the visa ends with N` 54.8% → 0.0%; 8 → `and the card is NN` → 6 100% → 0.0% |
| RD-123 | TR, G | `my card is 4111 1111 1111 1111` → `the card fee is 25` | `my card is [M]` → unchanged (the card is complete, so case 4 does not join) | F (case 4's "not complete" clause) | fresh review finding 1 (rev 8) | 7 | no | card → `the card fee is NN` masked 0.0% (without the clause, 100%) |
| RD-124 | T1, TR, G | `my number is 538 555 0128, my card is 547260 5749277608` | `my number is [M], my card is [M]` (the phone goes because `5385550128547260` is a Mastercard-16 from its first digit, B2, FL-175(a); B6 keeps the card's window ending at the next phone shape) | A, B2, B6 | fresh review finding 2 (rev 8) | 6 | FL-175(a) | ref4 left `5749277608`. Leak: a 555 phone then a card 6 + 10 with a NANP tail 42.4% → 0.0%; said 4-2-3-3-4 41.3% → 0.0%; RD-06, RD-07 and a glued phone after a card lose the phone 0.0% → 0.0% (checker) |
| RD-125 | TR, G | `my number is 538 555 0128` → `it's 547260 5749277608` | `my number is [M]` → `it's [M]` | A, B2, B6, F | fresh review finding 2 (rev 8) | 6 | FL-175(a) | ref4 left `5749277608` |
| RD-126 | TR, G | `my card is 4111 1111 1111 1111` → `four one six five five five zero one zero one` | `my card is [M]` → unchanged | complete phone (finding 3), B4, C | fresh review finding 3 (rev 8) | 7 | FL-175(a) | ref4 masked the phone. Phone lost, checker: card → phone in words 100% → 1.1%; card → `it's` + words 100% → 1.0%; the same phone said alone 0.0% → 0.0%. Leaks 0.0% before and after (a card's tail of 10 in words or mixed, a card half in words, all in words over two turns) |
| RD-127 | T1, TR, G | `my card is 4111 1111 1111 1111. my number is four one six five five five zero one zero one` | `my card is [M]. my number is four one six five five five zero one zero one` | complete phone (finding 3), B4, C | fresh review finding 3 (rev 8) | 7 | FL-175(a) | ref4 masked it; lost 100% → 1.1% (checker) |
| RD-128 | TR, G | `my card is 4111 1111 1111 1111` → `416 five five five 0101` | `my card is [M]` → unchanged | complete phone (finding 3), B4, C | fresh review finding 3 (rev 8) | 7 | FL-175(a) | ref4 masked it; lost 100% → 1.1% (checker) |
| RD-129 | T1, TR, G | `call me at 290 824 6402-08482-64-41` | unchanged | window starts (chk-1: inside a phone, only group starts, after the lead, or card-shaped) | fresh review finding 6 (rev 8) | 6 kept (Luhn only, not card-shaped) | FL-184 | – |
| RD-105 | T1, TR, G | `my card is 4111 1111 1111 1111 for 1111 boxes` | `my card is [M] for 1111 boxes` (no window crosses the word; continuation does not) | F, C | chk-5 (rev 2) | – | FL-176 | – |
| RD-106 | TR, G | `my card is 4111 1111 1111 1111` → `159` → `four five` | `my card is [M]` → `[M]` → `four five` (past the 19th digit, and no window holds it) | C | chk-5 (rev 2) | – | FL-176 | – |
| RD-107 | T1, TR, G | rate: `my card is <random Visa-16, 4-4-4-4> for NNNN boxes` | `NNNN` masked in 93.7% ±2.0 (windows cross the word join; the checker's count, `rnd(10000)`, which the build and `ref3.mts` match: b1-2) | A, F | chk-2 cost (rev 2) | 7 lost | FL-177 | rev 1 0%; main T1 0% |

### 4e. Glued groups, digit words, Unicode, time

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-83 | all, IN | `call me on 4222222222222`; `my number is 4111111111111111`; `text me at +4111111111111111` | `call me on [M]`; `my number is [M]`; `text me at [M]` | A, D | N1 directed | 6 | no | – |
| RD-84 | all, IN | `my code is 41111111111111111`; `ref 42424242424242421`; `my account 37828224631000512` | `my code is [M]`; `ref [M]`; `my account [M]` | A, E | D-130 | 6 | FL-172 | main and lane keep them (FL-170) |
| RD-85 | all, IN | `ref 94111111111111111`; `my card is 94111111111111111` | `ref [M]`; `my card is [M]` | A (a window may start at any digit) | D-130, chk-1 (rev 2) | 6 | FL-172 | rev 1 kept; main TR/G mask it |
| RD-86 | all, IN | `41111111111111111111`; `card 4111111111111111123`; `it is 41111111111111111111112222` | `[M]`; `card [M]`; `it is [M]` | A, E | D-126, FL-169 | 6 | no | main keeps them |
| RD-87 | T2, TR, G | `it is 4111` → `11111111111111111111`; `my card number is` → `41111111111111111111` | `it is [M]` → `[M]`; unchanged → `[M]` | A, E, F | D-126 | 6 | no | – |
| RD-88 | T1, IN, TR, G | rate: glued random numbers of 14 / 17 / 19 digits (section 5) | masked in 27.9% / 81.7% / 95.1%, ±2.0 each | A, E | D-130, chk-1 (rev 2) | 6 wins | FL-172 (Q1) | main T1 9.8%; main TR the same as here |
| RD-89 | all | `my number is four one one one one one one one one one one one one one one one` | `my number is [M]` | 2, A | D-1 guard | 6 | no | – |
| RD-90 | all, IN | `四一一一 一一一一 一一一一 一一一一` | `[M]` | 2 | D-129 | 6 | no | main keeps it |
| RD-91 | all, IN | `4111`, U+200B, `1111`, U+200B, `1111`, U+200B, `1111` | `[M]` | 2 | rule 2 | 6 | no | – |
| RD-92 | T1 | 5,000 zeros, each followed by a space; `1x` × 100,000 (200,000 characters) | one `[M]`; the second unchanged; each at most 1 s of CPU time | L | D-2, N1 | – | no | – |
| RD-93 | TR, G | `call me at 424 242 4242. ` × 2,600 (64K characters) | at most 1 s of CPU time; one string per turn | L | R-5, F-5 | – | no | – |
| RD-108 | all, IN | `it's 94111 1111 1111 1111` (the card glued into its first spoken group) | `it's [M]` | A | chk-1 (rev 2) | 6 | no | rev 1 left the card in 59.3% |

### 4f. Inbound texts

| Id | Entry | Exact input | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-94 | IN | `Hi, card 4111 1111 1111 1111 thanks` | stored as `Hi, card [M] thanks` (normalised text) | A | FL-98 | 6 | no | main stores it as it came |
| RD-95 | IN | message 1 `4242 4242`, then message 2 `4242 4242`, same sender | each stored as it came | H | D-120 | 6 kept | FL-158 | – |
| RD-96 | IN | message 1 `card 4111 1111 1111 1111`, then message 2 `cvv 123` | `card [M]`, then message 2 as it came | H | D-120, m-3 | 6 | FL-158 | – |

### 4g. The call note (text NT, page NP, call page CP)

The time zone is America/Toronto, so the year 2030 dates are UTC−5. The "kept" lines read as in the design: `Maria Lopez (confirmed on this
call).`, `Call back 416 555 0100 (confirmed on this call).`, `They called from 416 555 0100 (not proof of who called).`. The hidden
wording is rule G's.

| Id | Entry | Exact input (note records) | Expected output | Rules | Source | Inv. 6 / 7 | Named limit? | Differs from |
|---|---|---|---|---|---|---|---|---|
| RD-N01 | NT, NP | name `Maria Lopez`, saved `+14165550100`, booked Tue 1 Jan 2030 00:05 | `Booked Tue 1 Jan 00:05.`, `Call back 416 555 0100 (confirmed on this call).` and `Maria Lopez (confirmed on this call).` all shown | 1 | R3-1 | 7 | no | lane hides 16% |
| RD-N02 | NT, NP | the same with two bookings: Tue 1 Jan 2030 08:00 and Sun 6 Jan 2030 09:05 | all shown | 1 | R3-1 | 7 | no | lane hides 41.8% |
| RD-N03 | NT, NP | caller ID `+14165550100`, name `Maria Lopez`, one booking | `They called from 416 555 0100 (not proof of who called).` and the name shown | 1 | R3-1 | 7 | no | lane |
| RD-N04 | NT, NP | saved `+14165550123`, 100 messages waiting | `100 messages to approve` and `Call back 416 555 0123 (confirmed on this call).` shown | 1 | R3-1 | 7 | no | lane |
| RD-N05 | NT, NP | rate: 300 draws of `draw(129)` from `caller_digits.test.ts` (saved `+141655501NN`, one random booking) | 0 lost (tolerance 0) | 1 | R3-1 | 7 | no | – |
| RD-N06 | NT, NP | name `Maria Lopez`, or product `Deck boards`, with a booking | shown | G | R3-4 | 7 | no | lane |
| RD-N07 | NT, NP | name `Unit 4111`, saved `+14165550123 ext 07` | `A name was given (not shown).`; `Call back 416 555 0123 ext 07 (confirmed on this call).` | G1 | C-1, chk-8 (rev 2) | 6 and 7 both held | FL-178 | rev 1 hid the number; equals the whole_text pin |
| RD-N08 | NT, NP | name `Unit four one one one`, saved `+14165550123 ext 07` | name hidden; `Call back 416 555 0123 ext 07` shown | 2, G1 | R3-2, chk-8 (rev 2) | 6, 7 | FL-178 | equals the caller_digits pin |
| RD-N09 | NT, NP | product `Bolt four one one one`, saved `1111 1111 1111` | `Product inquiry: a product (name not shown).`; `Call back 1111 1111 1111` shown | 2, G1 | R3-2, chk-8 (rev 2) | 6, 7 | FL-178 | equals the pin |
| RD-N10 | NT, NP | name `四二四二`, caller ID `+424242424242` | name hidden; `They called from +424242424242` shown | 2, G1 | R3-2, chk-8 (rev 2) | 6, 7 | FL-178 | equals the pin |
| RD-N11 | NT, NP | name `four two four two` (and name `4242`), saved `+424242424242` | name hidden; `Call back +424242424242` shown | 2, G1 | R3-2, C-1, chk-8 (rev 2) | 6, 7 | FL-178 | equals the pins |
| RD-N12 | NT, NP | name `four one`, product `one one`, saved `+14165550123 ext 07` | name and product hidden; `Call back 416 555 0123 ext 07` shown | 2, G1 | R3-2, chk-8 (rev 2) | 6, 7 | FL-178 | equals the pin |
| RD-N13 | NT, NP | name `4-111`, or `４１１１`, or `Visa 4111`; saved `1111 1111 1111` | name hidden; `Call back 1111 1111 1111` shown | 2, G1 | caller_digits, C-1, chk-8 (rev 2) | 6, 7 | FL-178 | equals the pins |
| RD-N14 | NT, NP | name `four one one one`, products `one one one one a`, `one one one one b`, `one one one one c` | all hidden; `Product inquiry` kept | 2, G1 | D-123 | 6 | FL-161 | – |
| RD-N15 | NT, NP | saved `+14165550100 ext 0005`, also `ext 00056` and `ext 000500` | `Call back 416 555 0100 ext 0005 (confirmed on this call).` shown whole (the printed digits hold no window) | G | C-2, R3-3 | 7 | no | pin `(extension not shown)` |
| RD-N16 | NT, NP | saved `+14165550101 ext 12`, `+14165550109 ext 123` | shown whole, with the extension | G | C-2 | 7 | no | extension.test pin |
| RD-N17 | NT, NP | saved `+14242424242 ext 424242` | `A number was given and is not shown (it may be a card number).`, then the safety line | G2 exception (card-shaped from the first printed digit) | D-116, S-1 | 6 wins | FL-178 | – |
| RD-N18 | NT, NP | rate: F-01c draw: 300 draws of `draw(130)` (saved `+141655501NN ext` + 2 to 6 digits) | 34 hidden (card-shaped from the first digit, such as `416 555 0147 ext 545658`), each with the safety line; 38 `(extension not shown)`; 228 whole; tolerance 0 | G2 | F-01c blocked report, chk-8 (rev 2) | 6 wins for the 34 | FL-178 | pin "never hidden unless …" |
| RD-N19 | **test fix, not a rule row** | `caller_digits.test.ts` line 26, `HIDDEN = "not shown"`, also matches `(extension not shown)` | `HIDDEN` becomes `is not shown (it may be a card number)` | – | F-01c contradiction 1 | – | no | pin |
| RD-N20 | NT, NP, CP | caller ID `+378282246310005`; `+4222222222222` | `a number not shown (it may be a card number)` in the text, on the page and in "Called from"; the note also carries the safety line | A, G3 | D-116, C-6 | 6 wins | FL-159 | – |
| RD-N21 | NT, NP | saved `+4111111111111111`, `+378282246310005`, `3782 822463 10005` | `A number was given and is not shown (it may be a card number).`, then the safety line | A, G3 | D-116 | 6 | no | – |
| RD-N22 | NT, NP | name `四一一一一一一一一一一一一一一`; name `four one one one one one x one one one one one one x one one one one` | name hidden (the first by S-5; the second by a window) | 2, G1, H | F01-A edge tests | 6 | no | – |
| RD-N23 | NT, NP, CP, Who | (a) confirmed: saved `+14165550123` agreed on read-back, caller ID `+14165550199`. (b) unconfirmed: proposed `+14165550123` never agreed, caller ID `+14165550199`. Rate: 4,000 draws of each, printed `NXX 555 01NN` pairs (seed 11) | (a) note text and page: `Call back 416 555 0123 (confirmed on this call).`, then the safety line; call page `Called from a number not shown (it may be a card number)`; the Who card hides the caller ID. (b) page: `A number was given and is not shown (it may be a card number).`, then the safety line, then `They called from 416 555 0199 (not proof of who called).`; "Called from" and the Who card show `+14165550199`. Note text (b): the safety line, then `They called from 416 555 0199 (not proof of who called).`; the hidden-number line stays page-only, as the unconfirmed number is (S-8). `41655501234165550199` holds a Luhn window. Rate: (a) caller ID hidden 86.6% ±2.0, call-back 0.0%; (b) the unconfirmed number hidden 86.6% ±2.0, caller ID 0.0% | A, B4, G3, one screening | R3-1, D-133, R2-2, R2-3 (rev 3) | 6 wins; 7 keeps the number that can be called | FL-175(b) | rev 3 first draft printed both lines and left "Called from" shown |
| RD-N24 | NP | Who card: name `4242`, caller ID `+424242424242` printed next to it | name hidden; the caller ID shown | G1 | R3-7, chk-8 (rev 2) | 6, 7 | FL-178 | rev 1 hid both |
| RD-N25 | NT, NP | `cut_recheck`: name `Lee 4242`; saved `+14165550123 ext 09`; products `Bolt 9`, `Nut`, `Pipe` (each padded with `a` to 60 characters); service `Roof and gutter repair` (padded to 170) | sent text after the cut: name hidden, `Call back 416 555 0123 ext 09` shown. Page: name and the `Bolt 9` product hidden, number shown | G (screened again after the cut) | FL-164 | 6, 7 | no | – |
| RD-N26 | NT, NP | services configured as `4111`, `1111a`, `1111b`, `1111c` | shown | 1 | D-127 | – | FL-166 | – |
| RD-N27 | NT, NP | bookings Fri 4 Jan 2030 13:56, Fri 4 Jan 2030 07:44, Mon 28 Jan 2030 05:29 | shown; never read | 1 | D-127 | 7 | FL-167 closes | lane |
| RD-N28 | NT, NP | name `security code is 123`, no card | shown | H | D-127 | – | FL-168 | – |
| RD-N29 | NT, NP | name `forty-one eleven eleven eleven eleven eleven eleven eleven`; name `肆壹壹壹壹壹壹壹壹壹壹壹壹壹壹壹` | shown | 2 (outside the set) | C-7 | 6 kept | FL-163 | – |
| RD-N31 | NT, NP | name `Maria Lopez`; saved `+14242424242 ext 424242`; caller ID `+14165550199` | `Maria Lopez (confirmed on this call).`; `A number was given and is not shown (it may be a card number).`; `A number was removed for safety; please check the call recording or call back.`; `They called from 416 555 0199 (not proof of who called).` The safety line appears once | G, the safety line | D-133 (rev 3) | 7's intent, 6 held | no | new |
| RD-N32 | NT, NP | caller turns `my number is 416 555 0103` → `90210` (RD-24, both masked by rule D); saved `+14165550188` confirmed later; no caller ID | `Call back 416 555 0188 (confirmed on this call).`, then `A number was removed for safety; please check the call recording or call back.` | D, the safety line | D-133 (rev 3) | 7's intent | no | new |
| RD-N33 | CP | the call page of RD-N23(a): note `Call back 416 555 0123 (confirmed on this call).`, `call.from_e164` `+14165550199` | `<dt>Called from</dt><dd>a number not shown (it may be a card number)…`; the page body holds no `4165550199` | one screening | R2-2 (rev 3) | 6 | FL-175(b) | today's C-6 check shows it |
| RD-N34 | Who card | the Who card of RD-N23(a), and of RD-N24 (name `4242`, caller ID `+424242424242`) | N23(a): the caller ID is hidden, and the card says `a number not shown (it may be a card number)`. N24: the name is hidden and the caller ID is shown, as the note | one screening | R2-2 (rev 3) | 6, 7 | FL-175(b), FL-178 | – |
| RD-N35 | NT, NP | saved `+14165550123` committed at 10:00 UTC, then a card `4111 1111 1111 1111` said at 10:02 UTC; no caller ID | `A number was given and is not shown: card digits were given on this call.`, then `A number was removed for safety; please check the call recording or call back.`, once | H (`isHidden`), the safety line | R2-4 (rev 3) | 7's intent, 6 held | no | new |
| RD-N30 | NT, NP | rate: 3,000 draws of name `Unit NNNN` beside saved `+141655501NN` (seed 130) | name hidden in 29.3% ±2.5; number hidden in 0.0% | G1 | C-1, chk-8 (rev 2) | 7 | FL-178 | rev 1 hid 18.3% of numbers |

**Row count: 165.** That is 130 voice, text and inbound rows (RD-01 to RD-129 and RD-28r) and 35 note rows (RD-N01 to N35). A row that lists alternatives asks for one
RED for each.

Revision 2 changed 28 rows:
- the six B flips: RD-04, 05, 49, 51, 52, 59;
- RD-29, 53, 54, 66, 75, 85, 88;
- RD-N07 to N13 (7 rows), N18, N24, N30;
- RD-24, which only gained the "said alone" note;
- RD-N19, now marked as a test fix.

It also added 12 rows: RD-97 to RD-108.

Revision 3 changed 8 rows:
- RD-27 and RD-28, now masked (D-133);
- RD-104, widened to every split main keeps;
- RD-N17, N18, N20 and N21, which now carry the safety line;
- RD-N23: the caller ID is hidden, with the line.

It also added 8 rows: RD-28r, RD-109 to RD-113, RD-N31 and RD-N32. Every changed and added row was re-run on `ref3.mts`. Every other row
gives the same output on `ref3.mts` as on `ref2.mts`, including the note rows N01 to N30 apart from N23.

Re-check 2 (R2-1 to R2-4) rewrote RD-N23 into its confirmed and unconfirmed forms, added RD-N33 to N35, and added one sentence to FL-174.
The rows to check before freezing are RD-N23 (both forms), N33, N34 and N35.

Revision 5 (build 1 rulings) changed RD-107 (93.7%), the source columns of RD-111 and RD-112, rule 5 and its definition, the count-word
rule and rule B4. It added RD-114 to RD-117 and FL-179. On `ref4.mts` every earlier row gives the same output as on `ref3.mts`, and every
rate of section 5 is unchanged except RD-107's correction.

Revision 6 (round 1 rulings) added rule K, RD-118 to RD-121, a sentence in FL-174, and FL-183. Rule K changes no masking: every row's
expected text is the same on `ref4.mts`; RD-118 and RD-119 were run through it and a probe of rule K (`t16.mts`).

Revision 7 (round 2 rulings) rewrote RD-118: `hmm` before the key, and the first 27 keys kept by rule C (`ref4.mts`, `t18.mts`). Rule K
now names its field, `answer_key`.

Revision 8 (fresh review rulings, `3b50c41`) added item join case 4, B6, the finding-3 complete phone, rows RD-122 to RD-129 and FL-184.
It renumbered this spec's FL-180 to FL-183, since unit m-1 lands FL-180 to FL-182 first. Spec L now sets absolute CPU limits. On
`ref5.mts` (ref4 plus the three rules) every earlier row gives the same output, and RD-122 to RD-129 give the checker's outputs
exactly.

## 5. Named limits to write (`docs/limitations.md`, with RD-2's docs)

**Generators (chk-11).** Every rate uses one generator.
- Seed 11 and the update `x ← (1103515245·x + 12345) mod 2^31`, with `rnd(n) = x mod n`.
- 4,000 draws. Tolerance ±2.0 points (about 2.5 σ).
- Phone: `(200 + rnd(700)) 555 01 pad2(rnd(100))`. ZIP: `pad5(rnd(100000))`.
- Glued numbers: `1 + rnd(9)`, then 6 and 7 digits (14), 8 and 8 digits (17), or 9 and 9 digits (19).
- Cards: Visa-16 drawn until Luhn passes.
- Note draws use `draw(129)` and `draw(130)` from `caller_digits.test.ts`, or the same LCG with seed 130.

| FL | Limit | Replaces |
|---|---|---|
| FL-171 | A phone in one run with other digits is masked whole when a window passes Luhn. That covers digits in the same text, after a word join, or in a later item, including a phone said alone in its own turn that later items complete (chk-6). Measured: ZIP 30.2%, house number 19.4%, `extension` + 3 digits 9.7%, `ext` + 4 digits 20.9%, ZIP said next turn 30.2%, `unit NNNN, call me at <phone>` 28.0%. For T1 and inbound texts this is a rise from main T1's 10.8%. For TR and G it is a fall from main's 47.7%. The cause is D-118 and D-119: windows from the phone's first digit that end inside the ZIP. It cannot be reduced without breaking those rulings. Show the figure to Bobby; it does not block the REDs (chk-7). Rows RD-14 to RD-29, RD-39 to RD-43, RD-53, RD-54 | FL-157 |
| FL-172 | A glued group that holds a Luhn window is masked whole. Random numbers of 14 digits 27.9%, 17 digits 81.7%, 19 digits 95.1%, in every path, inbound texts included. That equals main TR and G. Rows RD-84, RD-85, RD-88; Q1 | FL-170 |
| FL-173 | Withdrawn. A card glued after another digit is now masked (RD-85, RD-108) | – |
| FL-174 | A card split across items by words that are neither edge filler nor lead-in is kept. Examples: "wait 1111 1111", "sorry the rest is 1111 1111", "hold on 1111", "it ends 1111", "ends in 1111", "the next ones are 1111 1111", "the other four are … / and the final four are …". Main keeps every one of these too (re-check): no card digit that main removes is kept. Asides of 1 or 2 digits and count words no longer split a card (RD-109 to RD-113). A card's last digit said as a lone count word after last, next, first, other or final ("next one") is kept, as on main (RD-120); narrowing the count rule would leak more ("the last four" → `1111` would read "four" as a digit and break the card's window). One residual (R2-1): when a phone was said earlier in the call, main sometimes masks such a split by chance, because a window from inside the phone that mixes the phone and the card's first half passes Luhn; RD-2 keeps those, in at most 88 of 20,000 random split cards (0.44%, re-check 2; a few are false hits). The same splits with other phones main masks in 0 of 460. Closing them needs main's any-offset starts inside phones, which would raise phone + ZIP loss from 30.2% to 49%. Row RD-104 | – |
| FL-175 | Rule B's two costs. (a) A phone said right before a card is masked when a card-shaped window starts at its first digit or after its lead (D-118): 13.8% of random phone-then-card inputs, in one text or the next turn. With the finding-3 phone rule, a phone said in digit words after a card is lost in 1.0% to 1.1% through B6's chance window (RD-126 to RD-128, checker). (b) D-133: a Luhn window across two adjacent complete phones is masked, and both phones go (6 wins; Luhn only, with no brand-shape exception, D-119, D-122). Cost: a number is lost in 86.6% of 555 phone pairs and 83.8% of random NANP pairs, whether joined by a comma, by "or" or across two turns (seed 11, N 4,000); main today loses 98.5% / 97.9%. In the note and on every surface shown with it, G3 keeps the confirmed call-back number (caller ID hidden 86.6%, call-back 0.0%), and with an unconfirmed number keeps the caller ID (unconfirmed number hidden 86.6%, caller ID 0.0%). D-133 was ruled on about 85% of such notes hiding the call-back number. The cost is lower than ruled, with the same invariant-6 standard as G1 (re-check 2). Every such note carries the safety line. Rows RD-04, 05, 27, 28, 28r, 49, 51, 52, 59, N23 | – |
| FL-176 | Digits that no Luhn window holds are kept beside a mark when they come after the 19th digit in a later item ("159" → "four five"; 53 of 2,700 three-item tails kept), or after a word join ("for 1111 boxes"). No card that starts at the window holds them. Rows RD-105, RD-106 | – |
| FL-177 | Over-masking by continuation and word joins: the rest of a card's separator-run (`1111. 12 boxes` loses the 12); a later item's digits up to the 19th (`4 boxes please` reads `[M] boxes please`); and a number of 4 or more digits after a word in the same item, when a window crosses the word (`<card> for NNNN boxes` 93.7%). Numbers of fewer than 4 digits after a word are never masked (0.0%). Rows RD-12, RD-13, RD-70, RD-107 | – |
| FL-178 | The note. A caller's free-text field that completes a window with another field is hidden: `Unit NNNN` beside a number 29.3%. An extension is dropped when the number plus the extension holds a Luhn-only window: 4 digits 9.6%, 5 digits 17.4%, 6 digits 31.4%. The whole number is hidden when a card-shaped window starts at its first printed digit (D-116): 3 digits 10.8%, 4 digits 9.8%, 5 digits 10.2%, 6 digits 18.2% (416 numbers, where the leading 4 makes Visa shapes common). The lead's number is never hidden for another field's digits. Rows RD-N07 to N13, N17, N18, N24, N30 | FL-152's C-2 text; the step-down order of FL-161 |
| FL-179 | A `+` number of 13 to 15 digits said alone is masked whole when a window inside it passes Luhn (rule 5 holds only up to 12 digits; 6 wins, D-119, the reasoning of FL-172). Measured with the section 5 generator (seed 11, N 4,000; `+`, a first digit 1 to 9, then random digits): 12 digits 0.0%, 13 digits 10.0%, 14 digits 20.8%, 15 digits 29.4%, ±2.0 each. The checker estimated about 9% and about half; the 15-digit figure here follows the window starts of section 2 (inside a phone: its first digit, or any card-shaped window). The morning item "card-shaped only" would lower it. Row RD-117 | – |
| FL-183 | A second card's first key read as an answer. Under rule K, a single `1` or `2` key after a complete card is read as yes or no. When a second card starting with 1 (UATP) or 2 (2-series Mastercard) is keyed one digit per entry, its first key is read as an answer in 98.8% of cases overall (88.0% to 100.0% by cell). Measured with `ref4.mts` and a probe of the final rule K (`t17.mts`): section 5 LCG, seed 11, 2,000 cards per cell. The first card is one of six brands (Visa-16, Visa-19, MC 51 to 55, MC 2-series, Amex, UATP), keyed whole with `#` or spoken in groups of 4. The second card is UATP (first key `1`) or MC 2-series (first key `2`). Every keyed-whole cell is 100.0%. The spoken cells are 88.0% to 100.0%, the lowest after a Visa-19: there a card-shaped window ending at the key can start at a group start, so (b) fails. The checker's earlier 92% to 97% came from a variant of the rule, not rule K. The digit is never stored; it is masked once the card completes (invariant 6 holds). The cost falls on invariant 3: a read-back may be confirmed or declined by a card digit, and the card that completes later withdraws what it touches. Neighbour of FL-177. Rows RD-119, RD-121 | – |
| FL-184 | A Luhn-only (not card-shaped) number of 13 to 19 digits that starts inside a complete phone shape is kept: 13.8% of random `NXX NXX XXXX` + 10 more digits (`NXX NXX XXXX-XXXXX-XX-XX`; checker, section 5 LCG, seed 11, N 2,000). Every one is a Luhn-only number, not an issued card's shape. It is kept on purpose: windows inside a phone start only at group starts, after the lead, or when card-shaped (chk-1); any-offset starts would raise phone + ZIP loss from 30.2% to 49% (FL-174's note). The figure depends on the draw: `ref5.mts` with its own draw order gives 17.0%. Row RD-129 | – |

FL-169, FL-167 and FL-98 close when RD-2 merges. FL-159 is reworded: "a Luhn window", not "card-shaped". FL-158, FL-160, FL-161, FL-163,
FL-166 and FL-168 are unchanged.

## 6. Open questions for Bobby

Two questions remain open, and each has a default that the table follows.

Settled since revision 2:
- **Q3 of revision 1** is not Bobby's (chk-8). Free text is hidden first, then the extension, then the number (rule G). The cost is
  FL-178, and the shown text never holds a window.
- **Q2(b)** is ruled by D-133 (Bobby via the CTO): mask a Luhn window across two adjacent phones (FL-175(b)).

- **Q1. May T1 and inbound texts stay narrower than TR and G?** Narrower means also web forms and tool arguments. It would take main T1's
  reach: windows only from group starts, and words always end a run.
  - **Default: one rule set in every path.** T1 also guards finalised transcripts and the spool.
  - What the narrower reach would spare, with corrected figures:
    - glued 17-digit numbers masked 42.4% instead of 81.7%;
    - glued 14-digit numbers 19.1% instead of 27.9%;
    - glued 19-digit numbers 52.2% instead of 95.1%;
    - `unit NNNN, call me at <phone>` 0.0% instead of 28.0%;
    - two phones joined by "or": 0.0% instead of 86.6%. Joined by a comma, the figure is 86.6% either way.
  - What the narrower T1 would keep, as main T1 does today: `it's 9` plus a card glued into its first group (63.3%), and a card split by
    one word (100%).
  - TR and G must keep the full reach in either case (chk-1, chk-2).
- **Q2(a). A phone said just before a card, where a card-shaped window starts at the phone.** Rule B itself is required (rev 1, Q2).
  - **Default: mask it** (D-118, "6 wins"): 13.8% of phone-then-card inputs, rows RD-04, 05, 49, 51, 52, 59.
  - Keeping it would reopen the leaks of RD-100 and RD-101. The F-6 M6 keep pin stays dropped.

**Revisit (Bobby's morning list), not an open question.** Mask a window across two adjacent phones only when it is card-shaped.
- Cost: 40.6% of 555 pairs and 37.5% of random NANP pairs lose a number (check), instead of 86.6% / 83.8%.
- It relaxes D-119 ("Luhn alone"), and D-133 rules it out for now.
- A related choice: in the note, the saved number and the caller ID are not joined to each other, though each is still joined to the free
  text.

## 7. Frozen tests that must change

These are the tests on `lane/w1-f01c` at `b330093` (D10's and F-01c's), plus `remainder_edges` on `lane/d10-a` at `a4b1882`. The test
author changes them in a commit of their own.

- `tests/unit/card_stream/complete_phone.test.ts`
  - "%s: the window from the phone's first digit is card-shaped, so it is redacted as main redacts it", in two cases: "E.164 with a country
    code, spaced" and "… run together". `+[M]` becomes `[M]` (RD-22, RD-23).
  - "call me at %s, then %s", in the case `416 555 0108` / `4111 …`: the phone is now kept (RD-45).
  - "%s: the window from the phone's first digit is card-shaped, so both are redacted as on main", in the case "E.164, then an address":
    `+[M]` becomes `[M]`.
  - "an extension in the same sentence: the 14-digit Luhn window is redacted (D-119)": now one mark (RD-20).
  - "a card in one sentence after the phone: the 18-digit Luhn window from the phone is redacted (D-119)": the phone is now kept (RD-45).
- `tests/unit/card_stream/phone_atomic.test.ts`
  - "D-1, one text: …", in the cases "after +1" and "after 1".
  - "D-118 … one text, %s", "detectCrossTurnCard, %s" and "CardScreen, %s", each in the cases "after 1" and "after +1". The lead now goes
    (RD-33, RD-36).
- `tests/unit/card_redaction/remainder.test.ts`
  - "the CTO's example: a phone, then a card; …": the phone is now kept (RD-45).
  - "detectCrossTurnCard: the CTO's example over two turns leaves no digit of the card": `previous` is now unchanged (RD-47).
- `tests/unit/card_redaction/remainder_edges.test.ts`
  - "a phone, a card and the digits after it are one mark": the phone is now kept (RD-46).
  - "an exclamation mark is not a joiner, so the count stays": add the guard path (RD-69).
- `tests/unit/card_redaction/n1_redaction_equivalence.test.ts` and `n1_reference.ts`
  - The reference becomes RD-2's rules.
  - "directed: %s", in the case "a phone, then a card, the old window inside the phone": its `refused` count becomes "dropped by rule B"
    (RD-48).
  - "directed guard: the ruling refuses a window that starts inside a phone, so (b) is not vacuous": becomes a guard on rule B.
  - "directed: the CTO's example and a 24-digit run leave no digit beside the mark": the phone is now kept, and the 24-digit run is
    unchanged (RD-45, RD-66).
- `tests/unit/call_note/caller_digits.test.ts`
  - `HIDDEN` (RD-N19).
  - "a domestic number whose extension completes a card shows the number without the extension": now shown whole (RD-N15).
  - "seeded 555 numbers with an extension are never hidden unless the number itself may be a card": the oracle becomes RD-N18's.
  - The seven name, product and Chinese-numeral cases stay as they are, as do the R3-1 cases.
- `tests/unit/call_note/extension.test.ts`
  - "the number is shown, the extension is not" and "never agreed to: the page shows it the same way, marked": now shown whole (RD-N16).
- New REDs, no frozen test changes: the safety line (RD-N31, N32, N35, and the lines added to N17, N18, N20, N21, N23), and the one
  screening of the call page and the Who card (RD-N33, N34). `call_note_page.test.ts` "an ordinary caller ID still shows" stands: its call
  has no saved number.
- `tests/integration/http/call_note_page.test.ts` (must change): its fixture pair, saved `+14165550107` and caller ID `+14165550199`,
  joins into a Luhn window (`41655501074165550199`, checked on `ref3.mts`).
  - "what was confirmed on the call is said so": the safety line is added after the call-back line, and the page's "Called from" reads
    `a number not shown (it may be a card number)` (RD-N23(a), N33).
  - "S-8: a proposal never agreed to stays on the page, marked not confirmed": `Number given 416 555 0107 (not confirmed).` becomes
    `A number was given and is not shown (it may be a card number).`, and the safety line is added (RD-N23(b)). The S-8 rule itself
    stands.
  - Or the test author picks a caller ID whose pair holds no window, keeping these tests on their own subject. Either way, RD-N23's two
    forms get their own REDs. The frozen tests that
  check hidden numbers (`extension.test.ts` `HIDDEN`, `call_note_page.test.ts` "a caller ID that may be a card …") use `toContain`, so the
  added line does not break them. `whole_text.test.ts` "two numbers that make a card together are not both shown on the page" stands:
  G3 now hides the caller ID first.
- Re-run, and change only if they break:
  - `tests/unit/card_stream/card_chance_rate.test.ts` (it bounds card naming, which RD-2 leaves as it is);
  - `tests/integration/follow_ups/inbound_card_screen.test.ts`;
  - `tests/integration/http/text_card_screen.test.ts`;
  - `tests/unit/receptionist/card_short_answers.test.ts` and `number_not_kept.test.ts`, with m-4's GIVEN cases added.
- These stand as they are:
  - in `complete_phone.test.ts`: the keyed halves, the spoken halves, the `416 555 0106` / `4242` case, and "a whole card said after the
    phone";
  - every R-7 pin in `trail_edges.test.ts`;
  - the 22- and 24-digit pins in `remainder.test.ts`;
  - in `remainder_edges.test.ts`: "speech digits after that keypad …" and "three turns …";
  - `whole_text.test.ts`, `details.test.ts`, `joined_digits.test.ts`, `cut_recheck.test.ts`, and all nine tests of `call_note_edge.test.ts`.
