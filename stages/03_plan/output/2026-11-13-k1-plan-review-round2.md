# K1 plan review, round 2 (independent reviewer, 2026-11-13)

This round reviews the revised wave 1 plan and wave 2 revision 2 against four things:
- the design, including the 5.4 "Amendments of 2026-11-13";
- the revised index;
- the code at `e78e372`;
- round 1 (`2026-11-13-k1-plan-review-round1.md`).

I changed nothing in the repository except this file.

How I checked:
- Wave 1:
  - Purge cutoffs and test values by arithmetic.
  - The purge rules against `src/services/retention.ts:50-175`.
  - The CLI regexes against the step 10 output formats.
  - The grant and check SQL against PostgreSQL 15 ownership rules.
- Wave 2:
  - The read-back builders: `common.ts:50-78`, `save_caller_details.ts`, `domain/contact/*.ts`.
  - The guard's term list.
  - `noteReadBackSpoken` / `readBackWasSpoken` (`pending_actions.ts:62-112`).
  - `SessionCore.emit`, `speakCode` and `persistTurn` (`session_core.ts:116-175`).
  - The keypad path (`input_handlers.ts:254-290`).
  - `live_calls.ts:240-365` and `finalize.ts:46-150`.
  - The Anthropic message mapping (consecutive user blocks merge, so a turn ending on a tool result is valid).
- Wave 2 test scaffolding:
  - Lookahead rules against all 7 test cases: all consistent.
  - Fixture arithmetic: 34 + 15 = 49, which matches `ls`; 49 + 14 = 63.

---

## 1. Round-1 findings

### Wave 1

| Id | Status | Evidence / what remains |
|---|---|---|
| W1-A1 | FIXED | Task 6 step 2 expects `23001`. |
| W1-A2 | FIXED | Task 2 uses `deleteContactData`'s attribution (`retention.ts:58-66`). The remaining stated-number case is R2-W1-C2. |
| W1-A3 | FIXED | PostgreSQL 15+ is required. The new problem codes are `create_on_public` and `owns_database_or_schema`, plus a version check. New residues: R2-W1-C1 and R2-W1-C4. |
| W1-A4 | FIXED | Task 1 step 6 carries `open`, its `afterEach` and the `describe`. |
| W1-B1 | FIXED | Task 6 step 7 records the decision. |
| W1-C1 | FIXED | Spool records that were never imported are never purged and are counted. |
| W1-C2 | FIXED | Open work and kept contacts are skipped and counted. The scope gap is R2-W1-C3. |
| W1-C3 | FIXED | No task is raised at entry; there is a test for it. |
| W1-C4 | FIXED | Listed in `database_roles.md` (accepted limits) and in T-14. |
| W1-D1 | FIXED | opus is used for all code. |
| W1-D2 | FIXED | Measured before-fix table, with a stop on any mismatch. |
| W1-D3 | FIXED | Exact values are given, but two of them are wrong: R2-W1-A1 and R2-W1-A2. |
| W1-F1 | FIXED | List limits (at most 1,600 calls per product) plus a content-keyed cache. |

### Wave 2

