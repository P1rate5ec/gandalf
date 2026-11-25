# Security review of lane rest (N-6 to N-9, FL-84), 2026-11-25

`lane/f-rest`, `635038a..2eaa6e1`. The reviewer wrote none of it.
"Observed" = run here; "filter" = observed on `statesAmount` and the others directly; "reasoned" = read only.

## Verdict: merge with named limits

Nothing is wider than the base: of 296 quotes tried old against new, 221 acceptances became 170 and none is new
(observed). The traced inputs of N-7, N-8 and N-9 are closed. What N-7 promises in general is not reached, and FL-86
understates what passes. Name M-1 to M-5 in `limitations.md` before the merge; fix M-1, M-3, M-4 and M-5 before real
money, erasure requests or sends (each is small).

No High: the owner still approves a read-out amount, with ", tax exempt" per line
(`src/tools/owner/office_records.ts:24`).

## Medium

**M-1. A quote can still cut off what changes the amount (N-7).** Observed through `estimate_draft`, all `ok` at 500.00:
- "The deck is $2 500" quoted "500"; "It is €500" quoted "500"
- "The deck is 500 US dollars" quoted "The deck is 500" (the business is CAD)
- "The deck is five hundred thousand" quoted "The deck is five hundred"

Filter: "500%", "500 cents", "500 thousand", "minus 500", "1'500". FL-87 names only a number word cut at its front.
`amountsAt` still reads the excerpt alone. Simplest: run it on the whole message and require the same place there.

**M-2. Corrected, conditional, questioned and other-item words are accepted (N-7).** Observed through `estimate_draft`
or `price_book_set_item`:
- "The deck is 500, actually 550"; "The deck is 500. Wait, make it 550", quoted "The deck is 500" (FL-86 registers only
  a correction *two* sentences later or in another message)
- "If he pays cash, the deck is 500, otherwise 550" quoted "the deck is 500" (`if` counts in the same clause only)
- "Decking is 500. If he is a church, make it tax exempt": the item is saved exempt
- "Should I charge 500 for the deck" (no question mark, as speech arrives)
- "The deck is 5000 and the shed is tax exempt", quotes "The deck is 5000" and "tax exempt": the deck has no tax (the
  quotes need not be about one item)
- "Cancel the 500 price for decking": price saved (class registered)

Filter: "500 or 550", "Less than 500", "500 is off the table", "Do not use this price.\n500", "Wrong prices: deck 500";
payments "Pat owes 500", "Pat failed to pay 500", "Pat's cheque for 500 bounced"; markup "cancel the 20 percent".
Register classes, not verbs.

**M-3. Erasure removes another person's number (N-8; against the ruling).** Observed, PGlite and PostgreSQL 17, contact
`+14165550123`: "0052 416 555 0123", "011 52 416 555 0123", "+52 1 416 555 0123", "+52 (1) 416 555 0123" (`START` guards
"+52 416" only). Longer numbers: "416-555-0123-4567", "IBAN 12 4165 5501 23", "five four one six five five five oh one
two three". Not in FL-88.

**M-4. A plain spelling stays (N-8).** `END` has no word end. Observed: "416 555 0123 Bucks County", "416 555 0123
Cadillac job", "Ann 416 555 0123 cad drawings".

**M-5. Delivery does count the made-up consent (N-9).** Observed: contact not seeded, `control.consent(visit)`, the
reminder run, then `runPass` with follow-ups on: `sent: 1`. Path: `delivery/source_follow_up.ts` `claimFactsFor`, which
passes `d.source_id`; `consent: willing`. The log's "without a source (delivery) it is not read" holds for `people.ts`
only. It needs a delivery worker on the test drive's database, follow-ups on and the number allowed; `pnpm deliver`
loads the real business file, so a body with the fictional name should end in `changed_since_queued` (reasoned): luck,
not a guard. Present before. Simplest: delivery drops `FICTIONAL_WORDING`.

## Low

- **L-1. A bare answer can be refused for good.** "Is the deck 500 or 550?", answer "500": quote "500" is refused, since
  every place must be plain; "Yes, 500" passes (filter). Fails closed,
  but loops.
- **L-2. Plain sentences refused** (filter): "Draft it at 500 and don't send it", "Deck 500, is that OK?", "Deck 500, no
  railings, stairs 300" (300), "500 for non-slip decking". 44 of 56 passed.
- **L-3. Erase cost.** 10,000 rows of about 110 characters: 7.1 and 10.7 s on PostgreSQL 17 (loaded), 0.02 s for a plain
  literal; doubled with both phone columns (reasoned). Not catastrophic: worst 4,000 hostile characters 111 ms on
  PostgreSQL, 530 ms on PGlite. The commands have 300 s a statement.
- **L-4. Missed, not in FL-88** (observed): local "555-0123"; `*` `:` `|` `~` between; soft hyphen, U+FEFF; full-width
  digits; "416,555 0123"; seven spaces; "minus".
- **L-5. PGlite against PostgreSQL 17.** 99 texts: ICU and en_US agree with PGlite; the C locale also misses four texts
  with U+2002-200A or U+3000 spaces. No errors.
- **L-6. `supplier_words.ts`** is exposed as FL-87 says: "Acme did not say 500" quoted "say 500" is recorded, and a
  `quote` moves the request to answered (reasoned). No price of ours; settling is approved. Acceptable as named.
- **L-7. Thin tests.** Surviving mutations, both `negation_cut` and `unit/office/owner_words`: no later-sentence check,
  no earlier-clause check, no question check, `if/unless` list gone, `every` to `some` (twice), cut tax phrase allowed.
  In their own file: `NOT_AN_AMOUNT` with `NOT_A_DAY`, money sign, `END` units, declined and revoked rows,
  `source_id === undefined ||`. Killed: `DENIES_WHAT_FOLLOWS`, the "+" guard, `isAbout` (both).

## Cleared

- **FL-84**: no coverage lost: same checks, the erase's own list. 54 passed; `before = undefined` fails.
- **N-9**, rest: wrong visit, other follow-up, no visit fail closed (observed); marketing audience, owner's record with
  that wording (reasoned).
- **N-6**: read; not rerun.
- JavaScript time: at most 27 ms on 10,000 to 21,000 characters.

## Commands

| `npx vitest run --maxWorkers=2` | Exit |
|---|---|
| the three new files | 0, 60 passed |
| throwaway probes (filter, tools, erase, delivery) | 0 |
| 17 mutations; 7 survivors on the unit file | L-7 |
| `w1_purge_activity_race.test.ts`; mutated | 0; 1 |
| own PostgreSQL 17, loopback, stopped and deleted | 0 |

Not run: full suite, `pnpm test:pg`, simulations.
