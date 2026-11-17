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