| Id | Status | Evidence / what remains |
|---|---|---|
| W2-A1 | FIXED | Every scenario confirms details first. `premature_success_before_tool` uses `save_caller_details`. K-05 has been redesigned (see R2-W2-B2). |
| W2-A2 | FIXED | Task 3 step 3.3 hand-edits the snapshot; step 4.2 checks that `drizzle-kit generate` finds no changes. |
| W2-A3 | FIXED | `TurnState.proposed`; `desc(id)` as the final tie-break (simulator ids are sequential). |
| W2-A4 | FIXED | `said`, `await h.ctx()`, helpers assigned to the test author, `PUBLIC_TOOL_DEFINITIONS`, no owner tools. |
| W2-B1 | PARTLY FIXED | Restart, `/end` and the idle sweep now close actions. A pending `save_caller_details` on those paths still gets no task at all: R2-W2-B1. |
| W2-B2 | FIXED | Task 8: the 422 test with the dropped sentence. |
| W2-B3 | FIXED | `reply_check_agreed_by_judge`, `reply_check_declined`, and `address_correction` for changed. |
| W2-B4 | FIXED | `ReplyJudgement.failed`; a failure goes to the keypad at once. |
| W2-B5 | FIXED | Speaks only when `!data.updated` (`create_lead.ts:75`). |
| W2-C1 | FIXED for unwanted commits | One pending action, the turn ends on the proposal, and `awaitingReplyFor` is gated. A liveness residue remains: R2-W2-C1. |
| W2-C2 | FIXED | `purpose` is not spoken. Spoken forms are guarded. The residues are R2-W2-C9 (lexical) and R2-W2-C10 (loop). |
| W2-C3 | FIXED | The "?" rule. The judged-agreed residue is R2-W2-C5. |
| W2-C4 | FIXED | Hedge rule. The number-word residue is R2-W2-C11. |
| W2-C5 | PARTLY FIXED | A declined or superseded non-details action raises a follow-up. Declined details are now stored as unverified (R2-W2-C3), and the restart path is not covered (R2-W2-B1). |
| W2-C6 | PARTLY FIXED | The `nothing_saved` event fires only for a plain "agreed" reply: R2-W2-C6. |
| W2-C7 | FIXED | `not_shorter`. The residue is R2-W2-C12. |
| W2-C8 | FIXED | `fallbackOutcome(status)`. |
| W2-C9 | FIXED | The route comment documents queueing. |
| W2-D1 | FIXED | opus is used for all code. |
| W2-D2 | FIXED | The `limits` rewrite is in task 7. |
| W2-D3 | FIXED | Scenario counts go 50, 54, 59, 61, 63. |
| W2-D4 | FIXED | Allowed-hits list in task 14 step 2. It can only be proven after implementation. |
| W2-D5 | FIXED | 15 deleted cases, with per-file counts. |
| W2-D6 | FIXED | The implementer owns `src/`, including the simulator. |
| W2-D7 | FIXED | Split into tasks 9 to 13. |
| W2-D8 | FIXED | The seven fixtures are named as at risk in task 1. |
| W2-E1 | FIXED | Wave-4 seam for masking the judge input. |
| W2-E2 | FIXED | The seeded-contact seam is removed. |
| W2-F1 | FIXED | The emitter is stated as rules; all 7 cases check out. |
| W2-F2 | FIXED | `allowPartialLast` is set exactly from `was_interrupted`. |
| W2-F3 | FIXED | Verdicts and `llm_calls` per fixture. |
| W2-F4 | FIXED | 503 `llm_not_configured`; `REPLY_JUDGE_TIMEOUT_MS`. |

---

## 2. New findings

### Wave 1

#### A. Wrong against the code

- **R2-W1-A1. Task 2, step 1, test "open work is kept and reported as skipped".**
  - The test expects `kept_contact: 6`, counted as 1 lead + 2 tasks + 1 product request + 1 message + 1 appointment.
  - Step 8's records table also blanks `calls.from_e164` by `started_at`, under the same rule (terminal; contact null or erased). The kept contact's own call qualifies: `calls.contact_id` is set by the save, it started at START, and calls have no open state. It is skipped as `kept_contact`. The orphan call is blanked.
  - Expected value: `kept_contact: 7`.
  - Fix: expect 7, or state that call numbers are not counted as skips.
- **R2-W1-A2. Task 2, step 4: a dry-run regex can never match.**
  - The test has `/would remove 0 contacts and up to 1 leads/`.
  - Step 10 fixes the line as `would remove <k> contacts and up to <n> call numbers, <l> leads, …`.
  - The seed's call is at START-40 against `record_days` 365, so the line reads `… up to 0 call numbers, 1 leads, …`.
  - Fix: `/would remove 0 contacts and up to 0 call numbers, 1 leads/`.

#### B. Wrong against the design

None found. I checked every section 6 item against its task, and Q-19 placeholders, the hand-run purge and the dry run first against the Global Constraints, Task 2 and the wave close.

#### C. Safety holes

- **R2-W1-C1 (medium). Task 6: `db:grant-runtime` can refuse forever.**
  - Step 1 runs `checkRuntimeRole` before applying anything and refuses on any problem.
  - On a database whose `public` still grants `CREATE` to `PUBLIC` (one created from a template carried over by `pg_upgrade`, or restored from an older dump), `has_schema_privilege(runtime,'public','CREATE')` is true. The pre-check therefore refuses with `create_on_public`, and the first statement, which is what revokes it, never runs.
  - Fix: leave `create_on_public` out of the pre-check, because statement 1 fixes it. Keep it in the post-apply check inside the transaction. Add a pgtest that starts with `GRANT CREATE ON SCHEMA public TO PUBLIC`.
- **R2-W1-C2 (low). Task 2: a customer who calls from their stated number is erased.**
  - The test for contact C erases a customer who calls regularly from the number they gave, because stated-number calls do not count as activity.
  - For erasure scope that is right. For activity it is the unsafe direction: counting the number only keeps data longer.
  - Fix: count calls whose `from_e164 = phone_e164` as activity for any ownership, and keep the erasure attribution unchanged. Or record this as Bobby's call.
