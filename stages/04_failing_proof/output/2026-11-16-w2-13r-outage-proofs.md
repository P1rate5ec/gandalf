# Failing proofs: the outage path and the overwritten callback task (task 13c rebuilt, with F1)

Date: 2026-11-16. Author: the test author of lane D (opus), filed by the coordinator. Frozen at
commit `f60202d` on the local branch `rebuild/callpath`. Rulings pinned: D-024, and finding F1.
The files carry the prefix `w2_13r_` so they cannot collide by name with the absent `w2_13c_*`
files of the other computer (D-053).

## What was added

53 tests: 52 on the embedded database, one on real PostgreSQL. 38 fail at `f60202d`, each for the
reason its name gives; 15 pass and are labelled regression pins. Nothing under `src/`, `scripts/`
or `config/` was changed and no existing test was edited.

| File | IDs |
|---|---|
| `tests/integration/services/w2_13r_replay_transcript.test.ts` | OP-1 (1a to 1e), OP-11 (11a, 11b pin, 11c) |
| `tests/integration/services/w2_13r_replay_crash.test.ts` | OP-2 (2a twice pin, 2b pin, 2c twice, 2d) |
| `tests/integration/services/w2_13r_old_format.test.ts` | OP-6 (6c, 6d, 6e pin) |
| `tests/integration/services/w2_13r_card_split.test.ts` | OP-4 (4a, 4b in spool mode, 4b with the database up, 4c the known limit O-1 as a pin) |
| `tests/integration/services/w2_13r_simulated_real.test.ts` | OP-5 (3) |
| `tests/integration/services/w2_13r_replay_concurrent.test.ts` | OP-7 (7a, 7b) |
| `tests/integration/services/w2_13r_callback_task_orders.test.ts` | OP-10 (10a four, 10b four pins, 10c four pins, 10d) |
| `tests/unit/adapters/spool/w2_13r_rewrite_lock.test.ts` | OP-3 (3a compact, 3a purge, 3b, 3c liveness pin) |
| `tests/unit/adapters/spool/w2_13r_spool_lines.test.ts` | OP-6 (6a twice, 6b) |
| `tests/unit/receptionist/w2_13r_after_end.test.ts` | OP-8 (3), OP-9 (3) |
| `tests/postgres/w2_13r_replay_concurrent.pgtest.ts` | OP-7 (7c) |
| `tests/integration/services/w2_13r_support.ts` | shared helpers |
| `tests/unit/adapters/spool/w2_13r_stalled_rewriter.ts` | a child process: a second rewriter stalled at its rename |

## Evidence at the frozen commit (the author's runs)

- `pnpm exec vitest run tests/integration/services/w2_13r_ tests/unit/adapters/spool/w2_13r_ tests/unit/receptionist/w2_13r_`: exit 1; 52 tests, 37 fail, 15 pass.
- `pnpm test:pg` with the local cluster: exit 1; 47 tests, OP-7c fails (two import audit rows for one record), the 46 existing proofs pass.
- 48 existing test files of the targeted modules: exit 0, 290 passed. `pnpm lint`, `pnpm typecheck`, `pnpm boundaries`: exit 0.

Why each group fails today:

- OP-1a, 1b, OP-11a: a call row with turns gets no spooled turns (R13B-3).
- OP-1c, 1d, 1e, OP-11c: a later attempt for a call already imported is skipped or hidden by its id, so its new turns are lost (R13B-1).
- OP-2c, 2d: the later line is removed although its words were never stored.
- OP-3a: the rewrite's rename discards an append that had already resolved (R13B-2).
- OP-3b: nothing locks, so a second rewriter replaces the file while the first is mid-rewrite.
- OP-4a: the half stored before the outage is never rewritten (R13B-4).
- OP-4b: twelve card digits are kept as the callback phone and the read-back keeps them (R13B-5).
- OP-5a to 5c: a simulated record, start and session all land on a real row (R13B-6).
- OP-6a: a new record is glued onto a torn line (R13B-7). OP-6b: the visible part of a line is written back as its own line and the rest is lost. OP-6c, 6d: an old-format record adds nothing to a call row that has turns.
- OP-7a, 7c: both concurrent runs import the same record (R13B-8). OP-7b: two adapters in one process share one temporary file name, so one run fails with ENOENT.
- OP-8a to 8c: `call_session.ts` drops input once `end()` has been called (R13B-9).
- OP-9a to 9c: `end()` rejects, nothing is retried or logged, and a late emergency is dropped.
- OP-10a, 10d: the follow-up task written first is overwritten by the next default-match callback write (F1).

