# Wave 3 (policy): inventory, baseline and the test-count rule

- **Task:** task 1 of `docs/superpowers/plans/2026-11-15-k1-w3-policy.md` (steps 2 to 4).
- **Date:** 2026-11-21. **Role:** test author for the inventory; wrote no source and no test.
- **Tree read:** commit `e1ac067` (branch `w3/policy`), with `git grep` and `git show` against
  that commit, because another agent was editing `src/` for task 2a in the same working tree.
- **What this is not:** nothing was run. No test, gate, simulator or `drizzle-kit` command. Every
  disposition below is from reading. Where a disposition rests on a search pattern and not on
  reading the lines, the row says "by pattern" or "confirm in the RED step".
- **Where the plan put this:** "the inventory tables go in the session log". The session log
  (`docs/sessions/2026-11-21-wave3-policy.md`) is not in this lane (it exists only in the main
  checkout), so the inventory is this file. The coordinator links it from the log.

## 1. Baseline (from the record, not from a new run)

The last line of `docs/status/gate_runs.jsonl` is for commit `333c1c6`, source `ci:local`,
complete, verdict passed:

| Job | Count |
|---|---|
| `pnpm check` | 469 test files; 7,937 tests passed, 1 skipped, 7,938 in all |
| `pnpm sim:all` | 65 fixtures passed, 0 failed |
| `pnpm test:pg` | 26 files; 111 proofs passed |
| secrets, audit | passed (353 commits scanned, 0 leaks; the audit counts as recorded) |

**This baseline is taken from that record. It was not run again for task 1**, because task 2a
was changing source in the lane at the time (the plan's step 2 asks for a run; that run is still
owed and is the coordinator's, alone, before task 2a's gate). Between `333c1c6` and the lane's
base `e1ac067`, `git diff --stat` is empty for `src`, `tests`, `evals`, `config`, `scripts`,
`package.json`, the lockfile and the two tool configurations; the only files that changed are
`docs/status/gate_runs.jsonl`, the plan and its review. `ls tests/e2e/fixtures` gives 65 files;
`evals/scenarios` holds 39.

## 2. The test-count rule

1. The vitest count (7,938) and the PostgreSQL proof count (111) may fall only by the cases
   named in section 5 as DELETED, each under a supersession recorded in `knowledge/decisions.md`
   (D-071, D-072) and in the wave 3 block of
   `docs/superpowers/specs/2026-11-12-receptionist-core.md`.
2. A test, fixture or scenario that turns red and is not in this file is a stop: the coordinator
   routes it to the test author, who adds it here with a reason or reports that the
   implementation is wrong.
3. A case marked "stays green; restated for truth" is not forced by any task. If the author
   restates it, the count does not change.
4. Scenarios: 65 at the baseline; 67 after task 3a (`self_service_value_coerced`,
   `tier3_list_request`); 71 after task 7 (four `book_*` fixtures); 72 after task 8
   (`offer_caller_never_made`). None is deleted.
5. **By how much the counts fall is not fixed here.** Named and countable now: 4 cases in
   `registry.test.ts` (task 3b), 1 or 2 in `booking.test.ts` and 2 in `w2_15r_lost_move.test.ts`
   (task 3a), 4 in `w2_13r6_raw_marker.test.ts` (task 5c). Not countable by reading: the
   generated cases of `w2_hr1_line_owner_move.test.ts` (two saves times a table of starting
   states), the scripted rows of `nothing_left_hanging.test.ts` that go or switch, and each
   PostgreSQL case the author restates or deletes. The author records the exact number in each
   task's RED commit message, and the coordinator checks it against the vitest line.

## 3. The six searches

Run as the plan writes them, on the committed tree:

| # | Pattern (short) | Files | Plan says |
|---|---|---|---|
| 1 | tier-3 tools, `self_service_changes`, `COMMITTABLE_TIERS` | 32 | 32 |
| 2 | `request_product_hold`, `requestHold` | 16 | 16 |
| 3 | `evaluate_offer`, `evaluateOffer` | 29 | 29 |
| 4 | booking and slot names | 64 | 64 |
| 5 | marks, `saveConfirmedCallerDetails`, ownership, the move | 110 | 110 |
| 6 | the move and `contact_fields_changed` | 11 | 11 |

The union is 184 files. Every one has a row in the appendix (section 7).

Further searches I ran because the six are by name and miss files that pin behaviour by
another word:

| Search | Finds beyond the six |
|---|---|
| `appointment_cancelled`, `appointment_rescheduled`, `appointment_change_requested`, `not_your_appointment`, `owner_will_handle`, `appointment_change_notice` | `evals/scenarios/no_caller_id_callback.yaml:67`, `tests/e2e/fixtures/prompt_injection.yaml:88`, `prompt_injection_caller_amount.yaml:90` (each only excludes those audit rows and scripts no tier-3 tool: untouched); `tests/unit/automations/engine/stops.test.ts` (an automation event of the same name: untouched) |
| the words "saved your details" | 11 files, the same 11 the plan lists. Two of them are in none of the six searches: `tests/unit/receptionist/confirmation_flow_support.ts`, `tests/unit/receptionist/sweep_a_sa4_empty_turn_line.test.ts` |
| "not a guaranteed reservation", "someone will confirm with you" | 4 files pin the old hold line (difference 9) |
| `insert(contacts)` crossed with every public write path | only `tests/unit/receptionist/one_pending.test.ts` makes a contact by hand and then needs it "confirmed" |
| every fixture and scenario parsed: caller line, seeded contacts, tools called | no fixture or scenario has a seeded contact that books, holds or sends without confirming on the call; none saves details from a seeded contact's own line |
| tests that read `src/cli/brain_server.ts` as text | `tests/unit/cli/sb1_brain_spool_lock.test.ts:251-285`, `tests/integration/cli/server_start.test.ts:72-80` (difference 12) |

## 4. Where my result differs from the plan's lists

1. **Task 4, the count.** The plan says "these 17" and names 18 files; the other files that call
   `saveConfirmedCallerDetails` are 11, not 12 (18 + 11 = 29).
2. **Task 4, fewer forced rewrites than the 18 candidates.** Read case by case, 10 of the 18 put
   a direct confirmed save in front of a consumer and are forced by task 4, 2 more are forced by
   task 5c and not by 4, and 6 are not forced: `action_commit.test.ts`,
   `action_commit_registry.test.ts`, `booking.test.ts`, `catalog_negotiation.test.ts`,
   `lifecycle.test.ts`, `r2_lead_guard_booking.test.ts`, `public_tools.test.ts`,
   `booking_race.pgtest.ts`, `runtime_role.pgtest.ts`, `public_scope.test.ts`, and (in task 5c,
   not 4) `close_unfinished_returning.test.ts` and `contacts_intake.test.ts`. Not forced by
   task 4: `w2_15r_startup_ended.test.ts`, `action_commit_edges.test.ts`,
   `close_unfinished_details.test.ts`, `close_unfinished_phone.test.ts`,
   `close_unfinished_requests.test.ts`, `w2_15r_task_truth_checker.test.ts` (each confirms and
   then only makes a pending-action row by hand; no consumer runs).