- **R2-W1-C3 (low). Task 2: "open work … of it" needs the same scope as the erase.**
  - `deleteContactData` blanks leads, tasks and messages linked through the contact's attributed calls as well as by `contact_id` (`retention.ts:113-155`).
  - If the open-work test looks only at `contact_id`, an inactive contact's open lead that is linked only by `call_id` is erased by step 1.
  - Fix: define open work with `deleteContactData`'s scope (`contact_id`, or `call_id` in the attributed calls).
- **R2-W1-C4 (low). Task 6: `checkRuntimeRole` misses privilege gained through membership.**
  - It checks `rolsuper` and `rolcreaterole` on the runtime role itself only.
  - A runtime role that is a member of a superuser role (by `SET ROLE`), or of `pg_execute_server_program`, `pg_write_server_files` or `pg_read_server_files`, passes the check.
  - Fix: add `member_of_privileged`: `pg_has_role(runtime, r.oid, 'MEMBER')` for any `r` with `rolsuper` or `rolcreaterole`, or for those three predefined roles.

#### D. Process defects

None found beyond R2-W1-A1 and R2-W1-A2. I checked the roles, the stop-on-mismatch tables and the staging lists.

#### E. Cross-plan

See R2-W2-E1: wave 1's T-10 bound stops being true once wave 2 adds judge calls.

#### F. Proportion

None found. The cache and list limits are sized against a measured cost.

### Wave 2

#### Results of the attacks you asked for

- **(a) A commit the caller did not agree to: none found.** Several conditions must all hold:
  - `turn.awaitingAtStart`, which is set only when the prompt was the last thing emitted and the full report was uninterrupted;
  - `latestHeard` returning the same id;
  - `canConfirm`, which needs `read_back_spoken` and a later caller sequence number;
  - the guarded UPDATE under `lockCall`.

  These sequences fail closed:
  - a late, early, shortened or missing `/spoken`;
  - "yes" then a key;
  - the model proposing again, or speaking after the read-back;
  - the read-back expiring;
  - a restart.

  Residues next to this: R2-W2-C5 and R2-W2-C11.
- **(b) A caller who agreed can never commit:** R2-W2-C1 (transport ordering, tail barge-in, no `/spoken`), R2-W2-C2 (expiry), R2-W2-C8 (`1#`), R2-W2-C10 (blocked fragment).
- **(c) Stall or loop:** R2-W2-C1 (repetition without limit) and R2-W2-C10.
- **(d) History, storage and what was heard disagree:** R2-W2-A2, R2-W2-C4, R2-W2-C12.
- **A transport that never sends `/spoken`:** nothing can commit (`canConfirm` needs `read_back_spoken`). The call ends in a task only at hang-up or at a limit, after the read-back has been repeated every turn (R2-W2-C1).
- **Could a fragment be reformatted after the guard?** No for name, phone and address: the guard runs on the spoken forms the builder uses (`read_back.ts:21-42`), phones are spoken as digits only (`phone.ts:65-67`), and `titleCase` creates no words. The email domain case is lexical, not a reformat: R2-W2-C9.

#### A. Wrong against the code

- **R2-W2-A1. Task 10: the stored `read_back` is the wrapped text.**
  - Today `proposeAction` stores the wrapped string (`common.ts:62-68`, `read_back: say`).
  - The plan builds:
    - the re-ask, repetition and keypad prompts as `wrapReadBack(row.readBack)` and `keypadPrompt(row.readBack)`;
    - `speak` as `wrapReadBack(readBack)`;

    but never says what `read_back` stores.
  - If it stays as today, the caller hears "… Is that right? Is that right?" and "… Is that right? To go ahead, press 1…".
  - Fix: pin `read_back` to the unwrapped read-back. `readBackWasSpoken` (`pending_actions.ts:62-66`) then matches the content only. Add an assertion on the stored row in `read_back_guard.test.ts`.
