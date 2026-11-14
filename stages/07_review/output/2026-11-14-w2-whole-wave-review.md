# Wave 2 (the confirmation protocol): whole-wave review

Date: 2026-11-14. Reviewer: an opus agent that reviewed none of the tasks and wrote none of the
code. Range `01060b2..df69d1f`. Probes were run in the reviewer's own clone; the full gate was
not run by the reviewer.

## Verdict: NOT READY TO CLOSE

The safety half holds: no sequence was found in which anything commits without the caller agreeing
to exactly the read-back they last heard. The liveness half does not. The worst defect sits
between task 8 (`/end` takes no lock, on purpose) and task 13 (the end-of-call settle assumes no
turn runs after it).

## Findings

### W2-1 (High): a proposal made after `/end` is left pending for good, and no owner task names it
- Where: `src/http/brain/live_calls.ts:338-358` (`end` and `finalize` take no lock; stated design
  in `app.ts:69`); `src/receptionist/call_session.ts:123-163` (`finish()` runs while the turn is
  still running); `call_session.ts:268` (the turn checks `ending` only when it starts);
  `src/services/pending_actions.ts:176` (`propose` does not check whether the call has ended);
  `src/services/action_settle.ts:279` (`closeOrphanedActions` only looks at calls with
  `ended_at IS NULL`).
- Sequence: the caller gives name and number, says goodbye and hangs up while the model is still
  thinking; the transport sends `/end`; `finish()` closes nothing (nothing is pending yet) and ends
  the call row; the model's reply then arrives in the same turn and calls `save_caller_details`;
  `propose` inserts a `proposed` action on the ended call.
- Result: no end path, start-up pass or idle sweep ever closes that action. The caller's details
  are never stored, not even unverified, and no review task is raised. With a lead already on the
  call, nothing at all points the owner to the details. `endAll` at shutdown has the same cause.
- Safety is not affected: the session is gone, so nothing can confirm that action.
- Evidence: probe `probe_w2_end_during_turn.test.ts` fails (action still `proposed`, call row has
  `ended_at`, still `proposed` after the start-up pass).
- Breaks: "nothing is left hanging", review focus 4 in spirit, invariant 7.
- Fix direction: keep `/end` lock-free but mark the session as ending at once, so the running turn
  makes no tool call and no proposal after that point (check before `registry.execute` and in
  `emitPrompt`); run the end-of-call settle again when the abandoned turn finishes; second layer:
  `propose` refuses a call whose `ended_at` is set, inside its locked transaction; let
  `closeOrphanedActions` also close `proposed` actions on ended calls.

### W2-2 (Medium): an agreed booking whose slot is lost at commit, followed by a hang-up, leaves no task naming the booking
- Where: `src/tools/registry.ts:290-300` (the follow-up task is raised only when the result speaks
  `OUTCOME.not_completed`); `src/tools/public/book_appointment.ts:85-87` (`slot_taken` speaks its
  own alternatives); `src/services/settle_details.ts:94-99` (`settleable` never settles a `failed`
  action of any tool other than `save_caller_details`); `src/services/action_settle.ts:41-56`.
- Sequence: the read-back is heard and the caller says yes; the slot was taken meanwhile, so the
  action closes `failed` and alternatives are spoken (by design, no task); the caller hangs up
  without choosing; at call end `raiseFollowUp` skips the booking because it is `failed`.
- `reschedule_appointment` has the same shape.
- Evidence: probe `probe_w2_lost_slot_hangup.test.ts` fails, printing `tasks after end []`.
- Fix direction: treat a `failed` action whose result is not `not_completed` as unfinished at call
  end unless a later action of the same tool was confirmed; pin both the hang-up and the
  alternative-taken case.

### W2-3 (Low, by reading only): a shorter embedded report that throws a non-outage error leaves the earlier wait standing
- Where: `src/receptionist/spoken_report.ts:66-84`; `src/http/brain/embedded_report.ts:31-45`.
- Sequence: a full report for turn N makes the read-back awaited; the next input "Yes." carries a
  shorter report for turn N saying the read-back was not heard to its end; that report's
  transaction throws a non-outage error and the report is dropped; the old wait stands, so the
  "Yes." commits although the transport's last word was "not heard".
- Breaks: "a yes counts only for a read-back that was the last thing the caller heard". Fail-open
  on one rare path.