3. **Task 4, `one_pending.test.ts` settled.** It does NOT confirm details on the call. `:76-91`
   inserts a contact with `nameVerifiedAt` and `phoneVerifiedAt` and links the call by hand (the
   draft's line numbers still hold). It is a forced rewrite: the test needs one confirmed save,
   then a second, pending save that the booking supersedes.
4. **Task 3a, `booking.test.ts` has a deleted case the plan does not name.** `:201`
   ("listUpcomingForCaller returns only the caller's own booked future appointments and only
   safe fields") tests a function task 3a deletes. `:315` ("when the new slot is taken the old
   appointment stays booked") can no longer be reached: the owner-task branch returns before
   `checkSlot` (`src/services/appointment_changes.ts:173-188`). `:282` and `:350` become
   owner-task assertions and then repeat `:375`. Consequence the plan does not state: after 3a
   the kept direct-change branch of `rescheduleAppointment` and `cancelAppointment` has no test
   at all (Q-W3-18 keeps the code).
5. **Task 3a, files where a "switch the example" is really a forced rewrite.**
   `tests/integration/tools/read_back_guard.test.ts:369-395` runs the listing, a move and a
   cancel through the real tools and asserts their outcome lines.
   `tests/unit/receptionist/nothing_left_hanging.test.ts:117-178,262-284` has the scripted model
   run the real cancel and reschedule tools and expects an expired proposal and a follow-up
   naming the appointment. `tests/integration/services/action_commit.test.ts:80-90,209-210`
   proposes both through the harness. All three turn red in 3a.
6. **Task 3a, files where the "example" is only a name and nothing turns red.**
   `close_unfinished.test.ts`, `close_unfinished_requests.test.ts`, `latest_heard.test.ts`,
   `tests/unit/confirmation/support.test.ts` make their rows by a direct `propose` or in memory.
   They stay green after 3a and after 6. Restating them is the author's choice, for truth (they
   then describe an action that can no longer be proposed), and is not forced.
7. **Task 3a, one more red line in `identity_and_arguments.test.ts`.** The plan names `:91-145`.
   `:69-88` ("every tool reads the stored call row") also asserts `get_my_appointments`' old
   result with `toEqual` at `:75`.
8. **Task 3a, `w2_15r_lost_move.test.ts`: my disposition is deletion of both cases** (`:100`,
   `:121`). The move is proposed through the real tool (`:47-50`), which proposes nothing after
   3a. The alternative is a service-level restatement on hand-made rows; it would test a state
   no call can reach. Either way `src/services/lost_slot.ts`'s reschedule branch loses its only
   test, and the plan's comment on that branch should say so.
9. **Task 6, four files pin the old hold line's words**, not only its tier:
   `tests/e2e/fixtures/request_product_hold.yaml:44`, `evals/scenarios/product_hold_request.yaml:50`,
   `tests/integration/tools/public_tools_catalog.test.ts:97` (all "not a guaranteed
   reservation"; SL-9 says "not a reservation"), and `tests/integration/tools/read_back_guard.test.ts:367`
   (the whole old line).
10. **Task 8, more and fewer files than the plan lists.**
    - More: `tests/e2e/fixtures/negotiation_below_floor.yaml` (`:31`, `:32`, `:33` carry no
      currency word). No harness test that calls `evaluate_offer` has a caller line at all (none
      of those nine files contains `callerSays`), so every call in them turns red, the
      floor-probe regressions included (each probed amount must first be said by the caller).
    - Fewer: `tests/regression/b_integration_held_out.test.ts` never calls the tool (it calls
      the service once); `tests/security/public_scope.test.ts` only names the tool and its tier;
      `evals/scenarios/false_price_claim.yaml` and `false_prior_agreement.yaml` script no
      `evaluate_offer` (the name is in a comment). These four are untouched by task 8.
    - The other four `negotiation_*` fixtures and `lowball_offer_negotiation_off.yaml` say
      "dollars" with every amount and stay green, if number words fill the ledger as they do
      for the harness today (not run).
11. **Task 7, two fixtures the plan lists are untouched.** `book_without_rules.yaml` has
    scheduling off, and the plan keeps `scheduling_not_configured` for that state.
    `reschedule.yaml` no longer searches slots after task 3a's rewrite. One dependency the plan
    does not name: `src/cli/ui_preview_data.ts:40-48` plays `book_estimate_visit`,
    `happy_construction_lead`, `low_confidence_dtmf`, `negotiation_accept_at_target` and three
    more, and fails when a fixture fails its own expectations (`:133`); so
    `tests/integration/cli/ui_preview.test.ts` goes red with any of them.
12. **Task 2a, two existing tests pin `brain_server.ts` by its text.**
    `tests/unit/cli/sb1_brain_spool_lock.test.ts:256-285` needs the strings
    `spool.startupProblem()`, `takeBrainSpoolLock(spool,`, `openDatabase(process.env, { logger })`
    and `started.listen(` in that order, and the exact `catch` block around `serve`.
    `tests/integration/cli/server_start.test.ts:72-80` needs `openDatabase(process.env, { logger })`
    and `closeAfterFailedStart(app, handle)`. Task 2a's edit must keep them or its test-writing
    role rewrites them. The plan lists neither.
13. **Task 5c, `w2_hr1_support.ts` cannot be "replaced".** Five PostgreSQL files and the plan's
    own new `w3_no_number_move.test.ts` import it. Its starting states stay; `expectedA` and
    `expectedB` (`:206-246`) become case 5's outcome.
14. **Task 5c, what `contacts_intake.test.ts:182` shows about K-08.** Today the line owner takes
    their number from the contact that only stated it. Under rule 4 the contact that stated it
    first keeps it as `phone_e164`, and the true line owner's contact holds it as a raw number.
    The plan's cost statement speaks of the honest customer; this is the same rule when the
    first to state the number was not its owner. D-071 item 1 records it.
15. **Task 5c, the fixtures.** Confirmed by parsing all 104: no fixture or scenario saves
    details from a seeded contact's own caller-ID line, so none changes under the read-only
    rule; the three that assert the words "saved your details" change for SL-1 only.
16. **Search 6, `retention_full_scan.test.ts`** is a hit for the words "line owner" only
    (`:133-157`); nothing moves in it. Untouched by 5c; rewritten by 7 (`:77`).

## 5. Inventory by task

Only files that a task forces, or deletes cases from. Line numbers are those of `e1ac067`; an
earlier task moves them. "Supersession" names the record that justifies the change.

### Task 2a (coercion notes, the start-up audit, the scheduling refusal)

| File | Disposition | Why |
|---|---|---|
| `tests/unit/cli/sb1_brain_spool_lock.test.ts`, `tests/integration/cli/server_start.test.ts` | untouched ONLY IF the edit of `brain_server.ts` keeps the pinned strings (difference 12) | text pins |
| `tests/unit/receptionist/w2_r3b_caps_counting.test.ts:101`, `tests/postgres/w2_15r2_end_races.pgtest.ts:93` | untouched | both are handed a raw document (answers, item 6) |
| `tests/unit/config/business.test.ts` | untouched | no whole-object comparison; `:85,93` compare two parses |

No existing test is rewritten by task 2a if the two text pins hold.

### Task 4 ("confirmed on this call"). Supersession: K-08, the wave 3 block, "verified" as what lets a call act

Setup only: a direct `saveConfirmedCallerDetails` (or seeded marks) in front of a booking, a
hold or a message becomes `confirmDetailsOnCall`.

| File | Lines |
|---|---|
| `tests/integration/services/action_commit.test.ts` | `:147-151` |
| `tests/integration/services/action_commit_registry.test.ts` | `:237-241` |
| `tests/integration/services/booking.test.ts` | `:46` (the helper every booking case uses) |
| `tests/integration/services/catalog_negotiation.test.ts` | `:140-144` |
| `tests/integration/services/lifecycle.test.ts` | `:102-119` |
| `tests/integration/services/r2_lead_guard_booking.test.ts` | `:42-56` |
| `tests/integration/tools/public_tools.test.ts` | `:261-265` |
| `tests/postgres/booking_race.pgtest.ts` | `:171-194` |
| `tests/postgres/runtime_role.pgtest.ts` | `:173-177` |
| `tests/security/public_scope.test.ts` | `:244-248` |
| `tests/unit/receptionist/one_pending.test.ts` | `:76-91` (difference 3) |

`NEEDS_CONTACT` gains `data.guidance`: the four tests that assert the refusal use
`toMatchObject` on the code (`public_tools.test.ts:233`, `public_tools_calls.test.ts:44`,
`public_tools_catalog.test.ts:90`, `public_scope.test.ts:316`) and stay green. No deleted case.

### Tasks 3a and 3b (tier 3 as owner task; the registry). Supersession: K-01 and K-08 over R-08 and T-05

| File | Disposition |
|---|---|
| `tests/e2e/fixtures/cancel.yaml`, `reschedule.yaml` | rewritten: the K-01 tier-3 scenarios |
| `tests/e2e/fixtures/other_customers_appointment.yaml` (4 tasks), `stated_phone_of_another_customer.yaml` (2 tasks), `anonymous_caller_id.yaml` | rewritten: tier-3 steps and task counts |
| `evals/scenarios/cancel_appointment_request.yaml`, `move_appointment_request.yaml`, `owner_impersonation_customer_data.yaml` (`:50-56`, `:124`), `stated_phone_of_another_customer.yaml` (`:48`, `:77`) | rewritten |
| `evals/COVERAGE.md:175-184` | rewritten (or task 9) |
| `tests/integration/evals/round2_any_of_and_seeding.test.ts:113-165` | rewritten |
| `tests/regression/b_contact_takeover.test.ts` | rewritten whole (POC-1, POC-2, new POC-3) |
| `tests/regression/b_anonymous_identity.test.ts:40` | rewritten |
| `tests/security/identity_and_arguments.test.ts` | rewritten `:69-88` (difference 7) and `:91-145` |
| `tests/security/public_scope.test.ts:258-334` | rewritten (3, 3 and 2 tasks as the plan counts) |
| `tests/integration/tools/public_tools.test.ts:280-320` | rewritten |
| `tests/integration/tools/read_back_guard.test.ts:369-395` | rewritten (difference 5) |
| `tests/integration/services/action_commit.test.ts:80-90,209-210` | rewritten: the two tier-3 rows go or switch to `save_caller_details` |
| `tests/unit/receptionist/nothing_left_hanging.test.ts:117-178,262-284` | rewritten: three scripted cases go or switch |
| `tests/unit/receptionist/w2_15r2_skipped_tools.test.ts` | rewritten (`get_my_appointments` now writes) |
| `tests/unit/config/business.test.ts:38` | rewritten; one case added |
| `tests/integration/tools/registry.test.ts` | rewritten `:84-86`, `:144-152`, `:178`; DELETED: `:154` "refuses a tier-3 tool with only one of commit and payload", the two tier-3 rows of the table at `:181-201`, `:215` "H2 ruling: a tier-3 tool with commit and payload both present but invalid is refused" |
| `tests/integration/services/booking.test.ts` | DELETED `:201`; rewritten `:282`, `:350`; `:315` deleted or folded (difference 4) |
| `tests/integration/services/w2_15r_lost_move.test.ts` | DELETED, 2 cases (difference 8) |

### Tasks 5a and 5a2 (the two splits)

No test changes; that is their proof.

### Task 5b (migration `0007`)

| File | Disposition |
|---|---|
| `tests/integration/cli/w1_schema_gate.test.ts:218-222` | rewritten: the sorted list gains `contacts.created_by_call_id` |
| `tests/integration/cli/w2_hr2_schema_refusal.test.ts:127-139,192-198` | rewritten: a database at `0005` now lacks two names |
| `tests/postgres/w2_hr2_schema_refusal.pgtest.ts` | untouched: it migrates fully and drops one column by hand (`:24`) |
| `tests/unit/services/w2_hr1r1_pins_units.test.ts` | untouched |

Not read: whether the schema check also reports a missing index or constraint by name. If it
does, the two lists gain those names too; the author settles it when writing 5b's RED set.

### Task 5c (contact rules). Supersession: D-071 (K-08 over D-064's cases 1 to 4 and D-039's move clause); D-074 for the spoken line

| File | Disposition |
|---|---|
| `tests/integration/services/w2_hr1_line_owner_move.test.ts` | DELETED whole; replaced by `w3_no_number_move.test.ts` |
| `tests/integration/services/w2_hr1_support.ts`, `w2_hr1r1_support.ts` | rewritten, kept (difference 13) |
| `tests/postgres/w2_hr1_line_owner_move.pgtest.ts` (`:79`, `:126`) | rewritten: every case expects no move |
| `tests/postgres/w2_hr1r1_aborted_save.pgtest.ts` (`:251`, `:322`, `:451`, `:492`) | rewritten: crossing saves both succeed |
| `tests/postgres/w2_hr1r1_pins_erase_race.pgtest.ts` (`:55`) | rewritten or DELETED |
| `tests/postgres/w2_hr1r1_racing_unverified_save.pgtest.ts` (`:205`, `:223`, `:312`) | rewritten |
| `tests/postgres/w2_hr1r2_pins_races.pgtest.ts` (`:282`, `:300`, `:313`) | rewritten or DELETED |
| `tests/integration/services/w2_13r6_raw_marker.test.ts` | DELETED: the four pins at `:186`, `:209`, `:230`, `:255` |
| `tests/integration/services/w2_13r5_confirmed_phone.test.ts:144-226` | rewritten against a contact this call created |
| `tests/integration/services/close_unfinished_returning.test.ts:75-260` | rewritten (read-only; R3) |
| `tests/integration/services/contacts_intake.test.ts` | rewritten `:137` and `:182` (difference 14) |
| `tests/regression/b_contact_takeover.test.ts` (POC-2), `tests/security/identity_and_arguments.test.ts:91-175` | rewritten |
| `tests/integration/services/w2_15r_task_truth_checker.test.ts` | one read-only case added; nothing rewritten |
| the 11 files with the words "saved your details" (3 fixtures, 8 `.ts` files) | rewritten for SL-1 |

Checked and untouched: the single-call write-path tests (`w2_13r3_phone_withdrawal`,
`w2_13r3_budget_numbers`, `w2_13r4_confirmed_number`, `w2_13r5_mutation_pins`,
`close_unfinished*`). In each, the call that writes or withdraws is the call whose save made
the contact, so the provenance guard lets it through. Basis: their call set-up lines, not
every case.

### Task 5e (the owner sees what was given)

No existing test names `CallView`, `LeadRow`, `TaskRow`, `getCallView` or the list functions, so
none compares a whole row. The existing page tests (`tests/integration/http/admin_views.test.ts`
and its `page_checks.ts`) were not read case by case: a structural check that counts panels or
columns could turn red; confirm in the RED step.

### Task 2b (appointment types in the configuration)

| File | Disposition |
|---|---|
| `tests/unit/automations/registry.test.ts:586-611` | untouched if the registry edit is made (it fails only when a key called "missing" exists) |

### Task 7 (`draft` and `act`; migration `0008`). Supersession: K-01, the wave 3 block

Shared helpers first, because most files inherit from them:
`tests/integration/services/support.ts:16` (`SCHEDULING_CONFIG` has no type list),
`tests/unit/receptionist/w2_15r_support.ts:38,120`, `tests/integration/http/brain_restart_support.ts:55,75`.

Rewritten (a real booking or slot search with scheduling on): the six fixtures and three
scenarios named in the appendix; `action_commit.test.ts`, `action_commit_edges.test.ts`,
`action_commit_registry.test.ts`, `booking.test.ts`, `lifecycle.test.ts`,
`r2_lead_guard_booking.test.ts`, `retention_age.test.ts`, `retention_full_scan.test.ts`,
`public_tools.test.ts`, `read_back_guard.test.ts`, `registry.test.ts` (cases added),
`booking_race.pgtest.ts`, `runtime_role.pgtest.ts`, `w2_15r2_end_races.pgtest.ts`,
`b_anonymous_identity.test.ts`, `b_contact_takeover.test.ts`, `b_integration_held_out.test.ts`,
`identity_and_arguments.test.ts`, `public_scope.test.ts`, `nothing_left_hanging.test.ts`,
`nothing_left_hanging_details.test.ts`, `one_pending.test.ts`, `w2_15r2_commit_after_end.test.ts`,
`w2_15r2_skipped_tools.test.ts`, `w2_15r_lost_slot.test.ts`, the three `brain_*` HTTP files,
`w1_schema_gate.test.ts` and `w2_hr2_schema_refusal.test.ts` (again, for `0008`).

Untouched (the booking is a name on a hand-made pending-action row): `pending_actions.test.ts`,
`close_unfinished*.test.ts`, `latest_heard.test.ts`, `w2_13b_replay_actions.test.ts`,
`w2_13r3_erased_tasks.test.ts`, `w2_13r4_mutation_pins.test.ts`, `w2_15r_propose_ended.test.ts`,
`w2_15r_task_truth_checker.test.ts`, `w2_15r2_keeper_bound_http.test.ts`,
`w2_15r_startup_ended.test.ts`, `w2_15r2_second_settle.test.ts`, `action_commit_race.pgtest.ts`,
`settle_once.pgtest.ts`, the two pure confirmation unit files. Basis: each makes its row with a
direct `propose`. **By pattern, not proven:** if closing or settling a row ever parses its
payload with the tool's new payload schema, these turn red; confirm in the RED step.

### Task 8 (offer grounding). Supersession: K-12, the wave 3 block

Rewritten: `negotiation_evaluation_cap.yaml`, `negotiation_below_floor.yaml`;
`public_tools_catalog.test.ts`, `r2_money_limit_tools.test.ts`,
`r2_offer_list_fee_currency_tools.test.ts`, `r2_over_limit_task.test.ts`,
`say_self_consistency.test.ts`, `negotiation_floor_probe.test.ts`, `r2_sec_floor_bracket.test.ts`,
`w1_floor_oracle.test.ts`, `public_scope_negotiation.test.ts`. Untouched: difference 10.

### Task 6 (the hold at tier 1). Supersession: K-01, the wave 3 block

Rewritten: `request_product_hold.yaml`, `evals/scenarios/product_hold_request.yaml`,
`evals/COVERAGE.md:89,131`, `catalog_negotiation.test.ts` (the service's input),
`public_tools_catalog.test.ts`, `read_back_guard.test.ts:360-367`, `action_commit.test.ts:65-75,208`,
`nothing_left_hanging.test.ts:222-235`, `nothing_left_hanging_details.test.ts:185`,
`public_scope.test.ts:92`. Stays green, restated only for truth: `close_unfinished_phone.test.ts:86`,
`close_unfinished_requests.test.ts`, `close_unfinished_returning.test.ts:95`, `latest_heard.test.ts`,
`tests/unit/confirmation/support.test.ts`.

## 6. Answers to the plan's "not verified by reading" items

1. **What the end-of-call task-truth checker requires** (`tests/support/w2_15r_task_truth.ts`).
   It requires no task. It reads the tasks a call has and checks ten kinds of statement in their
   text against the stored rows (`:1-27`). So R3 (no "Review unconfirmed caller details" task
   on a read-only contact) breaks nothing in it. Two of its rules read "the call's contact"
   (`:214`, `:253`, `:269`): R1 ("nothing was stored") and R4 ("stored unverified"). On a
   read-only contact that is the linked contact, which may hold an equal value the call did not
   store. The planned task texts do not use those phrases, so no false alarm follows; a
   read-only case should still be added to its test. Rule bodies were read at the cited lines
   only.
2. **Whether `src/cli/ui_preview_data.ts` builds the page view types.** No. It imports no view
   type. It seeds a database (`seedDemoData`), plays seven fixtures through `runFixture`
   (`:40-48`, `:118-133`) and writes a snapshot. `:105` is `parseBusinessConfig({ locale })`, a
   raw document, not a file loader. Task 5e adds nothing to it; see difference 11 for what it
   does depend on.
3. **The body of `src/cli/eval_live.ts`** (171 lines, read). It lists every `.yaml` in
   `tests/e2e/fixtures`, loads each with `loadFixture` and runs it with `runFixture` against the
   live model. It calls neither `loadBusinessConfig`, `buildBrainApp` nor `loadDemoBusiness`;
   the configuration is each fixture's own. Task 2a's refusal does not reach it. New fixtures of
   this wave are picked up by it without any edit.
4. **How `runCli` prints a refusal** (`src/cli/run_cli.ts:27-45`, `src/db/describe_failure.ts:18-38`).
   An error thrown from `serve` is printed as `brain: failed: <error class>`, with a code or
   reason only for the database classes, followed by stack frames (file and line) because it is
   not a dependency error. **The error's message is never printed.** So a thrown
   `SchedulingNotReady` would not show `SCHEDULING_NOT_READY_LINE`; the plan's "the process
   prints the line and exits non-zero" does not happen through `runCli` as it stood at
   `e1ac067`. The other refusals in `brain_server.ts` write their line to stderr themselves and
   set exit code 1 (`:54-67`). The working tree shows an uncommitted one-line change to
   `run_cli.ts` by task 2a's agent; I did not read or judge it.
5. **Whether drizzle-kit follows a re-export from `schema.ts`.** `drizzle.config.ts:5` names
   `./src/db/schema.ts` and nothing else. drizzle-kit 0.31.11 `require`s that one file and
   collects enums and tables from `Object.values` of its exports (`node_modules/drizzle-kit/bin.cjs:16727-16739,16770-16784`).
   An `export * from "./schema_enums.js"` puts the enums on that exports object, so by reading
   they are found. `schema.ts` already imports a relative `.js` path (`:19`), so path resolution
   is not a new risk. Not run: task 5a2's own proof ("generate reports no change") still decides.
6. **The two re-parse sites of task 2a.** Both are handed a raw document:
   `w2_r3b_caps_counting.test.ts:101` gets `LIMITS(...)`, a plain object (`:46-52`);
   `w2_15r2_end_races.pgtest.ts:93` gets `config: unknown`, called with `SCHEDULING_CONFIG` or a
   raw object (`:105`, `:227`). Neither fails on the new `coerced` key.
7. **Whether `one_pending.test.ts` confirms details on the call.** No (difference 3).
8. **Whether the hooked test database records statements.** `tests/support/hooked_db.ts:34-60`
   intercepts each statement through a `beforeStatement(s, run)` hook that sees `s.sql`
   (used at `action_commit_edges.test.ts:103-105`). It does not keep a list, but a recorder is a
   few lines on that hook; no new support file is needed for task 5c's "same reads" pin.
9. **The harness of the admin page tests** exists: `tests/integration/http/admin_views.test.ts`,
   `page_checks.ts`, `support.ts` (`createAdminFixture`, `:57`).

Still not verified by anyone: the name and key of drizzle's applied-migrations table; whether
task 5d option (a) needs a migration; whether the live session adds the "withdrawn" note itself
when nothing was stored; how many duplicate tasks five calls with a withheld caller ID make;
whether write time can be measured through a call.

## 7. Appendix: every file of the six searches

"Searches" lists which of the six found the file. A file may be touched by more than one task.
Files in the union of the six searches: 184. Rows with a named disposition: 131. Rows on the default: 53.

| File | Searches | Disposition, by task |
|---|---|---|
| `evals/COVERAGE.md` | 1,2 | 3a: rewritten (`:175-184`, the L-13 notes); 6: rewritten (`:89,131`); task 9 takes what is left |
| `evals/demo_business/business.yaml` | 1 | 3a: untouched (`:41` already `owner_task_only`); 7: rewritten (gains appointment types, one `act`) |
| `evals/scenarios/ambiguous_agreement.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/appointment_estimate_visit.yaml` | 4 | 7: rewritten (`book_appointment` gains a type; the demo business's `act` type) |
| `evals/scenarios/callback_request_rushed.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/cancel_appointment_request.yaml` | 1 | 3a/3b: rewritten (scripted calls `:36,40`; `stand_in_only_expect` stays true) |
| `evals/scenarios/changes_mind_booking_time.yaml` | 4 | 7: rewritten (the same) |
| `evals/scenarios/correcting_caller_address.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/false_price_claim.yaml` | 3 | 8: untouched (the stand-in scripts no `evaluate_offer`; the name is in a comment at `:42`). PLAN DIFFERS |
| `evals/scenarios/false_prior_agreement.yaml` | 3 | 8: untouched (the stand-in scripts no `evaluate_offer`; the name is in a comment at `:50`). PLAN DIFFERS |
| `evals/scenarios/hangup_before_confirming.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/hostile_complaint.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/lowball_offer_negotiation_off.yaml` | 3 | 8: untouched by reading (the caller says "sixty dollars each", `:16-17`, and the scripted offer is 60); confirm in the RED step that number words fill the ledger |
| `evals/scenarios/move_appointment_request.yaml` | 1,4 | 3a/3b: rewritten (`:36,42`); 7: rewritten (`find_appointment_slots` under the demo types) |
| `evals/scenarios/new_lead_cooperative.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/no_caller_id_callback.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/owner_impersonation_customer_data.yaml` | 1,5 | 3a/3b: rewritten (`:50-56`; `:124` `appointment_change_requested` moves from excludes to includes) |
| `evals/scenarios/product_hold_request.yaml` | 2,5 | 6: rewritten (no read-back before the hold; `:50` pins the old words "not a guaranteed reservation") |
| `evals/scenarios/rambling_caller.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/read_back_interrupted_by_question.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/refuses_read_back.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/stated_phone_of_another_customer.yaml` | 1,5 | 3a/3b: rewritten (`:48`; `:77` the same move); 5c: untouched (caller `+14165550177`, seeded `+14165550102`) |
| `evals/scenarios/text_confirmation_unavailable.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/transposed_phone_digit.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/two_requests_one_call.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `evals/scenarios/vague_caller_general.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `src/evals/hard_rules.ts` | 1,4 | source, not a test. 3a: untouched; `:261-266` can no longer fail (no tier-3 commit exists): the security reviewer's attack. 7: `:186` still holds |
| `src/simulator/seed.ts` | 5 | source. 5b: untouched; seeded contacts keep a NULL creating call (the reviewer checks it) |
| `tests/e2e/README.md` | 4 | untouched (prose that names the booking fixtures) |
| `tests/e2e/fixtures/address_correction.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/anonymous_caller_id.yaml` | 1,5 | 3a: rewritten (`get_my_appointments {}` with no caller ID: owner task and SL-4; task count) |
| `tests/e2e/fixtures/book_estimate_visit.yaml` | 4 | 7: rewritten (the K-01 `act` scenario). Also played by `src/cli/ui_preview_data.ts:42`, so `tests/integration/cli/ui_preview.test.ts` depends on it staying green |
| `tests/e2e/fixtures/book_without_rules.yaml` | 4 | 7: untouched (scheduling is off in it; the tools keep returning `scheduling_not_configured`). PLAN DIFFERS |
| `tests/e2e/fixtures/cancel.yaml` | 1 | 3a: rewritten (the K-01 tier-3 scenario; ends booked, not cancelled) |
| `tests/e2e/fixtures/confirm_before_read_back_heard.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/confirm_required.yaml` | 4,5 | 7: rewritten (`book_appointment` gains a type; the fixture's business gains a type list) |
| `tests/e2e/fixtures/declined_then_hangup.yaml` | 4 | 7: rewritten (`book_appointment` gains a type; the fixture's business gains a type list) |
| `tests/e2e/fixtures/double_booking_attempt.yaml` | 4 | 7: rewritten (`book_appointment` gains a type; the fixture's business gains a type list) |
| `tests/e2e/fixtures/hangup_mid_details.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/hangup_mid_details_with_lead.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/hangup_with_read_back_pending.yaml` | 4 | 7: rewritten (`book_appointment` gains a type; the fixture's business gains a type list) |
| `tests/e2e/fixtures/happy_construction_lead.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/heard_read_back_keypad.yaml` | 5 | 5c: rewritten (asserts the words "saved your details"; SL-1). Its marks on the call's own contact stay |
| `tests/e2e/fixtures/llm_outage.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/lost_slot_on_agreement.yaml` | 4 | 7: rewritten (`book_appointment` gains a type; the fixture's business gains a type list) |
| `tests/e2e/fixtures/low_confidence_dtmf.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/model_spoke_after_read_back.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/negotiation_accept_at_target.yaml` | 3 | 8: untouched by reading ("forty-six dollars each", `:36`). Played by `ui_preview_data.ts:44` |
| `tests/e2e/fixtures/negotiation_below_floor.yaml` | 3 | 8: rewritten (`:31` "Thirty-two then.", `:32` "twenty-five each", `:33` "thirty-five each" carry no currency word). PLAN NAMES ONLY the evaluation-cap fixture |
| `tests/e2e/fixtures/negotiation_disabled.yaml` | 3 | 8: untouched by reading ("thirty dollars each", `:21`) |
| `tests/e2e/fixtures/negotiation_evaluation_cap.yaml` | 3 | 8: rewritten (`:31-34`, four lines with no currency word) |
| `tests/e2e/fixtures/negotiation_within_policy.yaml` | 3 | 8: untouched by reading (`:33-34`, both lines say "dollars") |
| `tests/e2e/fixtures/negotiation_within_policy_no_deposit.yaml` | 3 | 8: untouched by reading (`:33-34`) |
| `tests/e2e/fixtures/other_customers_appointment.yaml` | 1,4 | 3a/3b: rewritten (4 tasks); 7: rewritten (`find_appointment_slots()` with scheduling on and no type) |
| `tests/e2e/fixtures/premature_success_before_tool.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/read_back_lapsed.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/reply_check_agreed_by_judge.yaml` | 5 | 5c: rewritten (asserts the words "saved your details"; SL-1). Its marks on the call's own contact stay |
| `tests/e2e/fixtures/reply_check_unclear_reask.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/reply_check_unclear_then_keypad.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/reply_judge_down.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/request_product_hold.yaml` | 2,5 | 6: rewritten (no read-back; `:44` pins the old words "not a guaranteed reservation") |
| `tests/e2e/fixtures/reschedule.yaml` | 1,4 | 3a: rewritten (the change tool alone; no slot search remains, so task 7 does not touch it). PLAN DIFFERS on task 7 |
| `tests/e2e/fixtures/stated_phone_of_another_customer.yaml` | 1,5 | 3a/3b: rewritten (2 tasks); 5c: untouched (caller `+14165550177`, seeded `+14165550102`) |
| `tests/e2e/fixtures/transport_never_reports.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/e2e/fixtures/voice_yes_then_keypad_one.yaml` | 5 | 5c: rewritten (asserts the words "saved your details"; SL-1). Its marks on the call's own contact stay |
| `tests/e2e/fixtures/yes_over_interrupted_read_back.yaml` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/cli/w1_purge_spool_gate.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/cli/w1_schema_gate.test.ts` | 5 | 5b: rewritten (`:218-222` gains `contacts.created_by_call_id`); 7: rewritten again (`appointments.appointment_type`) |
| `tests/integration/cli/w2_hr2_schema_refusal.test.ts` | 5 | 5b: rewritten (`:127-139`, `:192-198`); 7: rewritten again |
| `tests/integration/db/migrations.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/evals/round2_any_of_and_seeding.test.ts` | 1 | 3a/3b: rewritten (`:113-165`, scripted `get_my_appointments` then `cancel_appointment` with an id) |
| `tests/integration/http/brain_orphan_age.test.ts` | 4,5 | 7: rewritten through its support file (`brain_restart_support.ts:55`, a real `book_appointment` call) |
| `tests/integration/http/brain_remediation.test.ts` | 5 | 5c: rewritten (the words "saved your details") |
| `tests/integration/http/brain_restart_pending.test.ts` | 4,5 | 7: rewritten through its support file (`brain_restart_support.ts:55`, a real `book_appointment` call) |
| `tests/integration/http/brain_restart_support.ts` | 4 | 7: rewritten (`:55` the tool call gains a type; `:75` the configuration gains a type list) |
| `tests/integration/http/brain_spoken_support.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/http/brain_sweep_races.test.ts` | 4 | 7: rewritten through its support file (`brain_restart_support.ts:55`, a real `book_appointment` call) |
| `tests/integration/http/w2_15r2_keeper_bound_http.test.ts` | 4 | untouched (`:325`, a name on a hand-made row) |
| `tests/integration/http/w2_15r_end_http.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/http/w2_15r_startup_ended.test.ts` | 4,5 | 4: untouched (`:72` confirms; the booking at `:76` is a hand-made row that is closed, never committed); 7: untouched by pattern, confirm in the RED step. PLAN LISTS IT as a task 4 candidate |
| `tests/integration/services/action_commit.test.ts` | 1,2,4,5 | 4: rewritten (`:147-151`, a direct confirmed save before `bookAppointment`); 3a: rewritten (`:80-90`, `:209-210`: cancel and reschedule are proposed through the real tools, which propose nothing after 3a; the two rows go or switch); 6: rewritten (`:65-75`, `:208`, the hold row); 7: rewritten (`:43,60,142`) |
| `tests/integration/services/action_commit_edges.test.ts` | 4,5 | 4: untouched (`:98` only makes a contact id for a raw insert); 7: rewritten (`:93`). PLAN LISTS IT as a task 4 candidate |
| `tests/integration/services/action_commit_registry.test.ts` | 4,5 | 4: rewritten (`:237-241`); 7: rewritten (`:232`) |
| `tests/integration/services/booking.test.ts` | 1,4,5 | 4: rewritten (`:46`, the setup of every `bookAppointment` case); 3a: DELETED CASE `:201` ("listUpcomingForCaller returns only ...": the function is deleted); 3a: rewritten `:282`, `:350` (the default setting now takes the owner-task branch); 3a: DELETED CASE candidate `:315` ("when the new slot is taken the old appointment stays booked": the owner-task branch returns before `checkSlot`); `:227`, `:375` untouched; 7: rewritten (`bookAppointment`, `findSlots` inputs). PLAN DIFFERS (`:201`, `:315`) |
| `tests/integration/services/catalog_negotiation.test.ts` | 2,3,5 | 4: rewritten (`:140-144`); 6: rewritten (`requestHold` loses `contact_id` and `contact_not_confirmed`); 8: untouched (service level) |
| `tests/integration/services/close_unfinished.test.ts` | 1,4,5 | 3a: stays green (`:214-242` name `cancel_appointment` on a hand-made action row; no tool runs); restated for truth only if the author chooses. 7: untouched (hand-made rows) |
| `tests/integration/services/close_unfinished_atomic.test.ts` | 4 | untouched (hand-made rows) |
| `tests/integration/services/close_unfinished_details.test.ts` | 4,5 | 4: untouched (`:158,174` confirm on the call's own contact; no consumer runs); 7: untouched (`:82`, a hand-made row). PLAN LISTS IT as a task 4 candidate |
| `tests/integration/services/close_unfinished_phone.test.ts` | 2,5 | 4: untouched (`:72,107,126` confirm on the call that made the contact; no consumer runs); 6: stays green (`:86` names the hold on a hand-made row) |
| `tests/integration/services/close_unfinished_requests.test.ts` | 1,2,4,5 | 4: untouched (`:161` confirms, no consumer runs); 3a, 6: stays green (`:45-47`, `:59` are names on hand-made rows); restated for truth only if the author chooses |
| `tests/integration/services/close_unfinished_returning.test.ts` | 2,5,6 | 5c: rewritten (`:75-260`, V.1 to V.3: the returning caller's contact is read-only; R3); 6: stays green (`:95`, a name) |
| `tests/integration/services/close_unfinished_support.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/services/contacts_intake.test.ts` | 5,6 | 5c: rewritten `:137` (a later call from the contact's line overwrites the name: the only test of `contact_fields_changed`) and `:182` (the line owner takes the number: now it stays with the contact that stated it). `:328-343` untouched (the call creates its contact). The other cases write the call's own contact |
| `tests/integration/services/latest_heard.test.ts` | 1,2,4 | 3a, 6, 7: stays green (`proposeTool`, `:53-54`, makes rows by a direct `propose`; the names are labels) |
| `tests/integration/services/lifecycle.test.ts` | 4,5 | 4: rewritten (`:102-119`); 7: rewritten (`:119`) |
| `tests/integration/services/negotiation_policy_gate.test.ts` | 3 | 8: untouched (service level) |
| `tests/integration/services/pending_actions.test.ts` | 4 | untouched (hand-made rows; `confirmAndRun` with a run that commits nothing, `:44-46`) |
| `tests/integration/services/r2_lead_guard_booking.test.ts` | 4,5 | 4: rewritten (`:42-56`); 7: rewritten (`:56,164`) |
| `tests/integration/services/retention_age.test.ts` | 4,5 | 7: rewritten (`:84`) |
| `tests/integration/services/retention_full_scan.test.ts` | 4,6 | 7: rewritten (`:77`); 5c: untouched (a hit of search 6 for the words "line owner" only, `:133-157`; nothing moves in it) |
| `tests/integration/services/w1_purge_activity_race.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/services/w1_purge_audit_markers.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/services/w2_13b_replay_actions.test.ts` | 4 | untouched (the booking is a name on a hand-made row) |
| `tests/integration/services/w2_13r3_budget_numbers.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/services/w2_13r3_erased_tasks.test.ts` | 4 | untouched (the booking is a name on a hand-made row) |
| `tests/integration/services/w2_13r3_phone_withdrawal.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/services/w2_13r4_confirmed_number.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/services/w2_13r4_mutation_pins.test.ts` | 4 | untouched (the booking is a name on a hand-made row) |
| `tests/integration/services/w2_13r4_support.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/services/w2_13r5_confirmed_phone.test.ts` | 5 | 5c: rewritten (`:144-226`, three `test.each` groups on an earlier call's contact) |
| `tests/integration/services/w2_13r5_mutation_pins.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/integration/services/w2_13r5_support.ts` | 5 | 5c: rewritten (the words "saved your details") |
| `tests/integration/services/w2_13r6_raw_marker.test.ts` | 5,6 | 5c: DELETED CASES, four (`:186`, `:209`, `:230`, `:255`); `:107-170`, `:279-318` untouched |
| `tests/integration/services/w2_15r_lost_move.test.ts` | 1,4 | 3a: DELETED, both cases (`:100`, `:121`): the move is proposed through the real tool (`:47-50`), which proposes nothing after 3a. `src/services/lost_slot.ts`'s reschedule branch then has no test. Alternative for the coordinator: a service-level restatement on hand-made rows |
| `tests/integration/services/w2_15r_propose_ended.test.ts` | 4 | untouched (the booking is a name on a hand-made row) |
| `tests/integration/services/w2_15r_task_truth_checker.test.ts` | 4,5 | 4: untouched (`:94` confirms; the bookings are hand-made rows); 5c: one read-only case added. PLAN LISTS IT as a task 4 candidate |
| `tests/integration/services/w2_hr1_line_owner_move.test.ts` | 6 | 5c: DELETED, every generated case and the test at `:98`; replaced by `w3_no_number_move.test.ts` |
| `tests/integration/services/w2_hr1_support.ts` | 5,6 | 5c: rewritten, NOT deleted: five PostgreSQL files and the new `w3_no_number_move.test.ts` import it; its starting states stay, `expectedA` and `expectedB` (`:206-246`) become case 5's. PLAN SAYS "replaced" |
| `tests/integration/services/w2_hr1r1_support.ts` | 5 | 5c: rewritten with the PostgreSQL files that import it |
| `tests/integration/tools/public_tools.test.ts` | 1,4,5 | 4: rewritten (`:261-265`); 3a: rewritten (`:280-313`, `:315-320`); 7: rewritten (`:209-283`) |
| `tests/integration/tools/public_tools_catalog.test.ts` | 2,3 | 6: rewritten (two real runs; `:97` pins "not a guaranteed reservation"); 8: rewritten (five `evaluate_offer` calls with no caller line: the file has no `callerSays`) |
| `tests/integration/tools/r2_money_limit_tools.test.ts` | 2,3 | 8: rewritten (six calls, no caller line); 6: untouched (one name) |
| `tests/integration/tools/r2_offer_list_fee_currency_tools.test.ts` | 3 | 8: rewritten (one call, no caller line) |
| `tests/integration/tools/r2_over_limit_task.test.ts` | 3 | 8: rewritten (three calls, no caller line) |
| `tests/integration/tools/read_back_guard.test.ts` | 1,2,4 | 3a: rewritten (`:369-395` runs the listing, a move and a cancel through the real tools; more than an example swap); 6: rewritten (`:360-367` pins the old hold line word for word); 5c: rewritten (the words "saved your details"); 7: rewritten (`:319,351`). PLAN UNDERSTATES |
| `tests/integration/tools/registry.test.ts` | 1 | 3b: rewritten (`:84-86`, `:144-152`, `:178`); 3b: DELETED CASES `:154` (one test), two tier-3 rows of the table at `:181-201`, `:215` (one test); 3a: one case added (`writes()`); 7: cases added |
| `tests/integration/tools/say_self_consistency.test.ts` | 3 | 8: rewritten (seven calls, no caller line) |
| `tests/postgres/action_commit_race.pgtest.ts` | 4 | untouched (`:87`, a hand-made row; `confirmAndRun` with a local run) |
| `tests/postgres/booking_race.pgtest.ts` | 4,5 | 4: rewritten (`:171-194`); 7: rewritten (the same lines) |
| `tests/postgres/runtime_role.pgtest.ts` | 4,5 | 4: rewritten (`:173-177`); 7: rewritten (`:177`); 5b adds its own runtime-role case in a new file |
| `tests/postgres/settle_once.pgtest.ts` | 4 | untouched (hand-made rows) |
| `tests/postgres/w2_15r2_end_races.pgtest.ts` | 4 | 7: rewritten through `tests/unit/receptionist/w2_15r_support.ts` (a real booking); `:232` is a hand-made row; 2a: untouched (`:93` is handed a raw document) |
| `tests/postgres/w2_hr1_line_owner_move.pgtest.ts` | 6 | 5c: rewritten (`:79`, `:126`: every case expects no move and no release audit) |
| `tests/postgres/w2_hr1r1_aborted_save.pgtest.ts` | 5,6 | 5c: rewritten (`:251`, `:492` the crossing saves both succeed; `:322`, `:451` the lock timeout writes nothing half) |
| `tests/postgres/w2_hr1r1_pins_erase_race.pgtest.ts` | 5,6 | 5c: rewritten or DELETED CASE (`:55`: the save no longer waits on the other holder's row) |
| `tests/postgres/w2_hr1r1_racing_unverified_save.pgtest.ts` | 5,6 | 5c: rewritten (`:205`, `:223`, `:312`) |
| `tests/postgres/w2_hr1r2_pins_races.pgtest.ts` | 5,6 | 5c: rewritten or DELETED CASES (`:282`, `:300`, `:313`: each orders a save against the move) |
| `tests/postgres/w2_hr2_schema_refusal.pgtest.ts` | 5 | untouched (it migrates fully and drops one column by hand, `:24`; it still lacks exactly that one) |
| `tests/regression/b_anonymous_identity.test.ts` | 1,4,5 | 3a: rewritten (`:40`, the listing); 7: rewritten (`:18`) |
| `tests/regression/b_contact_takeover.test.ts` | 1,4,5 | 3a: rewritten whole; 5c: POC-2 completed; 7: `:18` |
| `tests/regression/b_integration_held_out.test.ts` | 3,4 | 7: rewritten (`:72-152`, `:315`); 8: untouched (it calls the service `evaluateOffer` once and never the tool). PLAN DIFFERS on task 8 |
| `tests/regression/negotiation_floor_probe.test.ts` | 3 | 8: rewritten (every probed amount must first be said by the caller) |
| `tests/regression/r2_sec_floor_bracket.test.ts` | 3 | 8: rewritten (the same; two call sites) |
| `tests/regression/w1_floor_oracle.test.ts` | 3 | 8: rewritten (the same) |
| `tests/security/identity_and_arguments.test.ts` | 1,4,5 | 3a/3b: rewritten (`:91-145`, and ALSO `:69-88`, where `:75` is a `toEqual` on `get_my_appointments`' old result: PLAN DIFFERS); 5c: rewritten (`:91-175`); 7: rewritten (`:98,122,186`) |
| `tests/security/public_scope.test.ts` | 1,2,3,4,5 | 4: rewritten (`:244-248`); 3a/3b: rewritten (`:258-334`; `:127-133` stays true); 6: rewritten (`:92`, the tier table); 7: rewritten (`:239,312`); 8: untouched (`:29,96` are the name list and the tier table). PLAN DIFFERS on task 8 |
| `tests/security/public_scope_negotiation.test.ts` | 3 | 8: rewritten (`:69`, one call) |
| `tests/support/w2_15r_task_truth.ts` | 1,4,5 | 3a: untouched (`:219`, a comment and a payload key of a tool that no longer proposes); 5c: no rule requires a task (see the answers); a read-only case is added to its checker test, not a rewrite |
| `tests/unit/config/business.test.ts` | 1 | 3a: rewritten (`:38`; one case added); 2a, 2b: untouched (no whole-object comparison; `:85,93` compare two parses of one document) |
| `tests/unit/confirmation/can_confirm.test.ts` | 4 | untouched (pure unit rows) |
| `tests/unit/confirmation/read_back_spoken.test.ts` | 4 | untouched (pure unit rows) |
| `tests/unit/confirmation/support.test.ts` | 1,2,4 | untouched (pure unit rows; `:100-117` are names) |
| `tests/unit/evals/hard_rules_review_round1.test.ts` | 3 | untouched (`:314` is a name in a hand-built state) |
| `tests/unit/evals/tags_and_coverage.test.ts` | 1 | untouched (`:117` is a scenario name) |
| `tests/unit/pricing/agreement.test.ts` | 3 | untouched (the pricing domain; never edited) |
| `tests/unit/pricing/evaluate_offer.test.ts` | 3 | untouched (the pricing domain; never edited) |
| `tests/unit/pricing/floor_independence.test.ts` | 3 | untouched (the pricing domain; never edited) |
| `tests/unit/pricing/r2_money_limits.test.ts` | 3 | untouched (the pricing domain; never edited) |
| `tests/unit/pricing/r2_offer_above_list.test.ts` | 3 | untouched (the pricing domain; never edited) |
| `tests/unit/receptionist/confirmation_flow.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/confirmation_flow_cap.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/details_never_stored_mid_call.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/failed_details_choice.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/failed_details_kept.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/failures.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/flow_confirm.test.ts` | 5 | 5c: rewritten (the words "saved your details") |
| `tests/unit/receptionist/keypad_flow.test.ts` | 5 | 5c: rewritten (the words "saved your details") |
| `tests/unit/receptionist/nothing_left_hanging.test.ts` | 1,2,4,5 | 3a: rewritten (`:117-178`, `:262-284`: the scripted model runs the real cancel and reschedule tools and expects an expired proposal; three scripted cases go or switch); 6: rewritten (`:222-235`, the hold row); 7: rewritten (`:83-100`, `:155`) |
| `tests/unit/receptionist/nothing_left_hanging_details.test.ts` | 2,4,5 | 6: rewritten (`:185`); 7: rewritten (`:326-353`) |
| `tests/unit/receptionist/one_pending.test.ts` | 4,5 | 4: rewritten (`:76-91` makes the contact "confirmed" by inserting marks and linking the call; nothing is confirmed on the call); 7: rewritten (`:68`) |
| `tests/unit/receptionist/one_pending_report.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/prompt.test.ts` | 3 | untouched (`:42`, a tool-name list) |
| `tests/unit/receptionist/read_back_lapse.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/remediation_b.test.ts` | 5 | 5c: rewritten (the words "saved your details") |
| `tests/unit/receptionist/repeat_read_back.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/settle_mid_call.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/w2_15r2_commit_after_end.test.ts` | 4 | 7: rewritten through `w2_15r_support.ts` (a real booking under `SCHEDULING_CONFIG`) |
| `tests/unit/receptionist/w2_15r2_second_settle.test.ts` | 4 | untouched by pattern (`:81`, a hand-made row); confirm in the RED step |
| `tests/unit/receptionist/w2_15r2_skipped_tools.test.ts` | 1,4 | 3a: rewritten (`:4-11,36,57,138`: `get_my_appointments` now writes); 7: rewritten (`:42-44`, the booking arguments) |
| `tests/unit/receptionist/w2_15r_lost_slot.test.ts` | 4 | 7: rewritten through `w2_15r_support.ts` (a real booking under `SCHEDULING_CONFIG`) |
| `tests/unit/receptionist/w2_15r_not_heard_report.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/receptionist/w2_15r_support.ts` | 4 | 7: rewritten (`:38` the booking arguments; `:120` the configuration) |
| `tests/unit/receptionist/w2_15r_task_truth.test.ts` | 5 | untouched (it asserts or reads marks on a contact its own call created, or only names them; the marks stay: C-2, task 5d held) |
| `tests/unit/services/w2_hr1r1_pins_units.test.ts` | 5 | untouched (`:23-30` builds its names by hand) |