Can the tests tell right from wrong? The author sketched fixes in a real copy outside the
repository: a sketch fix of the file adapter passed all 24 spool adapter tests; a sketch fix of
replay passed the OP-1, OP-2, OP-6c to 6e and OP-7 proofs. Wrong variants, each caught: break a
lock older than ten minutes; never break a lock; no tail copy; no newline guard; append every
turn; positional matching. Not sketched: OP-4, OP-5, OP-8, OP-9, OP-10.

## Ambiguities and how the author resolved them (accepted by the coordinator; FOR BOBBY TO CHECK)

1. "Exactly once": each (role, text) of any record is stored exactly once and the stored
   transcript equals the union of the records' turns. Order is pinned only where a call was
   driven through a real session (OP-1a) and in OP-6d.
2. Older format: today's record shape and the shape before task 13b (no `urgent`, no
   `simulated`). A caller turn that differs from the stored turn at the same position is stored,
   not refused as "unaligned": a refused record waits in the spool for good.
3. Appends never wait on a rewriter (a live call must not hang behind a stalled command). A
   rewriter that meets a live holder's lock skips (removes nothing); a bounded wait that then
   skips also passes.
4. "Holder alive" means a real second process on this host. A provably dead holder may be broken.
5. "Old" is simulated two ways: the process's date moved two days ahead, and every file in the
   spool directory given a modification time two days back.
6. OP-9 visibility: a logged event, not an owner task, because the database is down when the
   spool is written. Shape: `event: "spool_write_failed"`, `call_id`, `error_class`, no caller
   data and no error message. `end()` must resolve, retry at least once first, and keep the
   capture so a late input writes everything.
7. OP-8 "after the transport ended": after `end()` was called, both while it runs and after it
   resolves. With the database up the words are stored and the urgent task and flag are raised;
   in spool mode the record is written again. No spoken line is pinned.
8. OP-5: the reverse direction is refused the same way as the existing one (a failed entry with a
   string code and the call id, the row untouched, the record kept). A simulated start rejects. A
   simulated session on a real row's key still captures the caller, never on the real row.
9. OP-7: neither run may report the record as failed (a lock that waits, not "try later"), and
   exactly one run counts it imported.
10. OP-10: tasks are found by title, not kind, so the fix may give the follow-up a kind of its
    own. Each writer's own task must also exist. "Every order" means each writer before and after
    the follow-up, a writer repeated after it, and all five writes in one call.
11. OP-11: what the emergency path raises for the owner today is the high-priority "Urgent
    situation reported" task and `calls.urgent`. Replay writes no `emergency_triggered` audit
    today and none is required.
12. OP-4 "every store": every string value in every row of every table, reduced to digits, holds
    no 8-digit run of the card; the spool record and the spool file after replay are checked too.
13. Seams the implementation must keep (otherwise the "the path ran" checks fail): the rewrite's
    rename goes through `node:fs/promises` and the file is still `leads.jsonl`; replay still calls
    `markReplayed` and `compact` after applying; `SessionCore`, `callbackIfCaptured` and
    `saveFallbackCapture` keep their current exports; `coreOf` still reads the session's private
    `core`.

## Existing assertions that constrain the fix (untouched)

- `tests/integration/services/w2_13b_fullest_record_file.test.ts` ("imported 1, already_imported
  1", "again.already_imported 2") and `tests/integration/services/w2_13b_replay_during_run.test.ts`
  P4 ("run2.imported 0, already_imported 1"): merging a later attempt's new turns must be counted
  as `already_imported`.
- `tests/unit/adapters/spool/file_spool.test.ts`, "markReplayed hides records": `readPending`
  must still hide an applied record, so it should hide by content, not simply stop hiding marked
  ids.
- `docs/runbooks/operations.md` section 7 item 6 ("end() can still fail") becomes untrue under
  the OP-9 ruling (a document, to be corrected when the fix lands).

## The author's pointers for the implementer (where each fix probably belongs)

- OP-1, OP-11: `src/services/spool_replay.ts` around 219 to 232 (merge turns by content;
  optionally a new record field written in `finalize.ts` `buildSpoolRecord` says which turns were
  already stored live) and around 292 to 303 (the already-imported path must merge turns, not
  only apply the urgent step); `src/adapters/spool/file_spool.ts` around 118 to 120 and 174 to
  175 (hide and remove by content, not by id).
- OP-2: `file_spool.ts` `markReplayed` and `compact`: a line is removable only when its own
  content was applied.
- OP-3: `file_spool.ts` `append` (around 64 to 76): re-check the inode after writing and append
  again if the file was replaced; `replaceSpool` (around 258 to 282): a lock between rewriters
  (pid and host) that skips a live holder and breaks only a dead one; keep the old file (hard
  link or open descriptor) and copy its tail after the rename. Purge uses the same path.
- OP-4: `src/receptionist/caller_input.ts` around 132 to 142: in spool mode carry the pending
  rewrite of the stored earlier turn in the record and apply it at replay. For a card split over
  two fallback answers: withdraw the fallback machine's candidate number (`fallback_mode.ts`
  needs a withdraw) and redact the previous assistant read-back in the transcript and the stored
  row.
