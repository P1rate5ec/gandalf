# Failing proofs: the end of a call (task 15 rebuilt)

Date: 2026-11-16. Author: a test author of lane D (opus) who wrote neither the outage-path tests
nor any code; filed by the coordinator. Frozen on the local branch `rebuild/callpath` on top of
`6f02b37` (see `git log rebuild/callpath`). Rulings pinned: D-027 (W2-1 to W2-4), D-024 for late
input, and finding OR-4 of the outage-path security review.

## What was added

47 tests in 11 files plus two helpers: 25 fail at the frozen commit for the reason each names; 22
are regression pins and self-proofs of a small checker (`tests/support/w2_15r_task_truth.ts`)
that compares an owner task's text with the stored rows.

| ID | What it pins | Fails today because |
|---|---|---|
| EC-1 | `/end` never waits behind a turn in flight | (pin; a lock in `/end` would fail by timeout) |
| EC-2 | After the end nothing is proposed, executed or emitted; a turn in flight is settled when it returns; its words are stored as a row whose kind is not speech | the in-flight turn still emits `say` and `turn_end` after the end |
| EC-3 | `propose` refuses an ended call with the code `call_ended`, at the service and the registry | it returns `needs_confirmation` |
| EC-4 | A pending action on an ended call is closed at the end, by the start-up pass and by the idle sweep, each leaving exactly one owner task naming the tool | the start-up pass leaves the action `proposed` |
| EC-5 | An agreed booking, or an agreed move (EC-5d), whose slot was lost at commit is unfinished business at call end unless a later action of the same tool was confirmed: one task naming the slot | no task names the lost slot |
| EC-6 | A "not heard" report that cannot be stored still clears the wait | "Yes." is taken as agreement after a failed report |
| EC-7 | An owner task never contradicts the stored record | the checker finds contradicting sentences |
| EC-8a to 8f | Over HTTP, late input for an ended call the brain knows is kept for a grace period; a failed `end()` does not lose the session | late input is answered 404; a retried `/end` answers 503 |
| EC-8g to 8j | A capture outlives a failed spool write at the end of the call (OR-4) | three tries, then nothing |
| EC-9 | Pins: a normal confirmed booking and a normal end leave no stray task or pending action; ending twice is harmless | (pins) |

## Existing assertions superseded (edited by the test author on the coordinator's ruling)

1. `tests/integration/http/brain_spoken_end_sweep.test.ts`, test 1: a later input after `/end` was
   a 404; it is now 202 with `{ code: "call_ended" }` and the caller's words are stored.
2. The same file, test 2: an input waiting behind a report when `/end` arrives "writes nothing"
   became "is screened and kept: never spoken, no model call, no tool".
3. `tests/integration/http/brain_calls.test.ts`: silence after `/end` was a 404; it is 202 with
   the same code, and nothing is stored (silence carries no words).
4. `tests/unit/receptionist/details_never_stored_mid_call.test.ts`: a mid-call review task that a
   later confirmation made untrue was allowed to remain; now at most one review task remains and
   none contradicts the stored record.
Not superseded: the same sweep file's assertion that no row is marked interrupted stands, which
is why EC-2 requires a kind other than speech.

## Rulings and the author's choices (FOR BOBBY TO CHECK)

- The grace period for late input: `limits.late_input_grace_ms` on the brain's limits, default
  60,000 ms, measured by the injected clock from the end, not sliding. Inside it: 202 with the
  code `call_ended`, nothing said. After it: 410 with the same code, nothing stored, one logged
  event `late_input_refused` with the call id and no caller text. An unknown call id stays 404.
- A booking slot's time may appear in an owner task (it is the business's own slot); caller names
  and purposes stay out of task bodies, as existing proofs require.
- A failed spool write at the end (OR-4): `/end` still answers 200; the brain keeps the capture
  and retries on its scheduled tick by the injected clock for at least 10 minutes and gives up
  within an hour; one error-level entry `spool_capture_unwritten` when the end's own tries fail;
  one error-level entry `spool_capture_abandoned` when it gives up or at shutdown after a last
  try; neither carries caller data. With the database down no owner task can be stored, so the
  log is the visible outcome.
- Not pinned: input that arrives while the end is still running; late input after the grace
  period while a capture is still unwritten (the rule above makes it 410).