- Fix direction: when a dropped report would have cleared the wait, clear it in memory anyway.

### W2-4 (Low, by reading only): owner task texts can contradict what was stored
- Where: `src/services/settle_details.ts:63-69`; `src/services/action_settle.ts:76-91`, `:222-226`.
- Case 1: details A are confirmed and stored; corrected details B are declined and the caller
  hangs up; the task says "Nothing was stored" although A is on the contact.
- Case 2: details lapse mid-call and the review task says "not stored"; the details are later
  confirmed, and that task is never updated.
- Fix direction: word the bodies about that read-back only; update the mid-call review task at end
  when the latest details action is confirmed.

## Review focus and requirements

| Item | Proving tests | Can fail? |
|---|---|---|
| RF1 judge slow, down or out of set | `reply_check.test.ts`, `confirmation_flow.test.ts`, fixture `reply_judge_down.yaml`, `anthropic_reply_judge.test.ts` | Yes: a mutation turned 7 red |
| RF2 "yes" over an interrupted read-back | fixture `yes_over_interrupted_read_back.yaml`, `one_pending_report.test.ts`, `one_pending.test.ts`, `brain_spoken.test.ts` | Yes per layer (8 red each). The fixture alone catches neither single mutation, because the other layer still blocks |
| RF3 spoken yes then keypad 1 | `keypad_flow_guards.test.ts`, fixture `voice_yes_then_keypad_one.yaml` | Session gate proven; the real-PostgreSQL race proof first ran green on 2026-11-14 |
| RF4 call end or restart with a read-back pending | fixture `hangup_with_read_back_pending.yaml`, `brain_restart_pending.test.ts`, `close_unfinished.test.ts` | Yes (5 red). W2-1 is the untested hole beside it |
| K-01 | `tests/integration/tools/registry.test.ts` | not mutated |
| K-02 | `remediation_b.test.ts`, `flow.test.ts`, `tool_speech.test.ts`, `greeting_guard.test.ts` | not mutated |
| K-03 | `lookahead*.test.ts`, `one_pending_report.test.ts`, the `confirm_action` → `unknown_tool` test | live (went red under the RF2 mutations) |
| K-04 | `tests/unit/confirmation/reply*.test.ts`, `reply_check.test.ts`, contract tests | Yes |
| K-05 | `keypad_flow*.test.ts`, fixtures `heard_read_back_keypad.yaml`, `voice_yes_then_keypad_one.yaml` | Yes, per the task 12 re-review |
| K-06 | `action_commit*.test.ts`, `keypad_flow_failed_commit.test.ts` | not mutated |
| K-07 | `brain_spoken*.test.ts`, `spoken_prefix.test.ts`, `call_lock.test.ts` | Yes |
| K-11 | `tests/unit/safety/guard*.test.ts` | guard sources unchanged in the range |

## Checked and found sound
- The model cannot commit. `confirmAndCommit` has exactly two callers, the reply flow and the
  keypad flow, both behind `awaitedAction` (a wait set at the start of the turn plus a matching
  `latestHeard`). A "yes" for A cannot commit B: a new proposal supersedes A, B is awaited only
  after its own read-back is heard, and every new turn clears the wait.
- Model text cannot shape what is confirmed: read-backs are built by code from guarded values; the
  judge sees only the stored read-back and the reply; the allow-list stops a judged "agreed" that
  carries a day, number, name or condition; a proposal ends the turn; text after a tool call is
  dropped.
- Exactly once holds for spoken yes then keypad 1, a retried `/input`, and a replayed tool-call id.
- Every read-modify-write is serialized except `/end` and `endAll` (W2-1).
- Liveness is bounded: unclear replies go to the keypad prompt, then per-call limits, then a polite
  close with a callback task; judge failure, timeout and the model-call cap all go to the keypad.
- Emergency screening runs first on every path, including the cap and limit paths.
- Outages: a failed commit rolls back; in spool mode the action stays `proposed` on an open call
  row and the sweep or the replay later closes it.
- An unconfirmed name from a caller whose number matches an existing customer did not overwrite
  that customer's name (probe passes).

## Not checked
Task 13b's spool replay internals (separate review); anything needing a real model or transport;
the caller-ID rules beyond one probe (wave 3); the guard checks on read-back fragments in depth.
