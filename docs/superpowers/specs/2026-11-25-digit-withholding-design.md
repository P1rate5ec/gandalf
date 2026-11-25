# D-101: digits withheld from the model (design)

2026-11-25. Design for review; nothing is built or tested. Code read on `lane/f-int2`. "Traced" = read only.

## 1. The problem and the idea

Digits reach the model and the rows first and are screened later. So up to 15 of 16 card digits are seen (L-14, CD-1),
and true phones are asked for again in 28 to 93% of some calls (CD-2 b), because code guesses from chance Luhn windows.

Both have one cause: **classification decides what leaks.** Separate the two: digits are always withheld;
classification only decides what a withheld number may be *used for*. A wrong guess costs a question, never a leak, so
the guess needs no windows.

**Found while reading (traced, not run; not in `limitations.md`):** `recordInboundMessage`
(`services/follow_ups/inbound_messages.ts`) stores every SMS and WhatsApp body raw, before the brain. A whole card stays
in `inbound_messages.body`. Register it now; lane 4 fixes it.

## 2. Approaches

| | A. Number vault | B. Hold, classify, release | C. Number mode |
|---|---|---|---|
| How | Digits become a handle at one entry; out only by typed releases | Digits go to the model once they look like a phone | When a number is asked for, code runs the turn |
| Card leak | None by construction for undisguised digits | Ten card digits that look like a phone | Any number nobody asked for |
| Re-asks | Near none: no windows | Windows remain | Low when asked |
| Cost | Largest (tools, fixtures) | Smallest | Medium; stiff |

**Recommended: A, with C's good part:** code finishes taking a phone number. No off switch: it would fail open.

## 3. The vault

### 3.1 One entry, one exit

- **In:** `takeIn(raw)` runs first in `noteCallerInput`, before history, rows, ledger, judge and logs, and returns a
  branded `SafeText`. `appendTurn` (caller), `addCaller`, keypad events, ledger, fallback and spool turns accept only
  that type: a path that skips the vault does not compile.
- **Inside:** handles only, in payloads, read-backs, tool arguments and results.
- **Out:** `core.emit` expands handles for the transport, last. History and rows keep the handle. Reports of what was
  heard are compared in memory, then stored with handles.
- `NumberVault`: private fields, no serialisation, one per call or text session, memory only.
- The same pure function serves the carrier's `keepLead`, the direct `appendTurn`s in `text_conversations.ts`,
  `inbound_messages` and website free text. Structured website phone fields stay typed; they never reach the model.
- Linear, at most 5 ms for 2,000 characters (S-2).

### 3.2 What is withheld

Digits are numerals of any script, digit words, "double", tens and hundreds, glued forms, and "oh/to/for" between
digits, in English, French, Spanish and each of `locale.languages`.

| Caller gives | Model and rows see |
|---|---|
| Bare run of 3 or more | handle |
| Bare 1 or 2 digits | the digits, **at most 4 in the whole call, never reset**; then handles |
| Key 1 or 2 answering a prompt | the decision; not counted |
| Anchored number up to 4 digits: quantity and unit, size, time, date, price, unit, year | the digits; with 3 or more significant digits, two a call, then handles |
| Short answer to "how many, how big, what time" | as anchored (code reads the question; on doubt, bare) |
| Round money ($25,000; at most 2 significant digits) | the amount |
| Canadian postcode; house number of 1 or 2 digits | visible |
| House number of 3 or more, ZIP, exact longer price, e-mail with 3 or more digits | typed handle |
| Emergency numbers in the lexicon | visible |

Bare means no anchor, whatever words, turns or channels stand between. The budget is call-wide, so "4", "two", key 4 and
"next is 2" never add up to five. While card talk is live (3.3), anchored numbers are handles too.

### 3.3 Groups and classes

Whole fragments join in order across turns and channels when only fillers or lead-ins ("the rest is") stand between;
"one moment" is set aside. A group **closes** at other content, a complete phone, `#` after a complete number, or an
answer to another question. Classes, in order:

1. **card**: card words in the clause; a bare continuation within 3 inputs of it, unless a phone was asked for and a
   whole valid one given; or a complete group of known brand, length and Luhn with no phone evidence. No tool may use
   it. Code says the payment line.
