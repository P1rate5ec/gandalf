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
