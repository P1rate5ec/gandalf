# Implementation record: HR-1 lane, fix round 1 (F1 to F6, on the frozen proofs at `018a0a5`)

Date: 2026-11-17. Written by the implementer (opus), role 2 of 3. These are the implementer's
claims, not a verdict; the review is separate. Code under `src/` only; nothing under `tests/` or in
the proofs records changed (`git diff 018a0a5 -- tests` prints nothing). No migration, no schema
change, no new dependency. Nothing committed (the coordinator commits).

## Files

New:
- `src/services/spool_capture.ts` (128 lines): `redactedCapture` and `capturedDetails`, moved out of
  `spool_import.ts` (400-line rule); `NEED_SUMMARY_BOUND` (F5); `appliedAttempt` and `attemptData`
  (F2).

Edited:
- `src/services/phone_plan.ts` (200): `resolveCallContact` moved here from `contacts.ts` and given
  a `lock` flag (F1); the lock-order comment rewritten.
- `src/services/contacts.ts` (423, was 447): `writeCallerDetails` resolves the call's contact with
  `lock = true` (F1); `resolveCallContact` re-exported from `phone_plan.ts` (so `settle_details.ts`
  keeps its import); `findById` removed (folded into `resolveCallContact`).
- `src/services/settle_details.ts` (242): `storeGiven` takes the number's lock, then resolves the
  held contact under its row lock (F1, the same order as `writeCallerDetails`).
- `src/services/spool_import.ts` (354, was 390): the stale-attempt rule in `mergeIntoImported`; the
  attempt on the import's and the merge's audit rows (F2).
