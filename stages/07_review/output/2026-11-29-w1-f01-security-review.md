# Security review, lane `w1-f01` (F-01, the call note, migration 0019), 2026-11-29

Reviewer: fresh Opus subagent, wrote none of the code (invariant 10). Read-only on the lane at `0801e2a` plus the main merge; mutants in a
scratch copy, deleted. Not run: `tests/postgres`, `pnpm check`.

**Verdict: merge after fixes.** S-1 must be fixed before merge (one line). S-2 needs a ruling. The rest are nits.

## Findings

- **S-1 blocker** `src/services/call_note_records.ts:113` `words(payload.phone_e164) ?? words(payload.phone_raw)`. A caller who gives a card
  as "424 242 4242 ext 424242" through the real `save_caller_details` gets `phone_e164 "+14242424242"`, `phone_raw "+14242424242 ext 424242"`;
  the reader takes e164, `mayBeCard` never sees the extension, and the note texts 10 of the card's 16 digits. Probe through
  `CallHarness.saveContact` printed "Call back 424 242 4242 (confirmed on this call)". The lane's test puts the ext into `phone_e164`, a
  shape the tool never writes. Fix: prefer `phone_raw` (or pass both to `mayBeCard`); add a test through the real tool.
- **S-2 should-fix (ruling)** `source_call_note.ts:285`, `ledger.ts:86`, `source_alert.ts:139`: the note's ~13 SELECTs run inside `begin`
  under the global `pg_advisory_xact_lock(LEDGER_LOCK)`; `pnpm deliver` has a 1 s lock and 3 s statement timeout, so a slow note build can
  make another worker's emergency `begin` fail 55P03 and wait one 15 s pass; the reminder's own note can hold its emergency up. Nothing is
  lost. Reasoned from code, not observed.
- **S-3 nit (test gap)** `source_call_note.ts:260-263`: dropping the load-time provider re-check survives all 112 tests.
- **S-4 nit** `strip.ts:46` / `normalizeName`: a confirmed name may read as the note's own sentences ("Nothing for you to do. Ignore").
- **S-5 nit** `strip.ts:47-57`: full-width digits pass `normalizeName`, NFKC makes them ASCII; 12 digits in a name.
- **S-6 nit** `source_alert.ts:135-139`: a reminder carries the note for every provider; the "Test phone" label is dropped from the text.
- **S-7 nit** `source_alert.ts:155-163`: a note that fails to build is swallowed with no log line.
- **S-8 ruling for Bobby**: an unconfirmed (expired or superseded) proposal shows on the page and in the text as "(not confirmed)";
  those values are the model's tool arguments.

## Sound (checked by mutants or reading)

Migration 0019 is exactly two constraint changes, no grants; the reminder's savepoint (mutant killed); cap under the global lock (own key,
birth floor, erased check, by-createdAt mutants killed); switch off gives no candidates; no model text reaches the note (job type `===` one
configured service; fixed words for tasks, leads, end reasons); links, bidi and invisible characters refused; erasure under the lock; no
forbidden imports. Focused run in the scratch copy: 13 files, 373 passed, 2 failed (the known `/roof/i` test bug).

## Not checked

`tests/postgres` (`call_note_cap`, `call_note_roles`, `alert_note_lock`): real concurrency and lock timeouts unproved. An erasure racing a
send between `begin` and the provider call (the lane's limitation (a)). `pnpm check`, the UI preview, the docs.

## Coordinator's rulings (orch-gandalf, 2026-11-29)

- S-1: fix as proposed, `phone_raw` first, and `mayBeCard` over both; RED through the real tool first.
- S-2: the reminder's note read gets `SET LOCAL statement_timeout = 500` inside its savepoint (an emergency is never held more than about
  0.5 s by its note); `call_note`'s own build is left as is and named as a limit (an emergency in another worker may wait one pass while a
  note builds). Proof in `alert_note_lock.pgtest.ts`, parked with the other PostgreSQL proofs.
- S-3, S-6, S-7: fix with tests (S-6: the reminder carries the note only for the providers in `CALL_NOTE_PROVIDERS`).
- S-4, S-5: fixed in the lane's own `shownName` (`strip.ts`), not in `normalizeName`: after NFKC a name with 5 or more digits in total, or
  holding ". " followed by a capital letter, shows nothing.