- **R2-W2-A2. Tasks 4, 9 and 11: `emitPrompt` is not specified.**
  - Task 4 emits tool `speak` one sentence at a time.
  - The tests in tasks 9 and 11 assert `said(events).at(-1) === wrapReadBack(readBack)` and `said … ends [..., keypadPrompt(readBack)]`. Those hold only if the whole multi-sentence prompt is a single `say` event.
  - Nothing says how the re-ask, repetition and keypad prompts enter history. `speakCode` adds an assistant entry (`session_core.ts:123-127`); a proposal's read-back enters as the tool's spoken segment.
  - `rewriteTurn` spreads the heard words over history entries. Prompt words with no entry, or with two entries, misalign what the model is shown as heard.
  - Fix:
    - `emitPrompt` emits sentence by sentence and sets `promptFor` after the last sentence;
    - tests compare `said(events).slice(-k).join(" ")`;
    - a proposal's read-back is recorded only as the tool's spoken segment;
    - re-ask, repetition and keypad prompts are recorded as one assistant entry each, exactly like `speakCode`.

#### B. Wrong against the design (including the amendments)

- **R2-W2-B1. Task 13: pending details are dropped on restart and lost-session paths.**
  - `closeUnfinishedActions` leaves `save_caller_details` out of the follow-up task.
  - `persistProposedDetails` runs only in `finalizeWithDatabase` (`finalize.ts:108-120`).
  - `endWithoutSession` (`live_calls.ts:283-317`), the `onReady` sweep and `sweepIdle` call only `closeUnfinishedActions`.
  - So a restart with details pending expires them, stores nothing and raises no task. That breaks the amendment ("closed, with the same task") and R-06 ("never lost").
  - Fix: move the unverified-details persistence and the `review_unverified` task into `closeUnfinishedActions`, so every caller gets them. Add the case to `brain_restart_pending.test.ts`.
- **R2-W2-B2 (low). Task 12: K-05's proof needs a recorded reinterpretation.**
  - K-05 ("keypad acts on the read-back the caller most recently heard, not the newest proposal") is reinterpreted by the one-pending amendment.
  - `heard_read_back_keypad` closes A by "changed" before B exists. It never shows A heard and still pending when B supersedes it.
  - Fix: add the step "A heard; unclear reply; the model proposes B; B not heard; keypad 1 → nothing commits", and record the reinterpretation in the supersession block.

#### C. Safety holes

- **R2-W2-C1 (medium; a caller who agreed cannot commit, and the call loops). Liveness of `awaitingReplyFor`.**
  - The wait is set only by a full, uninterrupted `/spoken` that the lock processes before the next `/input`. Three things break it:
    1. A transport that never reports.
    2. One whose report reaches the brain after the next `/input`. These are two separate HTTP requests; the lock admits `/input` first, and the late report then finds `promptTurn` overwritten.
    3. A caller who habitually says "yes" over the trailing "Is that right?". The report is interrupted even though the details were heard.
  - In each case no voice or keypad commit is ever possible, and `repeatPendingReadBack` repeats the read-back after every model-path turn without limit, until hang-up or `max_turns` 80 / 15 minutes.
  - It is safe, but the caller is stuck.
  - Fix:
    1. Limit repetition. After 2 repetitions that are not reported heard, close the action as expired (audit `read_back_never_heard`), tell the model to take a message, and raise the follow-up task (for details: unverified plus review).
    2. State the transport contract in the route comment and enforce it in the simulator: the report for a turn is sent before the next `/input`. Optionally, let `/input` carry the previous turn's report.
    3. Count the prompt as heard last when the report covers the whole read-back content, even if the trailing question or keypad instruction was cut.
  - Add a scenario where the transport never reports: no commit, and a task after N repetitions.
- **R2-W2-C2 (medium). Expiry during the call.**
  - `pending_action_ttl_seconds` defaults to 180 (`business.test.ts:54`) and runs from the proposal. Re-asks, repetitions and keypad prompts do not extend it.
  - After expiry, `latestHeard` and `pendingActionOf` return nothing. Repetition stops silently. A "yes" to the last prompt the caller heard commits nothing. The model gets `nothing_saved` only for a plain "yes", and is never told the read-back lapsed.
  - Fix: each prompt refreshes `expiresAt`, or the code proposes again with the same payload. An action that expires while the call is live adds an event to the next model request ("the read-back lapsed; nothing was saved; propose again"). Test with `advance_seconds` past the TTL between re-asks.
- **R2-W2-C3 (medium). Task 13: details the caller rejected are stored.**
  - `persistProposedDetails` now stores the latest `save_caller_details` when it is declined or superseded. Those are details the caller said were wrong, stored as an unverified contact.
  - The review task says "the call ended before the caller confirmed".
  - Today only `proposed` rows are stored (`finalize.ts:48-52`), so this is a regression.
  - Fix: store details only for proposed or expired rows. For declined or superseded rows, raise a review or follow-up task saying the caller rejected or corrected the read-back, and store no values.