- `src/services/phone_withdrawal.ts` (137): `withdrawCallPhone` reads the call's contact
  `FOR UPDATE` (F1's rule applied to the same stale-read shape; flagged below).
- `src/receptionist/fallback_mode.ts` (375): `digitOfWord` (own keys only), used by `extractDigits`
  and the name cut; `readBack` refuses a candidate that is not all digits (F3);
  `hasCapturedPhone` (F4).
- `src/receptionist/split_card_capture.ts` (57): `captured_phone` on the withdrawal (F4).
- `src/receptionist/caller_input.ts` (370): `core.phoneWithdrawn` set from `captured_phone` (F4).

## How each ruling is enforced

**F1 (H1R-1).** The decision and the write now see the same row: `writeCallerDetails` reads the
call's own contact `FOR UPDATE` (`resolveCallContact(tx, call, true)`) after the call lock and the
number's advisory lock, and before any `writable` check, `keepConfirmedRaw` check or plan. In the
proof's interleaving A's own unverified save waits on A's row behind the move; when the move
commits, PostgreSQL's read-committed `FOR UPDATE` returns A's new version (raw N, confirmed), so the
unverified raw write is refused, exactly as in "the move first". The mirror read of B
(`keepConfirmedRaw` on `existing.phoneRawVerifiedAt`) is the same locked row, so it is closed too.
Rule 2 (the line's own contact) is read unlocked first and locked (re-read) only when it holds the
line as `caller_id`, so a contact that merely states the line's number is never locked by this
step. `settle_details.storeGiven` decides "drop the phone" (ruling V) on the held contact; it now
takes the number's lock and reads the held contact under its row lock in the same order, so its
decision is also made on the row it then writes through `saveUnverifiedCallerDetails`.

Lock order, in full (every path that writes a contact's phone):
1. the call row (`lockCall`, `FOR NO KEY UPDATE`);
2. the number's transaction-scoped advisory lock (`lockPhone`), only when the save carries an
   E.164 number (`writeCallerDetails`, `storeGiven`; `planPhone` takes it again, reentrant);
3. the call's own contact row, `FOR UPDATE` (rule 1: `calls.contact_id`; rule 2: the live
   `caller_id` holder of the call's line, re-read under the lock and re-checked);
4. the other holder of the saved number, `FOR UPDATE` (`planPhone`'s `findByPhone(..., true)`);
5. then plain writes: the other holder's release (already locked), the own contact's update or
   insert, the job site, the call's `contact_id`, tasks (`upsertTaskForCall` re-locks the same
   call row) and audit rows.

Before this round, steps 3 and 4 were the other way round (the own contact was locked only by its
final UPDATE).

Cycles checked (each by reading the code; only the F6 pins and the F1 proofs were run on
PostgreSQL):
- **Crossing saves (H1R-6)**: save 1 on A's call takes A then wants B; save 2 on B's call takes B
  then wants A. A cycle; it existed before this round with the opposite inner order (each held the
  other's row and wanted its own). PostgreSQL aborts one (40P01) or the lock timeout fires (55P03);
  the F6 pins hold (the aborted save rolls back whole; the registry path leaves a callback task).
  Not new.
- **Retention erase** (`retention.ts`: the contact `FOR UPDATE`, then UPDATEs of its calls) against
  a save on one of that contact's calls (the call, then the contact): a cycle, and it existed
  before (the save's final UPDATE of its own contact). The save now takes the contact earlier, but
  the pair and the order (call before contact) are unchanged. Not new. Erase of the OTHER holder
  while a move waits on it (M10 pin): no cycle; the erase never touches the mover's call (the other
  holder only states the number, so its calls are those with `contact_id` = it). The pin passes.
- **The idle sweep and the start-up pass** (`closeUnfinishedActions` -> `settleWithin` ->
  `storeUnverified` -> `storeGiven`): the call, the number, the own contact, the other holder: the
  same order as a save. No new cycle.
- **Spool import**: the spool_id advisory lock, then the call, then a save (2 to 4), then in the
  same transaction `closeUnfinishedActions` (same call, reentrant) may settle a details action with
  a second number P2: the own contact (already locked) is held while P2's advisory lock is taken.
  That "contact before number" step existed before this round (the first save's UPDATE of the own
  contact) and can deadlock against a save of P2 that wants that contact (40P01); the reviewer
  reasoned the same. Not new.
- **`settle_details`**: now locks in the save's order (above); before this round it read the held
  contact without a lock, so it adds no edge that was not already taken by the nested save.
- **Withdrawal** (`withdrawCallPhone`): the call, then the call's contact `FOR UPDATE` (new this
  round; before, an unlocked read and then the UPDATE), then its update and the task note (the same
  call, reentrant). One contact, after the call: the same pair as a save, and the same pre-existing
  cycle against an erase of that contact. No new cycle.
- **Lead status** (`lead_status.ts`): the call, then the lead row; no contact. No cycle.
- No other writer of `contacts` exists in `src/` (`grep "update(contacts)"`: `contacts.ts`,
  `phone_plan.ts`, `phone_withdrawal.ts`, `retention_erase.ts` only).

Which cycles exist after this round: crossing saves of two contacts (H1R-6), erase against a save
on the erased contact's call, and an import's second-number settle against a save of that number.
All three existed before; each ends in 40P01 or 55P03 with the aborted transaction rolled back
whole; none is created by this change.

**F2 (H1R-2).** Closed at the cause: an earlier attempt's capture is never applied after a later
attempt of the same session. A record's `attempt` (clamped to six digits) is now written on the
import's audit row (`spool_record_imported`) and on the merge's (`spool_record_merged`); the merge
row is also written when the record's attempt is higher than any applied before, even with no new
turn, so the highest applied attempt is always on record. `mergeIntoImported` reads that highest
attempt (`appliedAttempt`) and saves no captured details from a record whose attempt is lower:
port.ts's contract is that a higher attempt "holds the whole capture as it then stood and replaces
the lower ones", so whatever it no longer holds was withdrawn. The turns of the stale record are
still merged (and redacted), its urgent step still runs, and `withdrawAfterReplay` still runs on
its masked digits.

Why the other order-dependent paths cannot store digits a later attempt had withdrawn:
- `importNew` runs only for the first record of a spool_id: no attempt was applied before it, so
  no later attempt can have withdrawn anything yet. If it is an earlier attempt (the normal order),
  its phone may be saved; the later attempt then arrives as a merge whose turns carry the card's
  last group, the turn merge's cross-turn redaction masks the stored run, and `withdrawAfterReplay`
  withdraws the unverified phone made of it (the HR-4 and OR-1 proofs).
- A merge into a call that already has a contact saves no details at all (unchanged).
- A merge of the same attempt as the highest applied (a re-delivery) may save details, but that
  capture is the latest one, which is the one that already says what was withdrawn.
- The rejected alternative (withdraw, when any record says `phone_withdrawn`, an unverified phone
  made of digits the stored turns hold redacted) treats the symptom: it lets the stale write
  happen and then tries to recognise it from redacted text, which fails when the stored turns hold
  nothing that matches (the reviewer's case: the stored rows are already redacted, so the stale
  record masks nothing new).

**F3 (H1R-3).** `extractDigits` and the name cut both read digit words through one function,
`digitOfWord`, which consults own keys only (`Object.hasOwn`), so "constructor" (or `__proto__`)
reads as nothing. `readBack` refuses any candidate that is not all ASCII digits and asks the
current question again; with `extractDigits` fixed this guard is not reached by any input I know
of (DTMF is filtered to digits, speech goes through `extractDigits`).

**F4 (H1R-4).** `core.phoneWithdrawn` (the source of a spool record's `phone_withdrawn`) is now set
only when a number the fallback had taken as the phone (`data.phone_e164` or `data.phone_raw`,
e.g. by the bounded close) is withdrawn: `withdrawSplitCardCapture` compares
`hasCapturedPhone()` before and after `withdrawReadBack()`. A candidate that was only read back
still has its digits returned in `phone_digits` (so storage withdrawal is unchanged) but no longer
marks the record, so spool mode adds no sentence, matching the database-up path. HR-4's own proofs
(a number captured by the bounded close, then withdrawn) still set the flag.

**F5 (H1R-5).** One constant, `NEED_SUMMARY_BOUND = 8_192` (`spool_capture.ts`). `redactedCapture`
cuts `need_summary` to that prefix first (never ending on a lone high surrogate), runs card
redaction on what is kept, and the need line's long-number rule (`maskLongNumbers` in
`addCapturedWork`) runs on that redacted prefix. Neither rule is handed more than 8,192 characters
of the need summary on any import or merge path. Card redaction of the other captured fields is
unchanged (N1, as ruled).

**F6 (H1R-6).** Pins only; nothing changed for it. The aborted save still rolls back whole, and the
registry path still settles the failure with a callback task (the four pins pass, observed below).

**The review's surviving mutations (M10, M19, M20, M23, M24, M27, M30, M31, M34).** Nothing
changed for them; their pins pass. The name cut now goes through `digitOfWord`, which keeps M31's
behaviour (own keys).

## Decided here, covered by no test or ruling (flagged)

1. **`resolveCallContact` moved to `phone_plan.ts`** (contacts.ts must not grow) and re-exported
   from `contacts.ts`; `findById` folded into it.
2. **Rule 2 locks the line contact only when it holds the line as `caller_id`**: read unlocked
   first, then re-read `FOR UPDATE` and re-checked. A contact that merely states the line's number
   is not locked by the resolve step (it may still be locked by `planPhone` as the other holder).
3. **`settle_details.storeGiven` also locks** (the number, then the held contact), so ruling V's
   "drop the phone" is decided on the row the nested save writes. Without it, a move committed
   between its read and the save could let an unverified E.164 be stored on a contact that, in any
   sequential order, would have held a raw number (V.2). No test covers this race.
4. **F2 stores the attempt on audit rows** (`data.attempt`, a count, clamped to 999,999 so a
   hand-made spool line cannot put a long digit run in an audit payload), and **writes one extra
   merge audit row** when a higher attempt is merged with no new turn, no redaction and no urgent
   step.
5. **F2 compares clamped attempts**: an attempt above 999,999 (only a hand-made line) counts as
   999,999.
6. **F3's `readBack` guard answers with the current question** (the state's own question again)
   rather than throwing; it is unreachable today.
7. **F5 drops a trailing lone high surrogate** at the cut.
8. **`withdrawCallPhone` reads the call's contact `FOR UPDATE`.** Found while checking F1's other
   paths: it decided on an unlocked read and then wrote `phone_raw = null`. A line-owner move
   (another call; it does not hold this call's lock) that commits between the read and the UPDATE
   gives the contact a confirmed raw number (HR-1 case 4); the UPDATE, re-evaluated by id only, then
   cleared that confirmed number: the same shape as H1R-1, against D-060 ("a confirmed phone is
   never withdrawn"). Reasoned, not run; no test covers it. The lock makes the decision see the
   moved, confirmed number and keep it. The coordinator may prefer to register it instead; it is
   one statement to revert.

## Known weaknesses (for the reviewer)

1. **F2 relies on the attempt being on the audit rows.** A spool_id imported before this round has
   no `attempt` on its import row; a lower attempt merged into such a call while it still has no
   contact is applied as before (the old behaviour), until a merge of an attempt writes one. Records
   without `attempt` (older format) are never treated as stale.
2. **The withdrawal race (decision 8) is fixed without a proof.** No PostgreSQL test races
   `withdrawCallPhone` against the move.
3. **F1 adds waiting**: every save now holds its own contact's row from the resolve step to commit,
   so a held contact row (an owner session, an erase) blocks the call's saves earlier than before,
   bounded by `lock_timeout`. Retained without a retry, as ruled.
4. **The deadlock cycles listed under F1 remain** (none new). There is no retry.
5. **F3's other inherited-property lookups** (below) are unchanged.
6. **N1 (card redaction's square cost)** is unchanged outside the need line, as ruled.

## Other inherited-property lookups found (not changed; no test pins them)

- `src/domain/contact/email.ts:30,37` (`normalizeEmail`): `SPOKEN_TOKENS[token.toLowerCase()]` on a
  plain object, tokens split from caller text on whitespace. "constructor" and "__proto__" are
  inherited keys: "constructor" counts as a spoken email word (which also bypasses the "a literal
  @ with stray spaces is a typo" refusal) and is joined into the address as the function's text
  (`function Object() { [native code] }`); `__proto__` joins as `[object Object]`. The result then
  fails the email schema in every case I reasoned through (spaces, braces), so the field is
  refused, not stored; no digits. Suggest Low; the same `Object.hasOwn` fix.
- `src/domain/safety/number_words.ts:189` (`tokenize`, used by the money, percent and bare-number
  claim checks on assistant text): `WORD_TABLE[item.word]` on a plain object; "constructor" yields
  the `Object` function, a truthy entry with no `cls`/`value`, so the token is classed `undefined`
  rather than "other". Effect not traced through the spelled-number parser; reached by model text
  (assistant output), not caller text. Suggest Low; `Object.hasOwn` or `Object.create(null)`.
- `src/services/lost_slot.ts:24` (`SLOT_FIELD[row.toolName]`): keyed by a stored pending action's
  tool name, which only the registry writes from its own registered names; not reachable by caller
  or model free text. No finding.
- Checked and safe (the key can only be one of the table's own words, by the regex that produced
  it, or by a typed union): `card_redaction_of.ts:66`, `redact_card_numbers.ts:74`,
  `mask_contact_data.ts:95`, `commercial_terms.ts:137`, `finalize.ts:60` (already `Object.hasOwn`),
  `action_close.ts:48`, `lead_status.ts:71`, `tools/public/common.ts:200`,
  `tools/public/save_caller_details.ts:240`, `spend_cap_alerts.ts`.

## Files over 400 lines

`src/services/contacts.ts`: 423 (was 447; it did not grow). Every other touched file is at or
under 400: `spool_import.ts` 354, `fallback_mode.ts` 375, `caller_input.ts` 370,
`settle_details.ts` 242, `phone_plan.ts` 200, `phone_withdrawal.ts` 137, `spool_capture.ts` 128,
`split_card_capture.ts` 57.

## Commands (in the worktree, final tree)

`PG=` stands for `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres"`. Load
average during the runs: about 100 to 120 on 10 cores (other lanes).

| Command | Exit | Result |
|---|---|---|
| `git diff 018a0a5 -- tests` | 0 | prints nothing (0 bytes) |
| `pnpm lint` | 0 | 910 files, no errors |
| `pnpm typecheck` | 0 | |
| `pnpm boundaries` | 0 | ok |
| the round's 7 non-PostgreSQL proof files (the proofs record's command) | 0 | 7 files, 59 passed (was 21 failed, 38 passed) |
| `PG= pnpm exec vitest run --config vitest.pg.config.ts` the round's 3 `.pgtest.ts` files | 0 | 3 files, 10 passed (was 2 failed, 8 passed); run before decision 8, covered again by the full `test:pg` below |
| `pnpm exec vitest run tests/integration/services tests/unit/services tests/integration/cli tests/unit/adapters/spool tests/unit/receptionist tests/regression tests/security tests/e2e` | 0 | 228 files, 2,673 passed, 1 skipped |
| `pnpm sim:all` | 0 | 65 fixtures passed, 0 failed |
| `PG= pnpm test:pg` (final tree) | 0 | 24 files, 107 passed |

An earlier `PG= pnpm test:pg`, before the last two edits (the attempt clamp and decision 8), exited
1: 105 passed, 2 failed, both in spend-cap files this round does not touch:
`w2_r3b_caps_race.pgtest.ts` CAP-7 ("Test timed out in 90000ms", the hang guard) and
`w2_r3c_alert_connection.pgtest.ts` CAP-12 (b) ("the stall ran inside the alert's transaction:
expected 2 to be +0", a timing-ordered check). The two files run alone: exit 0, 14 passed. The
final-tree `test:pg` above then passed whole. I read these as load, not as this change; nothing was
weakened. The same earlier broad vitest run (228 files, 2,673 passed) also predated those two edits
and was repeated on the final tree (the row above).

Scratch databases: every run ended normally and the harness dropped its own; no run of mine was
interrupted. Logs: `scratchpad/fx-hr1/` (`vitest2.log`, `sim.log`, `pg2.log`, `pg_rerun.log`).