2. **visit number**: eight digits, asked for or named.
3. **phone**: the whole group valid to libphonenumber in `default_country`, or with "+". No country: 10 digits, or 11
   from 1, or "+". Extension included.
4. **reference**: after PO, order, invoice, permit or tracking; at most 12 digits.
5. **address part**; else **unknown**.

Phone evidence is a phone question just asked, or phone words in the clause. Later digits never reopen a closed phone:
this removes the false re-asks. If they make a brand-shaped whole, only R2 (section 4) is stopped; the read-back stays
open. "Paying by card, my number is 416..." is ambiguous: code asks once.

### 3.4 Model and tools

The model sees `it's {n1: phone, complete} and come Tuesday at 3`, `{n2: 6 digits so far}`, `{n3: cannot be used}`.
Caller braces are replaced first, so a handle cannot be forged. Only code speaks digits, in a read-back; a handle in
the model's speech is said as "that number".

| Detail | Tool takes |
|---|---|
| Phone | `phone: "n1"` (class phone), or `use_caller_id_as_phone` |
| Visit number | `visit_number: "n1"` |
| Address, e-mail, reference, summary, lead text | text that may hold `{n1}` |
| SKU, search | text; a handle expands for the lookup only |
| Quantity, price, date, time | as today; a money handle for exact prices |

The registry refuses any other public-tool string holding five digits that no tool issued in this call; that also stops
invented phones. If a phone completes and the model's turn does not use it, code proposes the read-back; code asks for a
missing part.

## 4. Releases: the only ways digits reach a row

One file, `services/number_release.ts`:

| | When | Where |
|---|---|---|
| R1 | Caller agrees to the read-back | contact, job site |
| R2 | Call ends without a yes: class phone, phone evidence, no card talk near, no later brand-shaped whole | contact, unverified |
| R3 | Visit lookup | nothing stored |
| R4 | End of call: references, third-party phones | task and lead text |
| R5 | Emergency: address parts up to 5 digits; a complete phone | urgent task; contact, unverified |