## Pointers for the implementer

- EC-1: `/end` and `session.end()` take no call lock (`src/http/brain/live_calls.ts`).
- EC-2: `dialogue_loop.ts`, `runModelTurn` and `persistTurn` check "ended" before each model
  step, before `registry.execute` and before a prompt is emitted.
- EC-3: `propose` in `src/services/pending_actions.ts` checks the call's end under the call's
  lock.
- EC-4: `closeOrphanedActions` (`action_settle.ts`), shared by start-up and the idle sweep, also
  takes ended calls.
- EC-5: `closeUnfinishedActions`: a failed booking or move with `slot_taken` gets one task naming
  the slot unless a later action of the same tool on the call was confirmed.
- EC-6: `spoken_report.ts` and `embedded_report.ts` clear the wait before rethrowing a non-outage
  error. Constraint: `one_pending_report.test.ts:227` stands, so a retry still writes
  `reply_wait_cleared` exactly once.
- EC-7: rewrite or retitle a task that a later outcome made untrue.
- EC-8: `LiveCalls` keeps ended sessions for the grace period; `finalize` keeps the session entry
  when `end()` rejects; `finalize.ts` today sleeps with real timers (50 and 200 ms), which must
  become retries that fall due by the injected clock from the brain's tick.

## Found outside the scope

The idle sweep and the start-up pass share one function today (now pinned equal). Input during a
running end is not pinned.

## Round 2 (after the security review; frozen at `f44b924` on `rebuild/callpath`)

32 more tests in nine files with the prefix `w2_15r2_`, two of them races on real PostgreSQL: 16
fail at the frozen commit, 16 are labelled pins. They pin the rulings on ER-1 and ER-4 to ER-7 of
`stages/07_review/output/2026-11-16-w2-13r-outage-review.md`, a guard added while merging the
kernel branch, and six surviving mutations.

| ID | What it pins | Fails today because |
|---|---|---|
| EC-10 | Nothing at the end of a call waits without limit on the spool: `end()` resolves with an append that never settles; one stuck entry in the keeper of ended calls blocks no other call's retry, no late input, not the pass that closes orphaned actions, not shutdown | the append is awaited without limit (seven tests reach their 30 s guard) |
| EC-11 | The "did not run" task is raised only for skipped tools that write (tier 1, a `commit` function, or tier 4) | every skipped tool counts, `end_call` and read-only lookups included |
| EC-12 | Exactly one last try, logged at error level, before a capture is given up for capacity | none is made |
| EC-13 | A capture retry tries the database first when it is back; nothing is written twice when the spool returns | the retry goes through the spool only |
| EC-14 | Nothing commits after `session.end()` was called, by a judged reply or by the keypad; the agreed action becomes unfinished business with one task | the commit lands after the end began |
| EC-15 | A call that ends during the first model attempt gets no retry (pin for the guard added in the merge) | (pins) |
| EC-16 | Pins for surviving mutations: each "ended" check in the dialogue loop on its own; the task in spool mode; what the keeper drops first; grace clean-up; the end's second settle pass | (pins) |

The author's choices, accepted (FOR BOBBY TO CHECK): the seam for bounding spool input and output
is `io_timer: { after(ms): Promise<void> }` on the session's and the brain app's dependencies, and
every append and capture retry is bounded by at most 10,000 ms (a local append that takes longer
is a broken disk; three tries at the end stay within 30 s); "after the end began" means after
`session.end()` was called, so the check sits inside the commit under the call's lock.

Honest notes. The two PostgreSQL races (60 rounds each) pass against today's code in the
coordinator's run (`pnpm test:pg`: 14 files, 68 proofs, all passing): the timing that loses is
not hit on this machine, so they are pins, backed by the deterministic embedded proofs 14a and
14b, which fail. The author could not run them itself (it left out the admin URL). One mutation
survives by construction: removing the "ended" check after a model round is equivalent to the
check before the first tool.

An incident, reported by the author itself: to read a stuck test worker's stack it sent SIGUSR2 to
processes matching the test runner's worker name, which also hit a worker of another lane (the
database lane's PostgreSQL run; the same thing had happened to the caps lane). Both affected runs
were re-run before any result was accepted. Rule added to every brief: never stop or signal a
process by name or pattern; only child processes whose pid the agent holds.
