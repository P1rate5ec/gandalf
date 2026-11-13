# K1 plan review, round 3 (confirmation)

- Date: 2026-11-13
- Reviewer: independent, read-only plan reviewer (wrote none of the plans or code)
- Inputs:
  - `docs/superpowers/plans/2026-11-13-k1-w1-uncontested-fixes.md` (revised again)
  - `docs/superpowers/plans/2026-11-13-k1-w2-protocol.md` (revision 3)
  - `docs/superpowers/plans/2026-11-13-k1-kernel-index.md`
  - the code under `src/`, read-only
- Scope: the status of the round-2 ids, and the mechanisms added in this revision. Matters settled in rounds 1 and 2 are not reopened.

## (a) Status of round-2 findings

### Wave 1

| Id | Status | Evidence |
|---|---|---|
| R2-W1-A1 | FIXED | Task 2 (lines 344-369). The "open work is kept" test expects `{contacts_with_open_work: 1, not_terminal: 3, kept_contact: 7}`. That matches the precedence of `kept_contact` and the counting of call numbers. |
| R2-W1-A2 | FIXED | The CLI regex is now `/would remove 0 contacts and up to 0 call numbers, 1 leads/`. |
| R2-W1-C1 | FIXED | Task 6 (lines 1015-1199). `FIXED_BY_GRANTS = ["create_on_public"]` is left out of the "before" check and included in the full "after" check. A failure at either stage rolls back (`GrantOutcome.stage`). A pgtest covers each stage. |
| R2-W1-C2 | FIXED | A recent call counts as activity by `contact_id`, or by `from_e164 = phone_e164` under any ownership. The erase scope is unchanged (`retention.ts:58-70`). |
| R2-W1-C3 | FIXED | "A contact's rows" now uses `deleteContactData`'s attribution (`retention.ts:113-197`). The new test "open work linked only by call" was added. |
| R2-W1-C4 | FIXED | `member_of_privileged` covers roles with rolsuper or rolcreaterole, plus `pg_execute_server_program`, `pg_write_server_files` and `pg_read_server_files`. A test was added. |

### Wave 2

| Id | Status | Evidence |
|---|---|---|
| R2-W2-A1 | FIXED | Task 4 (lines 501-505) stores the unwrapped content. The test at lines 614-619 checks the stored row against `speak`. Today's code stores the wrapped text (`common.ts:62-68`), so this change is needed and is now pinned. |
| R2-W2-A2 | FIXED | Task 9 (lines 1279-1301): `emitPrompt` emits one sentence at a time and sets `promptFor` after the last one. History gets one entry for a `code` prompt and none for a `tool` prompt. Tests compare the joined tail. |
| R2-W2-B1 | FIXED | Task 13 (lines 1778-1806): `settleUnfinishedAction` runs on every close path. Restart with details pending is tested (lines 1880-1886). One residue: see R3-W2-C1. |
| R2-W2-B2 | FIXED | Task 12 has the K-05 test (lines 1715-1721) and the scenario row (line 1735). The reinterpretation line is in task 14, step 5 (lines 1961-1966). |
| R2-W2-C1 | FIXED | All three parts are in: the bound by `noteNeverHeard` (lines 1811-1826), with `transport_never_reports` checking it (`llm_calls: 5` re-derived); the transport contract and embedded report (lines 1158-1176); hearing judged on content (lines 1306-1314). The embedded-report mechanism adds a dead end: see R3-W2-C2. |
| R2-W2-C2 | FIXED | `refreshExpiry` runs on every code prompt and is guarded on `proposed` and unexpired. `noteLapsed` adds the lapse event and clears the wait (lines 1547-1558). Tests are at lines 1620-1632. |
| R2-W2-C3 | FIXED | Details from a declined row, or a row superseded by the caller, are never stored. They get a separate review task (lines 1791-1797). The idempotency residue is R3-W2-C1. |
| R2-W2-C4 | FIXED | `action_not_completed` is used for any result that is not ok (lines 1439-1444, 1454). Test at line 1492. |
| R2-W2-C5 | FIXED | A trailing "?" counts as hedged (line 982). Test at line 1033. |
| R2-W2-C6 | FIXED | `nothing_saved` is added when an action is pending but not awaited, or when the reply is a plain agreement (lines 1577-1580). |
| R2-W2-C7 | FIXED | The keep-step prompts require normal mode (lines 1559-1560). Test at line 1607. |
| R2-W2-C8 | FIXED | `digits.replace(/#+$/, "")` (lines 1690-1692). Test at line 1714. |
| R2-W2-C9 | FIXED | The raw argument and the spoken form are both guarded. All-letter domain labels that contain a listed substring are spelled (lines 506-513, 589-599, 636). The local part is already spelled (`email.ts:54-77`). No existing fixture or test email is affected (checked by grep). |
| R2-W2-C10 | FIXED | A second block puts the field into "left for the team", and a review task is raised that holds no caller text (lines 518-527, 600-613). |
| R2-W2-C11 | FIXED | `NUMBER_WORDS` (line 977) is matched on `normalizeReply`'s words, so a leading filler "oh" is removed first. The test "Oh, yes, that's fine" gives false, and that is consistent. |
| R2-W2-C12 | FIXED | Withdrawal applies only to marks made by that turn on rows still `proposed` (lines 1317-1322). Tests at lines 1352-1357. `noteReadBackSpoken` already returns `string[]` today (`pending_actions.ts:69-112`). |
| R2-W2-D1 | FIXED | 21 new TypeScript test files: 2+1+1+5+3+2+2+2+1+2, which checks out. 16 new scenarios, giving 65. `email.test.ts` is listed as touched. |
| R2-W2-E1 | FIXED | The judge counts in `core.modelCalls`. At the cap it is not called and returns `cap_reached`, which goes to the keypad (lines 1420-1424). Tests are at lines 1493, 1609-1614 and 1722-1728. The T-10 note is at lines 1967-1969. |
| R2-W2-E2 | FIXED | The index comment on `awaitingReplyFor` (index lines 104-109) now says the wait is set only on a reported, content-covering hearing and is cleared at the start of every turn. |

