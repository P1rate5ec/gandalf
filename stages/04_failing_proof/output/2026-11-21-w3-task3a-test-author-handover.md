# Wave 3 tasks 3a and 3b, test author: hand-over, stopped 2026-11-21 about half done

Stopped on Bobby's instruction (session pause, model limit). The author's own account; nothing
verified by anyone else. The drafts are in a WIP commit on `w3/policy`: NOT a RED commit, NOT
frozen. A new test author continues from here.

## Know first
- The author started at `1be1aae`; the lane moved to `ded4ae9` (task 2a fix round 2) under it.
  Its scratch reference implementation is on the OLD base: nothing it ran proves anything
  against the current tree. Scratch copy (reference `src/`, `ref_run1.json`, `ref_run1.log`):
  the git-ignored `var/handover/w3t3a.THaGMB/` in the main repository (no `node_modules`).
- It wrote task 3b's RED files too, because the plan requires one author and one RED commit for
  3a and 3b. Coordinator: accepted.
- Every drafted file is hand-formatted: `biome check --write` is owed on all of them.

## New files drafted (state against the old-base reference)
`tests/support/tier3.ts` (finished); `tests/integration/tools/w3_tier3_owner_task.test.ts`,
`w3_spoken_lines.test.ts`, `w3_spoken_variant.test.ts` (passed);
`tests/integration/services/w3_change_request.test.ts` (passed);
`tests/unit/config/w3_self_service_coercion.test.ts` (passed; one later pin not re-run);
`tests/integration/cli/w3_chat_coerced_start.test.ts` (R8, passed);
`tests/security/w3_tier3_spoofed_caller.test.ts` (T4-1 through the registry, passed);
`tests/e2e/w3_tier3_whole_call.test.ts` (T4-1 through a whole call, 5 passed);
`tests/e2e/fixtures/tier3_list_request.yaml`, `self_service_value_coerced.yaml` (R7, passed);
`tests/integration/services/w3_coercion_change_driven.test.ts` (T2A-7 and keywords; one case
rewritten and not re-run); `tests/integration/tools/w3_registry_tier3.test.ts` (3b, NEVER run).

## Existing tests edited (unverified unless said)
`tests/e2e/fixtures/cancel.yaml`, `reschedule.yaml` (rewritten as the K-01 tier-3 scenarios;
passed); `tests/integration/tools/registry.test.ts` (tiers `[2]`; 4 cases deleted, 6 added);
`tests/integration/tools/public_tools.test.ts` (the two tier-3 cases);
`tests/security/public_scope.test.ts` (three cases); `tests/security/identity_and_arguments.test.ts`
(H-1, C-1, R-16); `tests/integration/services/action_commit.test.ts` (cancel and reschedule rows
deleted, one guard test added); `tests/integration/services/booking.test.ts` (one case deleted,
three restated; 425 lines, to be split or trimmed).

## What remains, in order
1. Re-base the scratch copy on the current lane head with the reference re-applied; re-run all.
2. Run `w3_registry_tier3.test.ts` and the edited files against the reference; fix.
3. Rewrites not started: `tests/regression/b_contact_takeover.test.ts` (whole file: POC-1,
   POC-2, new POC-3; no `console.log`, no `if` around an assertion);
   `tests/regression/b_anonymous_identity.test.ts:40` (assertion now vacuous);
   `tests/unit/config/business.test.ts:38` (to `owner_task_only`);
   `tests/unit/receptionist/w2_15r2_skipped_tools.test.ts`; `nothing_left_hanging.test.ts`
   (3 cases); `tests/integration/tools/read_back_guard.test.ts` (1);
   `tests/integration/evals/round2_any_of_and_seeding.test.ts` (2);
   `tests/integration/services/w2_15r_lost_move.test.ts` (delete, inventory difference 8);
   fixtures `other_customers_appointment.yaml` (4 tasks),
   `stated_phone_of_another_customer.yaml` (2), `anonymous_caller_id.yaml`.
4. `booking.test.ts` under 400 lines.
5. At least fifteen mutants of the reference, each killed by a named test (none exist).
6. `biome check --write`, then red evidence in the worktree (command, summary lines, reasons,
   the expected type errors and no others).
7. The nine-part report of the original brief (session log, 2026-11-21).

## The author's readings, with the coordinator's rulings (2026-11-21)
1. 3b in this RED set: confirmed.
2. T2A-7 against the frozen `w3_config_coercion_rows.test.ts:108-134`: a `from` recorded as
   `unreadable` is always written; only a keyword `from` is compared with the newest row.
   Confirmed.
3. Two starts racing: exactly one row, by an advisory lock in the writing transaction; a
   PostgreSQL proof is to be WRITTEN (the coordinator or a runner runs it on the local cluster).
4. An unlisted keyword: pin the exact row and that the loader's words are on the list. The test
   that removes a keyword from `COERCION_KEYWORDS` through a cast is NOT acceptable (it mutates
   shared module state): replace it with a test through a seam the implementer adds, or drop it
   and keep the enum walk.
5. `tier3Line(ctx, change)` takes the tool name; "same tool" counting. Confirmed.
6. `TIER3_LINES` and the three `OUTCOME` lists frozen at run time. Confirmed.
7. `caller_id_match` appears under `src/` in exactly `business.ts` and `config_audit.ts`.
   Confirmed.
8. `tests/security/w2_r3_public_list_frozen.test.ts` (RS-5) turns red under 3b: authorised for
   the one-case rewrite (tier-3 names answer `owner_task` for an unknown key); state it.
9. Red outside `tests/`: `evals/COVERAGE.md` (rows for the two new fixtures, count 67) is
   authorised for the test author to edit with the fixtures; the four `evals/scenarios/*.yaml`
   the plan names go on the implementer's allowed list.
10. `tasks.contact_id` of the owner's task: pin that a call which confirmed nothing links the
    task to NO contact of another customer (null, or the call's own contact only); FOR BOBBY TO
    CHECK with T4-2.

## Last summary lines seen (scratch, old base)
Whole suite against the reference with the unrewritten tests: 8072 tests, 8027 passed, 44
failed (real: the rewrite list, RS-5, `eval_callers_cli`, two `tags_and_coverage` cases). The
eight new files: 4 failed, 153 passed on first run, the four then fixed.