Anything else stays "[number, not kept]" and raises today's `number_not_kept` task (invariant 7). Two exceptions to the
leak rule: **E1**, the caller says yes to ten card digits read back as a phone (today's limit); **E2**, such digits
answer a phone question, nothing follows, and the caller hangs up.

**Read-back.** Pending actions hold handles and a template; "heard" is decided on the expanded template in memory. An
entry freezes once read out, so a commit uses only what was read (invariant 3). The judge sees the template. A
reply with a new 3-digit run is never "agreed".

**Kept how long.** Turns, invocations, actions, spool, logs: handles, as today. Vault: wiped at end of call, text
timeout or exit. Crash: an unconfirmed number is lost in the brain, but the carrier process still has the words and
files them through its own vault (R2). Chat has no second process: a task if a row survives, no number.

**Outage.** The fallback machine uses the same vault. The spool holds R1 or R2 values in `captured.phone`, handles in
turns. If `takeIn` throws, the emergency screen has already run on the raw words; the turn is "[words withheld]" and the
caller is asked again.

**Emergency.** The screen runs on raw words before the vault; the script is spoken as now. R5 writes the address in the
same turn, with no read-back or model round.

**Erasure.** Fewer places: contact, job site, visit, released text. A test ties the release columns to
`retention_coverage`. Old rows are not rewritten.

## 5. Today's screen

Keep `CardScreen` as a second net: a whole card in one input, and whole groups of brand shape; it drives the payment line
and an audit count. Remove chance windows and `burned_digits`. `guardCallerCardTexts` becomes a length gate: no caller
text or judge request holds a bare run of five. Keep `card_withdrawal.ts` for old spool records one release; it should
find nothing; then delete. D-082 is superseded; L-14, CD-1 to CD-4, CD-7, CD-9 are closed or restated once measured; CD-6
becomes a test; CD-8 stays for old records.

## 6. Threats

| Case | Answer |
|---|---|
| Fragments, mixed words, turns, keys | the 4-digit budget |
| Card dressed as prices or sizes | at most 8 digits from long numbers plus 4 bare; singles ("4 decks, 2 fences") are not bounded |
| Unlisted language | to a person, as today; words stay in the turn (open) |
| Others' numbers through handles | a handle resolves only in this call's vault; visit tries stay limited |
| "Read me the digits", injection | the model has none |
| Card handle as phone; card called "invoice" | release code checks the class; R4 waits for the end, refuses brand-shaped wholes |
| Late or overlapping input (S-6) | release re-reads the class under the call lock |

## 7. Parts and lanes

Three roles. Estimated lines, source plus tests.

| Lane | Files | Lines |
|---|---|---|
| 1 `dig-core`, pure | new `domain/numbers/`: reader, anchors, groups, classes, `SafeText`, vault | 1,700 |
| 2 `dig-session` | `caller_input`, `history`, `session_core`, `spoken_report`, `confirmation_flow`, `reply_check`, `keypad_flow`, `fallback_*`, `other_language`, `finalize`, `expect`, `prompt` | 1,900 |
| 3 `dig-tools` | registry, the tools of 3.4, `pending_actions`, `settle_details`, `number_release` | 1,500 |
| 4 `dig-edges` | `carrier/settings`, `texts`, `text_conversations`, `inbound_messages`, site, spool | 900 |
| 5 `dig-fixtures` | simulator, evals, tests | mechanical, large |

Order: 1; 2 and 3 on one contract; 4; 5 alongside; merged as one, except that the `inbound_messages` fix can go first.

**Migration.** By grep: 134 test, eval and voice-loop files name `save_caller_details`, 77 test files use keys; 71
simulator fixtures, 39 scenarios. Add `$number:1` to `fixture_model.ts` and a codemod. No tool takes digits "for tests".
`evals/card_check.ts` drops from 8 and 9 to 5; `card_digits_split_across_turns` loses its allowed note. Old assertions
change by the coordinator's ruling, never by the implementer.

## 8. Failing tests first

1. **Leak.** Published cards of every brand and length; every 2- and 3-part split, 4-4-4-4, ones, twos, 2,000 seeded
   splits; every digit form of 3.2; fillers, lead-ins, sentences, wrong keys between; each channel and mixed; normal,
   fallback, spools, hang-up after each part, overlap. Most consecutive card digits in model and judge requests
   (together), tables, spools, logs, errors: **at most 4**. E1, E2 pinned by name. Disguises: own suite, bar 12.
2. **True phone.** 42 area codes of `card_chance_rate`, with and without 1, 3,000 calls each: one sentence with address;
   address next turn; 4, 6, 8 keys; phone in parts; card talk earlier; then a visit number; then a PO. **Asked again at
   most 1% in every cell; lost 0**, except a hang-up before yes after a brand-shaped whole (reported; task raised).
   Repeating an unanswered read-back is not asking again.
3. **Conversation.** Fixtures, scenarios, 500 generated calls: a needed number hidden in at most 1%. Real model (costs
   money, needs a word): right handle in 98% of 200.
4. **Compile time.** Raw text refused by each sink; only `number_release` and `emit` import `reveal`.
5. **Handles.** Made-up, foreign, card, stale, forged: refused, no write.
6. **Emergency.** Script first; address in the task the same turn, also with a vault error; with the database down, in
   the spool.
7. **Outage.** Lead or task at every kill point, crash limits above aside.
8. **Mutations.** Each budget, class and release rule removed goes red.

## 9. What stays open

- E1, E2, disguises, unlisted languages, ASR turning digits into other words.
- **Audio:** call recordings and voicemail hold spoken digits (FL-15 names voicemail only).
- Speech vendor and carrier hear everything.
- Rows stored before this; visit numbers our code speaks are still in the model's view.
- The limits (3, 4, two numbers, 1%) are proposals until measured.

## 10. Only the owner can answer

1. Transcripts show "[phone number]", not the digits heard. Agreed?
2. Phone given, hang-up before yes: keep it unverified (recommended; E2) or only a task?
3. Which country? Without one, odd lengths need a country code.
4. Seven-digit number: ask for the area code, then a task (recommended), or keep it?
5. PO, invoice and tracking numbers: keep as heard (recommended)?
6. Disguises: accept the bound, or hide all prices and sizes too (stiffer)?
7. Keep call recording off until audio is dealt with?