## Core property: the liveness fixes did not weaken it

The property: nothing commits unless the caller's agreement was established for a read-back whose content they heard. It still holds after revision 3.

A voice or keypad commit still needs all four of these:
1. `turn.awaitingAtStart` names the action. It is set only by an accepted report for the prompt turn with `covered >= content_end`, so the whole content was played. A cut in the wrapper alone still counts.
2. `latestHeard` returns that action. This needs `readBackSpokenAt` set, the row `proposed`, and the row unexpired.
3. `canConfirm`: a later caller sequence. An embedded report is applied before the new caller turn is stored (test at lines 1219-1222), so the order holds.
4. An agreed reply (plain, or judged and not hedged), or keypad 1.

Each added mechanism only removes, delays or refuses. None of them creates hearing or agreement:
- `noteLapsed` and `noteNeverHeard` only close actions.
- Withdrawal only clears marks.
- `refreshExpiry` touches only `proposed`, unexpired rows. The wait still lasts exactly one turn.
- `cap_reached` maps to `failed`, which goes to the keypad.
- The embedded report uses the `/spoken` rules unchanged.
- The spelled email form is built by the same formatter as the stored content, so `readBackWasSpoken` stays consistent.

`noteNeverHeard` cannot close an action that is awaited. The count goes up only when the last code prompt was not heard, and a heard prompt resets it.

## (b) New must-fix findings

### Wave 1

None found. I checked these:
- the open-call-number rule against the skip counts and the A/B/C/D test;
- `applyRuntimeGrants`: the before set minus `FIXED_BY_GRANTS`, the full after check, and ROLLBACK at both stages (an owner can revoke a grant made under a superuser);
- `member_of_privileged`;
- activity under any ownership against the unchanged erase scope.

### Wave 2

- **R3-W2-C1 (low; the records disagree). Task 13, `settleUnfinishedAction` (lines 1783-1797), with `closeAction` (lines 1408-1415).**
  - **The problem:**
    - The "not rejected" branch is keyed on `superseded` with `result` null.
    - The same rule then merges `{stored_unverified: true}` into `result` (lines 1786-1787).
    - On a second settle of a row superseded by a proposal, `result` is no longer null. Such a second settle happens when `endWithoutSession` or the orphan sweep runs before `/end` or `finalize`. The row then matches neither branch.
    - An implementation that reads "superseded, result not null" as closed by the caller raises "Review caller details the caller rejected" next to "Review unconfirmed caller details" for the same details.
    - Also, nothing says what `result` `closeAction(…, "expired", "system")` writes. Line 1409 says `closed_by: "caller"`.
    - Today, `propose` writes only `status` and `resolvedAt` (`pending_actions.ts:136-145`), so `result` starts null.
  - **Smallest correction:**
    - Define "rejected" as `status === "declined" || (status === "superseded" && result?.closed_by === "caller")`. Every other unconfirmed status is the store branch.
    - Pin `closeAction` with `by: "system"` to write `{closed_by: "system", verdict: "expired"}`.
    - Add the test: "details superseded by another tool's proposal, settled twice: one unverified contact, only the unconfirmed-details task".