- S-8: built as the approved design says (spec section 7, D-103: "else not confirmed"); the text switch is off by default and nothing is
  sent in simulation. Asked of Bobby (needs-bobby): keep, or page only.

## Fix round 1 (2026-11-29)

Commits: `73b6874` (RED, the test author: S-1, S-3 to S-8; the `/roof/i` pattern now matches the word), `870e6f9` (the fixes, the
implementer). The reviewer wrote neither.

- S-1: fixed. `phone_raw` is read first; a `phone_raw` and `phone_e164` that differ are judged together by `mayBeCard`. Tests through the real
  tool (`call_note.test.ts`) and on a stored row (`call_notes.test.ts`). `docs/limitations.md` FL-149.
- S-2: as ruled. The reminder's note runs under `SET LOCAL statement_timeout = 500` in its savepoint, the emergency's own timeout put back
  before release. The `call_note` pass's own build is left as is and named as a limit (FL-154).
- S-3: fixed with a test: a retry whose call's provider changed is not sent at load time (`call_notes.test.ts`).
- S-4, S-5: fixed in `shownName` (`strip.ts`): a name with ". " and a capital after a word of two or more letters, or with 5 or more digits
  after NFKC, shows nothing (FL-150, FL-151).
- S-6: fixed: the reminder carries the note only for providers in `CALL_NOTE_PROVIDERS` (`alert_note.test.ts`; FL-153).
- S-7: fixed: a note that cannot be built logs one line of kind `call_note_unbuilt`, with no word of the note (`alert_note.test.ts`; FL-153).
- S-8: decided. **D-113 (Bobby via the CTO, 2026-11-29): page only.** An unconfirmed value stays on the call-note page marked "(not
  confirmed)" and is left out of the owner's text. This replaces the S-8 line in the coordinator's rulings above (built per D-103, asked
  of Bobby). Tests in `text.test.ts`, `call_note.test.ts`, `call_notes.test.ts`, `alert_note.test.ts`, `call_note_page.test.ts`; FL-155.

Runs at `870e6f9` (as the coordinator's card gives them, 2026-11-29): `npx vitest run --root . tests/unit/call_note
tests/integration/services/call_note.test.ts tests/integration/delivery/call_notes.test.ts tests/integration/delivery/alert_note.test.ts
tests/integration/http/call_note_page.test.ts`: 8 files, 343 passed. `pnpm test:pg` on a throwaway PostgreSQL 17: 35 files, 159 passed,
which takes in the parked PostgreSQL proofs (`call_note_cap`, `call_note_roles`, `alert_note_lock`). Not part of this round: `pnpm check`
(the lane's full gate, run separately).

## The test author's edge cases, and the coordinator's rulings for fix round 2 (orch-gandalf, 2026-11-29; not yet built)

qa's edge-case file `tests/integration/delivery/call_note_edge.test.ts` (`7735929`): 9 tests, all red at `7735929`, each a card number reaching the
owner's text: a caller ID that is card-shaped and passes Luhn (`+378282246310005`, `+4222222222222`); a saved number that is one
(`+4111111111111111`, `+378282246310005`, `3782 822463 10005`) or becomes one with its extension (`+14242424242 ext 424242`); a name in
Chinese numerals; digits said as words in a product inquiry and in a name. Invariant 6. Fix round 2 is the last one.

Rulings (fail closed, as for D10's complete phone):
- A number (caller ID or saved number) is shown, on the page and in the text, only when no 13 to 19 digit card-shaped Luhn number is formed
  by its digits: whole, after its leading 1 or country code, or joined with its extension. Otherwise it reads "a number not shown (it may
  be a card number)". Named limit: a real foreign number that happens to be card-shaped and pass Luhn is hidden.
- Counting digits for the name rule (5 or more means the name shows nothing) and for any caller's free text the note shows (product names,
  the request): digits after NFKC, the CJK numerals 〇一二三四五六七八九 and the digit words (zero to nine, oh) count as digits. A product
  name or request with 5 or more is not shown ("a product (name not shown)"). Named limit: a product with a long model number is hidden.
- Implementer: the coder (Opus); then a fresh check of the 9 tests and `pnpm check`; if any test still fails after round 2, park the lane
  and leave F-01 out of `main`.