- OP-5: `calls.ts` around 104: refuse any mismatch of `isSimulated` (unless `allow_simulated_row`
  matches). `spool_replay.ts` around 188: refuse both directions.
- OP-6: a newline guard in `append`; cut each rewrite's snapshot at its last line break and copy
  the rest after the rename; content matching for old records.
- OP-7: move `importOf` inside the import transaction with an advisory lock on the spool id (or a
  unique index on the import audit). Give each adapter instance its own temporary file names.
- OP-8: `src/receptionist/call_session.ts` around 316: screen and keep the input like
  `keepLateInput`; with the database up store it and raise the emergency even on an ended call;
  in spool mode write the record again.
- OP-9: `call_session.ts` `finish` (around 157 to 160 and 185 to 187) and `finalize.ts`
  `writeSpoolOnce` and `respoolIfWritten` (around 154 to 177): catch the failure, log
  `spool_write_failed`, retry a bounded number of times, resolve; `respoolIfWritten` must write
  when nothing was written yet.
- OP-10: either give the follow-up in `src/tools/registry.ts` (around 304 to 311) a kind of its
  own, or make the four default writers match on kind and title.

## Found outside the scope (not pinned here)

- At the HTTP layer any input after `/end` gets 404 (`liveOrNotFound`), and `finalize` deletes
  the session in `finally` even when `end()` rejects: OP-8 and OP-9 hold at the session level
  only. Carried to task 15 (the end of a call).
- In spool mode the record written when the fallback finishes lacks that turn's final assistant
  line (it is written before `persistTurn`); only a later attempt carries it.
- OP-10c passes today only because the kind-only task lookup has no `ORDER BY` and happens to
  find the writer's own row first.
- The replay command does not print why a record was refused (R13C-6).

## Round 2 (after the security review; frozen at `7c814b5` on `rebuild/callpath`)

34 more tests in eight files with the prefix `w2_13r2_` and one helper: 16 fail at the frozen
commit, 17 are labelled pins, one runs on Linux only. They pin the rulings on findings OR-1 to
OR-7 of `stages/07_review/output/2026-11-16-w2-13r-outage-review.md`, four surviving mutations,
and the lost-commit-reply case from the database lane's review.

| ID | What it pins | Fails today because |
|---|---|---|
| OP-12 | A number withdrawn because it was part of a card is in no store from any attempt (database up; spool mode with and without a name) | the withdrawal happens in memory only; the attempt written at the bounded close keeps the digits after the first replay |
| OP-13 | The model's read-back of half a split card is masked in the next request to the model, the history, the transcript, the stored rows and the spool record | `split_card_capture.ts` returns early in normal mode |
| OP-14 | A record that exists only in a held file after a crashed rewrite is imported by the next replay whatever the lock says; nothing is imported twice when the fold later runs; the output names the lock holder's host, pid and age | replay never reads a held file |
| OP-15 | A later attempt adds no words to an erased or expired call; the line is marked applied; `contact:delete` afterwards behaves correctly | only a missing row stops a merge |
| OP-16 | A rewrite lock is broken only for a provably dead holder: same host, same pid-namespace identity, process gone | a lock naming another or an unreadable namespace is broken (the field is dropped on parsing) |
| OP-17 | When the comparison budget is spent no unredacted stored row is left beside a redacted copy, and one audit row counts it | the redacted half is appended as a copy |
| OP-18 | Pins for the surviving mutations: the withdrawal keeping the phone; `covers` always true; a merge without the simulated-versus-real refusal (both directions) | (pins) |
| OP-19 | A write that committed but was reported to the call path as an outage, and was therefore also spooled, is stored once after replay: the turn, the urgent task, the callback task, the details | (pins: merge by content already gives it) |

Resolutions accepted by the coordinator (FOR BOBBY TO CHECK): the lock records `pid_namespace`
(on Linux the text of `/proc/self/ns/pid`; absent where the system has none; a lock that names
one on a system without them came from elsewhere and is never broken); the lock's age is read by
the injected clock from the lock file's modification time; "a countable event" for OP-17 is one
audit row on the call with a count and no caller text, because service code has no logger; for
the callback task "exactly once" means the committed task exists once and replay adds at most its
own recovered-from-outage task (each writer keeps its own task, as F1 ruled). Not provable on
this machine: separate pid namespaces and container host names (OP-16c runs on Linux only, so its
first run will be on hosted CI or a Linux machine).