- **R2-W2-C4 (low-medium). Task 10: the outcome event says "was carried out" even on failure.**
  - `EVENTS.action_outcome` says "was carried out with this result" for every commit result, including `slot_taken` and `failed`. That invites the model to say "you're booked".
  - Fix: a separate event when `status !== "ok"` ("the caller agreed, but X did not go through: …").
- **R2-W2-C5 (low).** "Yes?" is not a plain answer, but a judged "agreed" on it commits. Fix: `isHedgedAgreement` treats a trailing "?" as hedged.
- **R2-W2-C6 (low).** `nothing_saved` is added only when `classifyPlainReply` returns "agreed". "Sounds good", "ok" or "perfect" with nothing awaited gets no event. Fix: add the event whenever a pending action exists and no reply check ran this turn.
- **R2-W2-C7 (low).** Task 11's keep-step re-ask and keypad prompt lack repetition's "normal mode" condition. After a model failure inside that `modelTurn`, the code asks a question that no reply can confirm in fallback mode. Fix: add `core.mode === "normal"`.
- **R2-W2-C8 (low).** Task 12 says "digit 1/2" but does not say that a trailing `#` is stripped, as today (`input_handlers.ts:278`). With the terminator `#` on `collect_dtmf`, "1#" falls into "other digits" and loops. Fix: pin `digits.replace(/#+$/, "")`.
- **R2-W2-C9 (low).** `formatEmailForSpeech` speaks domain labels made only of letters as words (`email.ts:69-74`). "nocharge.com" and "freegift.ca" pass the word-boundary patterns (`commercial_terms.ts:38-59`) but sound like the terms. Fix: also guard the raw model argument, or spell out any label that contains a listed term as a substring.
- **R2-W2-C10 (low).** A genuine name or address containing a listed term ("Free", "Discount Drive") gets `unsafe_read_back` on every retry, so the call loops. Fix: after a second block on the same field, stop asking for it and raise a review task with the call reference.
- **R2-W2-C11 (low).** `isHedgedAgreement` looks for digits only, so "yes, apartment four" commits as agreed. Fix: add number words ("zero" to "twenty", "hundred", "thousand").
- **R2-W2-C12 (low, history and storage disagree).** A shorter later report clears the wait but cannot clear `readBackSpokenAt` or the `read_back_spoken` audit. Storage then says "heard" while the final report says it was cut. The wait still gates commits, so this is a record inconsistency only. Fix: the shorter report clears `readBackSpokenAt` when the read-back no longer lies inside the covered words, or this is documented.

#### D. Process defects

- **R2-W2-D1 (low).** Task 1 says "New test files: 17". Tasks 4 to 13 create 20: 2 + 1 + 1 + 5 + 3 + 2 + 2 + 1 + 1 + 2. Fix the count, because the test-count rule relies on this inventory.

#### E. Cross-plan and interface consistency

- **R2-W2-E1 (low-medium).** Judge requests are model requests, but nothing counts them in `core.modelCalls` / `max_model_calls_per_call`. The T-10 row from wave 1 Task 7 ("model requests bounded at 500 × 120 a day") becomes false. Fix: count judge calls in `modelCalls` (or add `limits.max_judge_calls_per_call`), and restate T-10 in wave 6.
- **R2-W2-E2 (low).** The index comment on `awaitingReplyFor` says "cleared when the model speaks", but the plan clears it at every `beginTurn`, which is stricter. Fix: align the index text.
- Checked and consistent:
  - `ReplyJudgement`, `latestHeard` (the one pending action, heard in full);
  - `COMMITTABLE_TIERS [2,3]` against the index clarification;
  - migration `0004` and the enum order (`enums.ts:65-71`, `0000_init.sql:10`);
  - wave 1's `business.test.ts` additions with wave 2 task 7 adding to them.

#### F. Proportion

None found. Task 9 is now split into tasks 9 to 13, each with its own reviewer step. The bodies are rules and test values.

---

## 3. Verdicts

- **Wave 1: READY AFTER FIXES.** Must fix: R2-W1-A1, R2-W1-A2, R2-W1-C1. Recommended: R2-W1-C2, R2-W1-C3, R2-W1-C4.
- **Wave 2: READY AFTER FIXES.** The unwanted-commit property now holds. Must fix: R2-W2-A1, R2-W2-A2, R2-W2-B1, R2-W2-C1, R2-W2-C2, R2-W2-C3, R2-W2-C4. Recommended: R2-W2-B2, R2-W2-C5 to R2-W2-C12, R2-W2-D1, R2-W2-E1, R2-W2-E2.