- **R3-W2-C2 (medium; dead end). Task 8, embedded report (lines 1166-1171), with the test at lines 1223-1227. Code: `src/http/brain/live_calls.ts` (`beginInput`; `turn` at 240-365).**
  - **The problem:**
    - A refused embedded report returns 422 or 404, and the input is not run.
    - A transport that follows the documented contract embeds the previous turn's report.
    - The input never ran, so the "previous turn" never changes. Every later input carries the same refused report and gets the same refusal.
    - The call can then never progress, and the caller hears silence until they hang up. That breaks invariant 7.
    - With a separate `/spoken`, a refused report never blocked the input. This dead end comes only from the new mechanism.
  - **Smallest correction:**
    - A refused embedded report is audited (`spoken_report_refused` `{code}`) and dropped, and the input runs as if no report had come. No wait is set, so nothing can commit, the same as for a transport that never reports.
    - Return the code in the first NDJSON line.
    - Rewrite the two tests: the input runs, with no `reply_awaited`, no `read_back_spoken` and the refusal audit present.
    - Alternative: keep the 422, but pin in the route comment that the transport must resend the same input without `spoken`. Then add a test that the resend runs.

## (c) Worth noting, not must-fix

1. **Task 8, lock order.**
   - `beginInput` holds the turn lock while it applies the report.
   - If it goes through the path that calls `CallLock.acquireReport`, which waits behind the running turn, it deadlocks.
   - Pin that it calls `CallSession.noteSpoken` directly under the held lock. A deadlock would show as a hang in the test at lines 1219-1222.
2. **Tasks 10 and 11, cap loop.**
   - At the model-call cap, every reply that is not plain gets `cap_reached`, then "Sorry, I didn't catch that." and the keypad prompt, with no model round. So the polite `limit_close` never runs.
   - A plain yes or no, or a key press, ends this. Otherwise it is bounded only by `max_turns` or the call duration.
   - Option: after one `cap_reached` keypad prompt for the action, send the next spoken reply to `modelTurn`, which closes the call.
3. **Task 11, `refreshExpiry` returns false.**
   - This happens when the action lapsed during the model round. The prompt is still emitted for an action that can no longer commit, and the next input's `noteLapsed` tells the model.
   - Safe. Option: `emitPrompt` skips the prompt when `refreshExpiry` returns false.
4. **Tasks 11 and 13, no time bound.** With `refreshExpiry`, the TTL no longer bounds a pending action whose prompts are heard. A caller who keeps changing the subject hears the read-back after every answer until `max_turns`. Safe, and it follows the design.
5. **Task 13, settling during the call.**
   - `noteNeverHeard` stores unverified details and raises the task at once.
   - A later confirmed proposal of the same tool in the same call does not withdraw either of them, unlike at call end, where "a later confirmed action means no task".
   - The review or follow-up task then stays open next to a confirmed record. This is for human review only.
6. **Tasks 11 and 13, a lapsed action in an orphaned call.**
   - `noteLapsed` does not settle the action, and `closeOrphanedActions` selects only calls that have a `proposed` action.
   - So an action that lapsed during a call, followed by a restart without `/end`, is never settled: no unverified details and no task.
   - `/end` and `endWithoutSession` handle it, because steps 2 and 3 cover any status.
   - Rare: it needs 180 s with no prompt. Option: `noteLapsed` calls `settleUnfinishedAction`, as `noteNeverHeard` does.
7. **Task order.** `noteLapsed` (task 11) sets `expired` "by system", but `closeAction` is widened to `expired` and `system` only in task 13. Task 11 needs its own guarded update, or the widening moved earlier.
8. **Task 9, hearing judged on content.**
   - A barge-in after the content ended counts as heard. Because of voice-detection latency, the caller may have started speaking during the last words, although the audio did play in full.
   - The property holds as worded. Worth measuring in wave 5.
9. **Task 9, withdrawal from an earlier turn.**
   - A shorter report for an earlier turn, sent against the contract, can withdraw that turn's mark after a later prompt was heard.
   - `latestHeard` then returns nothing, the reply goes to the model, and the next repetition marks the action again. Liveness only.
10. **Task 4, mixed blocks.**
    - When one field is blocked for the second time and another for the first, "the rest is proposed as usual" is right only if "as usual" runs the guard again, giving `needs_correction` for the new field.
    - The guard always runs, so no blocked fragment can be spoken. Pin the result shape.
11. **Wave 1 retention side effects.** A stated number shared by several callers keeps a contact active. A call's number is kept for as long as its lead stays open. The second is accepted under invariant 7.

## (d) Verdicts

- **Wave 1: READY.**
- **Wave 2: READY AFTER FIXES.** Fix R3-W2-C1 and R3-W2-C2.