## Rounds 3 and 4 (frozen on `rebuild/callpath`: `8fa44cd` round 3, `97e0391` round 4)

Round 3 (22 tests, OP-20 to OP-23) pinned the rulings on ER-2, ER-3 and ER-8 of the security
re-review: ordinary numbers intact when the comparison budget is spent, an erased call never
given a task, a later spool attempt superseding an earlier one only if it holds its turns, and
the withdrawal's caller-ID, confirmed and suffix guards.

Round 4 (47 tests; 35 failing at the frozen commit, 12 pins) replaces round 3's budget proofs,
because the final security check found the defect one level down (FR-1) and the coordinator ruled
that replay no longer infers from text which stored row a turn belongs to (the ruling and its
sharpening are in `stages/07_review/output/2026-11-16-w2-13r-outage-review.md`):

| ID | What it pins |
|---|---|
| OP-24 | A second session's spooled turn never rewrites, masks or withdraws anything of a row the first session stored; a turn of the second session is never dropped against a first-session row that looks like its redaction (FR-1, both reproductions, and a real two-session run) |
| OP-25 | The rule: every turn carries its id from the session into the live write and the record; at replay an id that is a row of this call is that row; an id not in the database is inserted with it; another call's id or a malformed one is not trusted; two identical turns stay two rows; a replay in the middle of a call and a commit whose reply was lost both end with the half card redacted and nothing doubled; an older-format record with no ids gets "new unless identical" |
| OP-26 | There is no budget to spend: hundreds of look-alike turns leave no half card unredacted when the session knew the row and touch no row they have no id for |
| OP-27 | A number that was ever confirmed for the contact is never withdrawn, raw and e164 (FR-3) |
| OP-28 | Pins: a card spoken in digit words across a replay; the superseding rule's exact match, role and cap; the blanked read-back check for an erased call |
| OP-29 | A caller turn holding the redaction mark is never taken as a name, in the live fallback or at replay |
| OP-17, OP-20 | Rewritten for the rule by their author (the budget cases are gone; the outcomes stay) |
| KL-1, KL-2 | Labelled known limits: a card split between two sessions of one call is not recognised (no session loads stored turns when a call resumes) |

Four existing assertions on spool record turns were updated by the test author to expect the
turn's id (`w1_finalize_failure`, two tests; `w1_greeting_failure`; `w2_13b_spool_once`). A sketch
of the ruling outside the repository passes all of them and 15 wrong implementations are caught;
one mutation (an id match ignoring the role) is equivalent, since a session never writes a turn
whose role differs from its row. No migration is expected: the application already supplies turn
ids on insert.

## Round 5, the last (frozen at `55ad0ff` on `rebuild/callpath`)

51 tests (25 failing at the frozen commit, 26 pins) for the rulings on GR-1 to GR-3 of the last
check of round 4: captured digits live only in the transcript turn and the contact's phone
fields.

| ID | What it pins |
|---|---|
| OP-30 | A confirmed phone, raw or E.164, is never overwritten by an unverified save and never withdrawn; an unverified one proven to be card digits is always withdrawn, whatever else the contact holds: through a real session with the database up, through a replay in the middle of the call, with and without a default country, and when the number was confirmed on an earlier call |
| OP-31 | No task body, title or audit payload carries captured digits; an unparseable captured phone is described, not copied; the callback task still exists |
| OP-32 | Card redaction on every captured field at import, on the first import and on a later attempt merged into the call |
| OP-33 | Pins for eleven surviving mutations of the id rule (a less redacted text never overwrites a more redacted row; repeated and upper-case ids; the retry with a fresh id; `appendTurn`'s checks; the confirmed check; an assistant turn stored again keeping its id) |
| KL-4 | Known limit: when a greeting's row write commits but its reply is lost, the assistant's later words in that turn are not in the stored transcript |

What the author established: in the shipped configuration a second, ordinary number given after
a confirmed one overwrites the confirmed raw number today (now a failing proof); a later call
reaches the same contact only through the calling line; nothing today records whether the raw
phone was confirmed. Ruled by the coordinator: an additive migration `0006` adds a nullable
`contacts.phone_raw_verified_at`; the one existing test that lists the columns an old database
lacks was updated by the test author to expect it. A sketch outside the repository passes all 51
tests and the whole suite; six wrong implementations and eleven mutations are caught.
