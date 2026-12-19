# Status and limitations

**2026-11-24, the finishing lanes (tested in simulation only).** Turns, carrier, website, office, resale, owner side, the owner agent, two fix lanes and a test fix-up were built and merged on `lane/f-final`; their open and unproven items are the rows FL-1 to FL-81 in the last section. Older rows that are now false carry a dated "Superseded 2026-11-24" note.

**2026-11-24, resale desk (tested in simulation only).** Nothing is posted, sent or bought; the photo
describer has met only a local fake; photo metadata is not stripped; lapsed holds are given back when the
desk is used, not by a timer. Proof and the full list: `docs/sessions/2026-11-24-lane-resale.md`.

**2026-11-24, receptionist coverage (tested in simulation only).** The text channel has no provider
and forgets a STOP when the number is erased; owner alerts are queued, not sent. Proof:
`npx vitest run tests/integration/http/text_channel_http.test.ts
tests/integration/services/emergency_owner_alert.test.ts
tests/integration/cli/negotiation_policy_cli.test.ts`. See `docs/sessions/2026-11-24-receptionist-coverage.md`.

Dated 2026-11-12, end of the first build session; the section "Wave 1 of the K1 kernel
(2026-11-13)", the section "2026-11-13, wave 2 (the confirmation protocol)" and the amended
open-findings table were added on 2026-11-13 and describe branch `k1/kernel`. `main` was
fast-forwarded to the wave 2 code (`df69d1f` is an ancestor of `main`) and both branches were
pushed to a private GitHub remote on Bobby's instruction (session log); nothing is deployed. Nothing is listed as working without
the command that proves it. Layers: **implemented**, **tested in simulation**, **working
in staging** (a real call on a test number), **verified in production**. Nothing has
reached the last two layers.

**2026-11-15: two computers, one branch.** Two computers worked on `k1/kernel` separately. Their
lines were merged on 2026-11-15 at `177390c` (a merge commit; local only, not pushed: `origin/k1/kernel`
is at `10940bd`, `main` at `35252fc`). Everything below dated 2026-11-13 was written on the first
computer; the 2026-11-14 reviews, decisions D-022 to D-031 and the code of the tasks
`timing` and `r2-money-leads` came from the second. This document describes the code that is on
this branch. A ruling whose code is not here is written as "ruled (D-0xx), not yet on this branch":
the second computer's task branches for task 13c (outage path), `r1-model-edge`, `r3` and task 15 were
never pushed. **Wave 2 is not closed** (D-022): it closes only after tasks 13c and 15 are
implemented, reviewed and gate-green. Task 13b was **not approved** on re-review
(`stages/07_review/output/2026-11-14-w2-t13b-rereview.md`); where an older entry below says it was
approved, that was the first computer's reading and is superseded. The first computer's decisions
are numbered D-032 to D-043 since the merge (`knowledge/decisions.md`). No CI has ever run a step (the workflow file, D-046, was pushed on 2026-11-15 (run 43804262695), and GitHub started none of its four jobs: the account's Actions billing refused them ("recent account payments have failed or your spending limit needs to be increased"). No step has ever executed on GitHub). Nothing has
met a real model or a real call.

**2026-11-17 update to the two paragraphs above.** Under D-053 the model edge, the database edge,
the import-boundary check and the call caps were rebuilt on this computer, reviewed and merged into
`k1/kernel` (section "2026-11-17: the stranded wave 2 work rebuilt on this computer"). *Later on
2026-11-17:* the call path (task 13c, the outage path, with F1, and task 15, the end of a call) was
rebuilt, reviewed five times and merged into `k1/kernel` as `b8ac220` (section "2026-11-17: the
call path rebuilt (task 13c with F1, task 15)"). It was approved with fixes, one High is open
(HR-1, not on the outage path), and **wave 2 is still not called closed**. The four `task/*` branches on the other computer (`task/outage`, `task/model_edge`, `task/hanging`,
`task/caps_boundaries`) were still not on the remote on 2026-11-16 (`git ls-remote --heads origin`).
Where a sentence above says a branch "was never pushed", that was true when written and stays true
of those branches; their work is not what is merged here.

**2026-11-18 update to the paragraphs above.** Wave 2 is called closed on 2026-11-18 (D-070), at the
simulation layer only (section "2026-11-18: wave 2 closed ..."): HR-1 is closed and merged, and every
other finding of the wave is closed, pinned or registered. The sentences above that say wave 2 "is not
closed" or "is still not called closed" were true when written and are kept. Nothing has met a real
model, a real call, hosted CI or a deployed database.

## Verdict at `e125ddd` (2026-11-12, end of the first build session)

Phase 1a (the provider-independent core) is **not accepted yet**. The independent
verifier's round-2 verdict at `e125ddd` is **FAIL on Medium findings** (19 of 22
requirements pass; no Critical or High from the verifier). The security re-review at the
same head reports **0 Critical, 1 High, 4 Medium**. The open findings are listed below
and their failing tests are on branch `wip/round2-remediation`. Phase 1 as a whole also
needs Phase 1b (a real staging call), which is blocked on accounts.

Reports: `stages/06_verify/output/2026-11-12-phase1a-verdict-round2.md`,
`stages/07_review/output/2026-11-12-phase1a-security-review-round2.md`.

## Wave 1 of the K1 kernel (2026-11-13): implemented, reviewed, gate-green in simulation

*Heading corrected 2026-11-15; it read "implemented, not yet independently verified". The body
below records independent reviews and two fresh-clone gate runs by agents that wrote no code, and
the wave-1 close; the claim is "reviewed and gate-green in simulation", not more.*

As written 2026-11-13: "Branch `k1/kernel`, local only: nothing is pushed, merged to `main`,
deployed or run against a real model, a real call or a real PostgreSQL server." *Current,
2026-11-15:* `main` and `k1/kernel` were fast-forwarded and pushed to the private remote on
Bobby's instruction (no force); nothing is deployed and nothing has run against a real model or a
real call. The first-computer PostgreSQL statements below are as written: on this computer there is
still no PostgreSQL server (see "Real-PostgreSQL proofs"). Every test named below runs on PGlite
(an in-process database) or with a scripted model, so each is **tested in simulation** at
most. The session logs (`docs/sessions/2026-11-13-replan-research.md`,
`docs/sessions/2026-11-13-k1-build-continued.md`) record an independent review, by an agent
that wrote none of the code, for tasks 1 to 5 (including 3b and 3c). Task 6 was reviewed by an
independent agent over three rounds and approved after the checker was widened twice
(commits `770db5f`, `8362517`, `8a7afcd`; recorded in
`docs/sessions/2026-11-13-k1-build-continued.md`, Task 6 review and fix rounds 1 and 2). That is
a review, not a verification. *Superseded 2026-11-13 (kept as written):* "the independent read of
these documents against the code is in progress (the reviewer has read them once and reads the
fixes next)." *Current:* the documents were read against the code by an independent agent and
approved after one round of corrections (session log, Task 7 review); the wave-close pass of
2026-11-13 is read by an independent docs reviewer.

**Whole-wave review and Task 8.** An independent agent that wrote and reviewed none of the tasks
reviewed the whole wave. It did not close the wave at first: it reproduced three ways to lose a
lead or erase data wrongly. Task 8 (commit `6cbc14a`, decision D-021 in `knowledge/decisions.md`)
fixed them; the reviewer's scoped re-review says ready to close
(`docs/sessions/2026-11-13-k1-build-continued.md`). The gate recorded below at `88a2611` predates
Task 8. **Final gate (2026-11-13), recorded in the session log entry "Wave 1 close, final gate":**
run by an agent that wrote none of the code (commands only) on a fresh clone at `ac3234c`, which
contains the last code commit of the wave (`6cbc14a`), offline install. `pnpm check`: exit 0,
`Test Files  123 passed (123)`, `Tests  1765 passed (1765)`, `import boundaries: ok`, no file under
`tests/postgres/` in the run. `pnpm sim:all`: exit 0, `fixtures: 49 passed, 0 failed`.
`pnpm test:pg`: exit 3, `test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was
given.` Since `a5fce96` the spoken-claims guard, `price_context.ts`, `tests/unit/safety`,
`vitest.config.ts` and `biome.json` are unchanged; the import-boundary script gained exactly one
block (the rule `owner-services-only`) and lost nothing. Listed test cases went from 854 to 1,023.
What this run does not show: anything on real PostgreSQL, a real model or a real call. All tests
ran on PGlite with scripted models.

**Wave-close gate run (2026-11-13).** Recorded in `docs/sessions/2026-11-13-k1-build-continued.md`
under "Wave 1 close, independent gate run": an agent that wrote none of the code cloned the branch
fresh at `88a2611`, installed offline and ran the gate, on PGlite and scripted models only (no
real model, call or PostgreSQL server). Results: `pnpm check` exit 0, `Test Files  117 passed (117)`,
`Tests  1730 passed (1730)`, no file under `tests/postgres/` in the run; `pnpm sim:all` exit 0,
`fixtures: 49 passed, 0 failed`; `pnpm test:pg` exit 3, `test:pg BLOCKED: PG_TEST_ADMIN_URL is not
set; no PostgreSQL server was given.`; `git diff --stat a5fce96 HEAD` over the spoken-claims guard,
`price_context.ts`, `tests/unit/safety`, `vitest.config.ts`, `biome.json` and the import-boundary
script: empty (all at `88a2611`, before Task 8). A passing gate on PGlite does not verify any real-PostgreSQL, real-model or
real-call behaviour.

| Task | What the code now does | Where | Proof (simulation only) |
|---|---|---|---|
| 1 (O-3) | A negotiation policy whose concessions can push a price below the floor is refused at activation and treated as no policy at use; policy lists are length-limited. No code path from a call activates a policy | `src/services/owner/negotiation_policy.ts` (`activateNegotiationPolicy`), `src/services/negotiation.ts` (`loadActivePolicy`), `src/domain/pricing/policy_schema.ts` (`POLICY_LIST_LIMITS`) | `tests/integration/services/negotiation_policy_activation.test.ts`, `tests/integration/services/negotiation_policy_gate.test.ts`, `tests/unit/pricing/policy_catalog_combinations.test.ts`, `tests/unit/pricing/policy_list_limits.test.ts`, `tests/regression/w1_floor_oracle.test.ts` |
| 2 (O-6) | `pnpm retention:purge` also erases inactive contacts, blanks old call data, closed old records and call numbers, and removes imported outage-spool records; dry run by default | `src/services/retention_age.ts`, `src/services/retention_age_plan.ts`, `src/cli/retention_purge.ts` | `tests/integration/services/retention_age.test.ts`, `tests/integration/cli/retention_purge_records.test.ts`, `tests/security/w1_purge_only_by_command.test.ts` |
| 3, 3b (O-6) | Calls over 20 from one stored number, or over 500 in total, in the rolling 24 hours before a call get code-spoken lines and no model *(superseded 2026-11-17, kept as written: calls with a withheld, missing or unreadable caller ID now count only in their own bucket, `limits.max_withheld_calls_per_day`, default 50; the count has no upper bound on start time, so concurrent calls no longer pass a cap together, except that a burst may be capped slightly early; the review registered CR-5 to CR-8, CR2-2, CR2-4 to CR2-7 and CR3-1 to CR3-4, section "2026-11-17")*; a cap check that fails for any reason except a database outage is treated as a capped call | `src/services/spend_caps.ts`, `src/receptionist/call_session.ts`, `src/receptionist/fallback_flow.ts` | `tests/unit/receptionist/w1_spend_caps.test.ts`, `tests/unit/receptionist/w1_spend_caps_entry.test.ts`, `tests/unit/config/w1_spend_cap_config.test.ts` |
| 3c | A database error that is not an outage, during the greeting, ends in the disclosure, an apology and capture to the spool file (reason `greeting_failed`) instead of a dropped call | `src/receptionist/call_session.ts` (`runTurn`, `recover`), `src/receptionist/fallback_flow.ts` | `tests/unit/receptionist/w1_greeting_failure.test.ts`, `tests/integration/http/w1_greeting_failure_http.test.ts` |
| 4 (O-8) | Two surviving-mutant gaps closed by tests only; no code changed | n/a | `tests/unit/receptionist/w1_caller_id_spool.test.ts` (N06), `tests/regression/w1_attribution_window.test.ts` (N11); mutant runs by the reviewer are in the session log |
| 5, 6 | `pnpm test:pg` (real-PostgreSQL runner), `pnpm db:grant-runtime` (grants and privilege checker for a non-owner runtime role), `DATABASE_MIGRATE` | `src/cli/run_pg_tests.ts`, `src/cli/db_grant_runtime.ts`, `src/db/runtime_role.ts`, `src/cli/open_database.ts` | PGlite tests `tests/integration/db/runtime_role_check.test.ts`, `runtime_role_bypass.test.ts`, `runtime_role_predefined_owner.test.ts`, `tests/integration/cli/db_grant_runtime.test.ts` (and `tests/unit/db/runtime_role.test.ts`, `tests/integration/cli/open_database_migrate.test.ts`) test the checker's and the command's logic against PGlite's catalog only; PGlite runs as a superuser that owns everything. Enforcement by PostgreSQL is **not proven**: `pnpm test:pg` BLOCKED, exit 3, 2026-11-13. Decisions D-018 (code beyond "documented"), D-020 (PGlite tests beside the BLOCKED proofs) in `knowledge/decisions.md` |
| 8 (wave close, D-021) | `--confirm` refuses while spool records are not imported; the purge erase re-checks activity inside its transaction and never changes a row newer than the cutoff; `call_data_expired` audit row for the call-data step; with `DATABASE_MIGRATE=off` a database whose tables or columns are behind the code is refused with one line (`pnpm db:migrate` as the owner); the end of a call spools on any error; the policy-activation service is importable only from the owner side and commands. Schema check limits (as written at wave 1; since wave 2 task 3b it also compares enum labels, `src/db/schema_check.ts`): tables and columns only (not enum values, constraints, indexes or triggers); a runtime role that lacks privileges on a table sees it as missing and gets the same message although the cure is re-running `pnpm db:grant-runtime`; with the database down at start the command does not start (as with migration on) and the printed error is the driver's, which names host and port | `src/cli/retention_purge.ts`, `src/services/retention.ts` (`eraseInactiveContact`), `src/services/retention_erase.ts`, `src/services/retention_age.ts`, `src/cli/open_database.ts`, `src/db/schema_check.ts`, `src/receptionist/call_session.ts` (`finish`), `src/services/owner/negotiation_policy.ts`, `scripts/check_import_boundaries.ts` (rule `owner-services-only`) | `tests/integration/cli/w1_purge_spool_gate.test.ts`, `tests/integration/services/w1_purge_activity_race.test.ts`, `tests/integration/cli/w1_schema_gate.test.ts`, `tests/unit/receptionist/w1_finalize_failure.test.ts`, `tests/security/w1_owner_policy_boundary.test.ts`; reviewed by the whole-wave reviewer and approved on scoped re-review; PGlite only, the real-PostgreSQL case is BLOCKED |

### Real-PostgreSQL proofs (tasks 5 and 6): run green on both computers' local clusters; never on a deployed server

*Added later on 2026-11-15 (D-045; overtakes the "no PostgreSQL server on this computer" sentences
below and elsewhere in this file, which are left as written).* Bobby said to install PostgreSQL on
this computer. `brew install postgresql@17` (17.11); a throwaway cluster under the git-ignored
`var/pg17` made with `initdb --auth=trust` (the local OS user is its only login; no password
exists; no agent created a role), started with `pg_ctl` on loopback port 54329 with no Unix
socket, not registered as a service, stopped after the run. Command and result at `bf18418`:
`PG_TEST_ADMIN_URL=postgres://<os user>@127.0.0.1:54329/postgres pnpm test:pg` printed
`test:pg: PostgreSQL 17 reachable; running tests/postgres`, `Test Files  9 passed (9)`,
`Tests  46 passed (46)`, exit 0. Layer: the proofs pass on a local PostgreSQL 17; this is not a
claim about a deployed server, a managed service or a non-superuser test login. While the cluster
runs, any process on this computer can connect to it as a superuser without a password; it holds
test data only and is to stay stopped when not in use.

*Added 2026-11-15.* **Where and when:** on the second computer, on 2026-11-14, `pnpm test:pg`
exited 0 against a throwaway PostgreSQL 17 cluster (loopback only, trust authentication for the
local OS user, no password; decision D-023): 46 proofs in 9 files passed (session log
`docs/sessions/2026-11-14-resume-wave2-close-full-review.md`, "Baseline" and third progress entry).
Its record also says the run was repeated after the r2-money-leads merge. **On this computer there
is no PostgreSQL server** (`psql`, `pg_ctl` and `postgres` are not installed) and `pnpm test:pg` has
never run; it still prints the BLOCKED line below here. The code at the merged head `177390c` is
the second computer's code at `10940bd` (the first computer's commits since `35252fc` change
documents only), so its run is the relevant one; nothing was re-run after the merge itself. D-023 keeps D-020's rule: an embedded-database
test is never cited as proof that PostgreSQL enforces anything, and one cluster's green run on one
day is not a deployment claim. The paragraphs below are the first computer's record, kept as written
(their "never executed by anyone" is true of this computer only).

`pnpm test:pg` was run on 2026-11-13 with no `PG_TEST_ADMIN_URL` (no PostgreSQL server and no
`psql` on this machine; the Docker command-line tool is present and its daemon was not
running). Output, from the session log:

```
test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.
 ELIFECYCLE  Command failed with exit code 3.
```

Stated plainly: the two-connection booking race (F1, F2; `tests/postgres/booking_race.pgtest.ts`)
and the runtime-role proofs (`tests/postgres/runtime_role*.pgtest.ts`) have never been
executed by anyone. The PGlite tests above do not show that PostgreSQL enforces the grants.
The login behind `PG_TEST_ADMIN_URL` must be a superuser (`tests/postgres/runtime_role.pgtest.ts`
alters a role to superuser to prove the refusal) on PostgreSQL 15 or later. The gate
(`pnpm check`) does not run `tests/postgres/`. Driver errors from the test pools can name the
host and port (never the password). The checker was widened during review and is final for this
wave; `docs/database_roles.md` lists what it refuses and what it does not check. The runtime role
keeps `UPDATE` on `negotiation_policies`, so a compromised runtime process could activate or
approve a policy directly; only the use-time gate in `loadActivePolicy` still applies
(`docs/database_roles.md`, "Accepted limits").

Limits of the runtime-role work (`docs/database_roles.md`, "Not checked" and "Accepted limits"):

- *Superseded 2026-11-13, wave 2 (kept as written):* "The append-only triggers are not `ENABLE
  ALWAYS` yet; that is planned for the next migration (wave 2, 0004). Until then a session in
  `session_replication_role = replica` skips them, and the checker's refusal of a role that can
  set that parameter stands in for it." *Current:* migration 0005 (not 0004) runs `ENABLE ALWAYS
  TRIGGER` on all four append-only triggers
  (`src/db/migrations/0005_call_cap_index_and_always_triggers.sql`), and the checker requires
  state `A` and the right function (`docs/database_roles.md`). Tested on PGlite only: UPDATE,
  DELETE and TRUNCATE of the audit tables are refused there, in replica mode too
  (`tests/integration/db/migration_0005.test.ts`). The real-PostgreSQL case
  (`tests/postgres/runtime_role_trigger_shape.pgtest.ts`) has never run on this computer; it is one
  of the 9 files that passed on the second computer's PostgreSQL 17 cluster on 2026-11-14 (D-023).
- Nothing at process start checks that the running session really is the runtime role. A
  process that logs in as a stronger role and switches with `SET ROLE` can switch back. A
  start-up check is planned for the deployment work (K2).
- For built-in (predefined) roles, and the bootstrap superuser, the checker's ownership test
  reads relations, routines, types and schemas only (`src/db/runtime_role_check.ts`, the
  oid below 16384 branch), because those roles have no `pg_shdepend` rows.
- The real connection helper of `pnpm db:grant-runtime` (`connectGrantClient`,
  `src/db/runtime_role.ts`) has never run against a server; the command's tests inject a
  fake client.
- The check runs only when the command runs; later grant or membership changes are not seen.

### Accepted limits and open items from wave 1

1. **Age purge, activity-check race (task 2). Superseded by Task 8 (D-021); original text kept.**
   *Original:* `pnpm retention:purge --confirm` reads which contacts are active and then erases; a
   call that arrives between that read and the erase can lose that call's new lead. No guard exists
   inside the erase transaction yet (`src/services/retention_age.ts`, `purgeExpiredPersonalData`;
   `src/services/retention_age_plan.ts`). Operator rule: run the dry run first, and run `--confirm`
   when the line is quiet. *Replaced by:* the age erase re-checks activity inside its own
   transaction after locking the contact and never changes a row newer than the cutoff
   (`src/services/retention.ts` `eraseInactiveContact`, `src/services/retention_erase.ts`); a
   contact that became active is kept and reported as "contacts that became active during the
   run". Running `--confirm` when the line is quiet is now a recommendation, not the control.
   **Still not covered:** this is verified by ordering on single-connection PGlite and by reasoning
   about PostgreSQL read-committed; it has never been executed with real concurrent connections. A
   contact write that read the contact before an erase committed can put details back on an erased
   contact (`src/services/contacts.ts` `writeCallerDetails` has no `deleted_at IS NULL`
   condition); this applies to `pnpm contact:delete` too and is to be fixed with contact identity
   in wave 3.
2. **`--confirm` refuses while spool records are not imported (Task 8).** Before any data
   write (pending migrations are applied first unless `DATABASE_MIGRATE=off`),
   `pnpm retention:purge --confirm` reads the spool and exits 1 with no data changed when records
   have not been imported or when lines are unreadable; the dry run prints a warning instead
   (`src/cli/retention_purge.ts`). An unset `SPOOL_DIR` means `var/spool` (`main` always builds the
   spool from it). Run `pnpm spool:replay` first. A record that can never be imported blocks
   `--confirm` until a person deals with it. Nothing checks that `SPOOL_DIR` is the directory the
   brain writes to, and on an empty or missing directory the check passes: run the purge with the
   brain's `SPOOL_DIR`. Spool records never imported are otherwise kept
   until `pnpm spool:replay` imports them; the purge counts them and prints their age. Both retention periods (`transcript_days` 90,
   `record_days` 730) are placeholders until Q-19 is answered. The purge runs only when a
   person runs it; nothing schedules it.
3. **Call caps (tasks 3, 3b).**
   - *Superseded 2026-11-17 (kept as written):* "The caps are soft under concurrency: calls that
     start at the same moment can each pass the check (`src/services/spend_caps.ts`,
     `checkSpendCaps`)." *Current:* a call counts every stored row of its bucket in the rolling 24
     hours before its start, whatever the row's start time (review CR-1, CR-2, closed; lane E,
     merged as `4f230ff`). On real PostgreSQL as the runtime role, 120 rounds of 30 concurrent calls
     with a limit of 3 never put more than 3 on the model path, and 180 more rounds with identical
     and skewed start times never exceeded 2 (the reviewer's runs, `stages/07_review/output/2026-11-16-w2-r3-caps-and-scope-review.md`,
     round 2 re-review; the proving command in the lane is `pnpm test:pg`, 17 files, 87 proofs, all
     passing at `b61773a`). A burst of simultaneous calls can be capped slightly below the limit
     (CR-8: it fails closed, the calls are answered). Local PostgreSQL 17 on one computer only: how
     often the old race happened under real pool and network timing is not known.
   - *Superseded 2026-11-13, wave 2 task 13b (kept as written):* "Simulated and seeded call rows
     count toward the caps: the query does not filter on `is_simulated` or `is_seeded`."
     *Current:* rows with `calls.is_simulated = true` are not counted (`src/services/spend_caps.ts`,
     `checkSpendCaps`, the `eq(calls.isSimulated, false)` condition; the column is NOT NULL).
     The HTTP start path forces `false` (`src/http/brain/live_calls.ts` line 168); replay writes
     `true` only for a record a simulated session wrote (`importRecord`); the simulator and chat
     write `true` (`src/simulator/runner.ts` line 201, `src/cli/chat.ts` line 235). Seeded rows are
     not filtered by a separate condition.
   - *Superseded 2026-11-13, wave 2 (kept as written):* "The cap query has no supporting index."
     *Current:* migration 0005 adds `calls_started_at_idx` and `calls_from_e164_started_at_idx`
     (`src/db/schema.ts` lines 146 and 147). The composite one is not used by today's query
     (harmless).
   - *Superseded 2026-11-17 (kept as written):* "A withheld caller ID is never counted toward the
     per-number cap; such calls count only toward the daily total. *Added 2026-11-15 (security
     review SEC-2, still true on this branch):* about 500 withheld calls in 24 hours put every
     caller on the scripted fallback. Ruled (D-030), **not yet on this branch**: a separate daily
     bucket for withheld calls (`limits.max_withheld_calls_per_day`) and one owner task the first
     time a cap trips." *Current:* three caps. The per-number cap (default 20) and the shared daily
     cap (default 500) count calls that have a stored caller ID; calls with a withheld, missing or
     unreadable caller ID count only in their own bucket, `limits.max_withheld_calls_per_day`
     (default 50). The stored value decides the bucket, for the call and for the stored rows alike
     (CR-4). The first time a cap trips in a rolling 24 hours, one owner task is written for that
     cap (kind `follow_up`; the three exact titles are in the 2026-11-17 section); a capped call is
     still answered and its details are kept. Pinned by D-030 as a known limit, unchanged: 20 calls
     spoofing one customer's number lock that customer out of the model for 24 hours (SEC-3).
     Tested in simulation and on a local PostgreSQL 17 server only; no real call has been capped.
   - *Superseded 2026-11-13, wave 2 task 13b (kept as written):* the owner-facing summary labelled
     a capped call "model failure: spend_cap". *Current:* the label is "call limit reached" or
     "call limit could not be checked" (`src/receptionist/finalize.ts`, `CAP_LABELS` and
     `capLabel`).
   - A caller ID that is not strict E.164 is stored as null (`src/services/caller_id.ts`). *Superseded
     2026-11-17 (kept as written):* "so that call counts only toward the daily total." *Current:* it
     counts in the withheld bucket only (see above).
   - A cap check that fails for a reason other than a database outage is treated as a capped
     call (audit `spend_cap_check_failed`, error class only) so the call is never dropped
     (`src/receptionist/call_session.ts`, `src/receptionist/fallback_flow.ts`; decision D-019 in
     `knowledge/decisions.md`).
   - There is still no token budget, spend alarm or provider-side limit. Model requests per call
     are capped at 120 and tool executions at 200; no daily bound on model requests is claimed.
4. **Greeting failures (task 3c; decision D-019 in `knowledge/decisions.md`).**
   - After such a failure the stored call row, if one was created, stays open (`ended_at`
     empty) until `pnpm spool:replay` is run by hand. Its disclosure timestamp can be empty
     although the disclosure was spoken; replay does not set it, and replay does not import the
     spooled transcript when the call already has turn rows (`src/services/spool_replay.ts`).
     *Superseded 2026-11-17 (kept as written), for the last clause:* replay now files a record's
     turns by the id each carries, so a call that already has turn rows gets the turns it lacks
     (the turn identity rule, section "2026-11-17: the call path rebuilt"; `src/services/spool_turns.ts`).
     Still true: the disclosure timestamp is not set by replay.
   - *Superseded 2026-11-13, wave 2 task 13b (kept as written):* the replay's task text said
     "Captured during an outage (greeting_failed)". *Current:* "outage" is used only for the
     reason `database_unavailable`; `greeting_failed` and `finalize_failed` have their own wording,
     and the title for a non-outage reason is "Callback (recovered call)"
     (`src/services/spool_replay.ts`, `whatHappened` and the `upsertTaskForCall` call).
   - **Still open:** a database error that is not an outage on a turn after the greeting is not
     caught (`src/receptionist/call_session.ts`, `recover`). Two cases (`src/http/brain/ndjson.ts`,
     `src/http/brain/errors.ts`): if the error comes before the turn's first event, `ndjsonStream`
     rethrows and the route answers HTTP 500 `{"code":"internal_error"}`; if output was already
     produced, the stream ends with a `{"type":"error","code":"internal_error"}` line. In both the
     session stays live and no spoken reply or fallback follows. The end-of-call follow-up task covers a
     caller who said something substantive (`src/receptionist/finalize.ts`). Mid-call turns are
     unchanged by Task 8. The end of the call is now covered: any error there spools the call
     (reason `finalize_failed`; an outage keeps `database_unavailable`) and `end()` resolves (unless the spool write itself fails; see the runbook, section 7)
     (`src/receptionist/call_session.ts`, `finish`). Replay of such a record attaches to the same
     call and can leave one extra callback task (Task 8 review). *Superseded 2026-11-17 (kept as
     written), for "unless the spool write itself fails":* `end()` now always resolves; a failed
     spool write is logged (`spool_write_failed`) and the capture is kept in memory and retried
     (the end of a call, section "2026-11-17: the call path rebuilt"). Tested in simulation only.
   - *Superseded 2026-11-13, wave 2 task 13b (kept as written):* "When a driver sends caller input
     before the greeting and the greeting fails (or the database is down), that first input is not
     kept and is not screened for an emergency." *Current:* the input is kept and screened
     (`src/receptionist/call_session.ts`, `recover`; `src/receptionist/caller_input.ts`, Parts D
     and M). The HTTP brain always greets first.
5. **Caller ID that is not strict E.164 (task 4).** A caller ID with spaces or other formatting
   is discarded, not normalised (`src/services/caller_id.ts`, `normalizeCallerId`); with the
   database down and a caller who gives a name and hangs up, the spool record has no number.
   Normalising belongs in the transport adapter (K2).
6. **Negotiation policy drift (task 1), needed before D-017 goes live.** A drifted or invalid
   policy turns negotiation off for every product and raises no owner task; the only
   owner-visible signal is an audit row per offer (`negotiation_policy_invalid`), while the
   spoken line still says the offer will be passed to the owner (`src/services/negotiation.ts`,
   `loadActivePolicy`). An owner task on drift must exist before negotiation is switched on (K2).
   Negotiation is not live.

### Deferred from the whole-wave review: open, each with its owner

- *Closed 2026-11-13, wave 2 task 13b (kept as written):* "Replayed calls that were never stored
  before the failure are dated at replay time, so a replayed backlog counts toward the day's caps
  and restarts the retention clock." *Current:* replay dates a created call at the record's own
  `recorded_at`; a record with a missing, unparseable or future time is dated at replay time and
  audited `spool_replay_undated` (`src/services/spool_replay.ts`, `recordedAt` and
  `importRecord`). A call whose row already exists keeps its start.
- The spool file rewrite can race a brain appending at the same moment across processes
  (`src/adapters/spool/file_spool.ts`). Must be closed before any live call. Owner: K2.
  *Reworded 2026-11-15:* narrowed, not closed. Since `df69d1f` (task 13b, part P) the rewrite removes
  only lines the last read saw and keeps later appends, but the file's own comment still says a
  window of microseconds between the check and the rename remains. The task 13b re-review found
  more (R13B-1, R13B-2, R13B-7, R13B-8; see "Findings from the 2026-11-14 reviews"); D-024 rules on
  them for task 13c, which is not on this branch. *Superseded 2026-11-17 (kept as written):* task
  13c is on this branch (`b8ac220`): a rewrite takes a lock that is broken only for a holder proven
  dead, appends never wait on it, a held file's tail is read by replay, and R13B-2 and R13B-7 are
  closed in simulation and on a local PostgreSQL 17 server (section "2026-11-17: the call path
  rebuilt"). What stays open is listed there (two brain processes on one spool directory; one
  hung write blocking all spool writes).
- The disclosure timestamp is not set by replay (`src/services/spool_replay.ts` has no
  `recordDisclosure`). Owner: K2, with Q-21.
- There is no safe minimum for the retention periods (`src/config/business.ts`: any positive
  number is accepted). Owner: with Q-19.
- The dry run of `pnpm retention:purge` applies pending migrations before it reports (schema
  only, no data), unless `DATABASE_MIGRATE=off`. Owner: next change to the purge command.
- Activation of a negotiation policy accepts a blank `approved_by` and audits no actor id, and
  two activations at once end in a database error (`src/services/owner/negotiation_policy.ts`).
  Owner: K2, before negotiation is live.

## 2026-11-13, wave 2 (the confirmation protocol)

Branch `k1/kernel`, code last changed at `df69d1f` when this section was written (2026-11-13, first
computer; the second computer's later code is in the 2026-11-15 sections). Everything here is at most **tested in
simulation**: an in-process database (PGlite) and a scripted model. Source: the build ledger
`.superpowers/sdd/2026-11-13-k1-w2-protocol/progress.md` (git-ignored through its own `.gitignore`: it exists
on the first computer only and is not in a clone or on the second computer) and the session log; each entry below was
re-read against the code named in it. Wave 2 replaced the model's "confirm" tool with code: the
server speaks the read-back, a reply check or the keypad decides, and one action is pending at a
time. *As written 2026-11-13 (superseded):* "All of wave 2's tasks are complete and task 13b's last
fix round was re-reviewed and approved (session log, "Task 13b complete"). The whole-wave triage
review and the wave verdict were still running or unrecorded when this section was written, so wave
2 is not recorded as closed." *Current, 2026-11-15:* the verdicts are in and **wave 2 is not closed
(D-022)**. The second computer's re-review of task 13b's last fix round is **NOT APPROVED** (2 High,
4 Medium, 3 Low; `stages/07_review/output/2026-11-14-w2-t13b-rereview.md`); the whole-wave review is
**NOT READY TO CLOSE**: the protocol is safe but not live, because a proposal made after `/end` can
stay pending for good (W2-1, High; `2026-11-14-w2-whole-wave-review.md`). The wave closes after task
13c (outage path) and task 15 (end of a call) are implemented, reviewed and gate-green; neither is
on this branch. *Updated 2026-11-17:* both are on this branch (`b8ac220`), reviewed five times and
approved with fixes; the wave is still open while HR-1 (High) is open (section "2026-11-17: the call
path rebuilt"). "Fit for a real caller" is not claimed anywhere here. Section "Findings from the
2026-11-14 reviews" lists what is open.

**What was and was not run.**
- The coordinator ran the gate at `df69d1f` (session log, "Task 13b fix round 2"): `pnpm check`
  exit 0, 3,490 tests in 226 files; `pnpm sim:all` exit 0, 65 passed (65 files under
  `tests/e2e/fixtures/*.yaml`). An independent runner on a fresh clone at `df69d1f` reported the same
  two results and `pnpm test:pg` exit 3 (session log, "Fresh-clone gate"). Simulation only: no real
  language model, no real call, no real PostgreSQL server, no deployment.
- *As written 2026-11-13; true of the first computer only (see "Real-PostgreSQL proofs": the second
  computer ran them green on 2026-11-14, 46 proofs in 9 files, D-023):* the real-PostgreSQL proofs
  are BLOCKED and have never been executed. `pnpm test:pg` was run again
  while writing this section (2026-11-13) with no `PG_TEST_ADMIN_URL`: `test:pg BLOCKED:
  PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.`, exit 3 (`src/cli/run_pg_tests.ts`).
  `pnpm check` never runs them. The files under `tests/postgres/` and what each would prove:
  - `action_commit_race.pgtest.ts` (wave 2, task 6): two server sessions confirm one action at once;
    the second waits on the call lock and is `already_resolved`; the commit runs once.
  - `settle_once.pgtest.ts` (wave 2, task 13): two end paths settle one call at once; exactly one
    unverified contact, one store audit, one review task and one follow-up task.
  - `booking_race.pgtest.ts` (wave 1): two connections racing for one slot (F1, F2).
  - `runtime_role.pgtest.ts`, `runtime_role_bypass.pgtest.ts`, `runtime_role_bypass_g_to_m.pgtest.ts`,
    `runtime_role_predefined_owner.pgtest.ts`, `runtime_role_trigger_shape.pgtest.ts` (wave 1): the
    runtime-role grants, the privilege checker's refusals and the append-only trigger shape, as real
    PostgreSQL cases.
  - `w1_schema_gate.pgtest.ts` (wave 1): the schema gate does not refuse a correctly migrated
    database when it reads the catalog as the runtime role.
  - `support.ts` and `runtime_role_bypass_support.ts` are helpers, not proofs.
- The migrations' behaviour on PostgreSQL (`ADD VALUE` inside the migrator's single transaction in
  0004; the locks 0005 takes) is from PostgreSQL's documented rules, not observed; PGlite ran both.

**The agreement rule (task 7; `src/domain/confirmation/reply.ts`).** A whole reply that is one of 13
plain agreements commits without the judge (`PLAIN_AGREED`). Any other reply goes to the judge model,
and a judged "agreed" stands only when `isHedgedAgreement` says no (line 211): no "?" anywhere, not
empty, at most 12 words, and every word on `AGREEMENT_WORDS` (63 words, line 65), with three
positional rules: "to" and "for" count only before "me", "us" or "you", "i" only before "agree" or
"agreed" (`ONLY_BEFORE`), and "correct" before that/this/it/me/us/you, "is" before that/this/it and
"do" before "you" are hedged (`HEDGED_BEFORE`). Anything else is asked once more and, after
`limits.unclear_replies_before_keypad` unclear replies, goes to the keypad.
- Cost: true agreements that name anything are asked again ("I'm happy with that", "That is it",
  "Yes, cancel it", "Yes, please send the hold request."). "mm-hmm" and "uh-huh" never commit by
  voice. A plain "yes" at the re-ask commits.
- Residue no word rule can catch (each also needs the judge to answer "agreed" wrongly): sarcasm
  ("Yeah, right"); a misheard digit that lands on a list word ("then", "fine", "great", "you"); "Thank
  you" or "That's all" said as a closing; a question whose "?" was lost and that is not inverted
  ("Okay with you", "Sounds good to you"). Never measured against a real model.

**The judge model (tasks 7, 10; `src/adapters/reply_judge/anthropic.ts`, `src/receptionist/reply_check.ts`).**
One request per judgement, no SDK retries, `max_tokens` 5, and a session-side timer
(`REPLY_JUDGE_TIMEOUT_MS`, default 1500 ms) that the session races itself; a failure of any kind makes
the reply "unclear, failed" and sends the caller to the keypad. The request sends `temperature: 0`
(line 145; the installed SDK's types do not list it). *Added 2026-11-15 (core review CORE-1, rated
Critical):* the conversation model's adapter sends `temperature` as well (`src/receptionist/dialogue_loop.ts`
line 99 sets it; `src/adapters/llm/anthropic.ts` lines 105 to 107 pass it on), and the provider's
current reference is documented to refuse it, so a real call could fail on its first model request.
Ruled (D-025), **not yet on this branch**: no sampling parameter is sent by either adapter, and only
a clean stop (`end_turn`, `tool_use`) is acted on; the task branch with that fix was never pushed
from the second computer. Not verified against the live API either way. It has never been sent to the real model; if the
model rejects it, every judgement fails and every non-plain reply goes to the keypad, and the
`reply_checked` audit's `failure_kind` (`timeout`, `aborted`, `provider_error`, `bad_answer`) would be
the signal. A judge request counts toward `limits.max_model_calls_per_call`. At that cap a plain
"yes" or "no" to a prompt that was reported heard is still honoured (the plain lists need no model
call); a non-plain reply at the cap fails closed to the keypad (`via: cap_reached`,
`src/receptionist/reply_check.ts` line 112).

*Superseded 2026-11-17 (kept as written), for "`max_tokens` 5", "sends `temperature: 0`" and "D-025 not yet on this branch":*
*Current:* neither model adapter sends any sampling parameter, and the judge's `max_tokens` is 1,024
(`REPLY_JUDGE_MAX_TOKENS`). The judge answers through a closed one-key schema and anything else is
"cannot tell"; only a clean stop counts (D-025 as rebuilt in lane A, D-054; the review is
`stages/07_review/output/2026-11-16-model-edge-review.md`; recorded run at `9f44e06`, see the CORE-1
row). The session-side timer (`REPLY_JUDGE_TIMEOUT_MS`, 1500 ms) is unchanged. **Still true:** the
judge has never been sent to a real model; tested in simulation against a local fake of the provider.

**Read-back fragments (task 4; `guardReadBackFragments`, `src/tools/public/common.ts` line 245).** A
name or address the model supplies is checked for shape (at most 6 words and 80 characters for a name,
16 and 160 for an address; letters, spaces and a few marks; periods only after a single letter or a
listed abbreviation; a name's comma only before Jr or Sr) and then passes the frozen spoken-claims
guard with an empty ledger. A bare number that is the leading digits of the fragment with no price
parsed from it is exempt (a street number). A blocked fragment is left for the team and its value is
in no audit row or task. Probed against the code at HEAD: still accepted and read back are "12 Maple
Road, 500 off", "12 Maple Road, 999", "12 Maple Road, 300k", "300each Maple Road", "12 Maple Road, paid
in full", "12 Maple Road, no deposit needed" and "1/2 off Maple Road" (run-together price words after
a leading number, bare numbers and unlisted commercial phrases). Still refused although ordinary: a
name such as "Lt. Ann Lee" and names over six words. No further filtering in K1; the truth pass
measures what is left with a real model.

**The one-sentence look-ahead (task 5; `src/receptionist/lookahead.ts`).** Only the one sentence held
back just before a tool call is dropped. With "X is done. Let me do it." followed by a tool call, "X is
done." is still spoken.

**`/spoken` reports (tasks 8, 9; `src/http/brain/app.ts` header, `src/receptionist/spoken_report.ts`,
`src/http/brain/embedded_report.ts`).** A report is a word-prefix of what the brain emitted for that
turn, may never cover more words than the turn's last accepted report, and is applied whole or not at
all (one transaction). It must be sent before the next input, or ride inside it as `spoken`; one that
arrives after the next input still updates its turn but can no longer make that read-back the awaited
one. A refused or failing embedded report is dropped, audited `spoken_report_refused` with its code
only, and the input still runs. A transport that never reports means nothing commits by voice or
keypad; after `limits.unheard_prompts_before_close` code prompts in a row that were never reported
heard, the read-back is closed `expired` and settled by the mid-call rule below
(`src/receptionist/confirmation_flow.ts`, `noteNeverHeard`).

**Keypad (task 12; `decisiveDigit`, `src/receptionist/keypad_flow.ts` line 25).** Only an entry that is
exactly "1" or "2", optionally followed by "#" characters (after trimming ASCII whitespace, at most 32
characters), acts, and only on the read-back that is awaited. "a1" or "11" does not. A card number typed
across several keypad entries is not detected, and a piece that is exactly 1 or 2 while a read-back is
awaited cannot be told apart from a confirmation key (open finding O-1; wave 4).

**Unfinished requests and details (task 13; `src/services/action_settle.ts`, `settle_details.ts`).**
Every end path runs the same settling in one transaction under the call lock; nothing commits at an
end. Every proposed action is closed `expired`; one follow-up task names every tool whose latest action
did not finish; the latest caller-details action is stored unverified once with a review task, or, if
the caller rejected it, not stored and a rejected-details task is raised. Details are never stored in
the middle of a call: a lapse, a never-heard prompt or a commit refused as expired raises the review
task at once and says nothing was stored; the decision is made at the end.

| Ending | What happens | Code |
|---|---|---|
| Call ends normally | Settling as above | `src/receptionist/finalize.ts` line 88 |
| Session lost, `/end` arrives | The same settling, then the call is ended with a summary marked `session_lost` | `src/http/brain/session_lost.ts`, `endWithoutSession` |
| Brain restarts, no `/end` | At start-up the same settling runs for every open call with a proposed action; the call stays open for a later `/end` | `src/http/brain/app.ts` line 387, `closeOrphanedActions` |
| Idle sweep | Live sessions idle for `idle_session_ms` (15 minutes by default) are ended with reason `provider_failure`; open calls with no session here and idle as long are settled as at start-up | `src/http/brain/live_calls.ts`, `sweepIdle` |

Recorded gaps:
- A call that is never ended after a mid-call close keeps the details only in the call record and the
  review task; no contact is written.
- An open call with no proposed action is not seen by the orphan pass (the query joins proposed
  actions).
- A second brain process on the same database closes the first one's read-backs at its start-up and
  at every sweep after its idle time (`closeOrphans(services, [])`); one brain per database is assumed
  (`src/http/brain/app.ts` header).
- A failure that repeats every time repeats on every input and every sweep: the close is rolled back
  with the failed task write, so the same attempt is made again.
- A commit refused as expired is closed inside `action_commit.ts` and settled in a second
  transaction (`settleIfRefusedLapsed`, `src/receptionist/confirmation_flow.ts`); a crash between the
  two, on a call that is never ended, leaves that request without its task.
- A spoken "no" over a read-back that was not reported heard goes to the model and is not recorded as
  a rejection (the reply check acts only on the awaited, heard read-back, `awaitedAction`); the
  details can then be stored unverified at the end.
- *Updated 2026-11-17 (call path, `b8ac220`; the captured-digits rule in the call path section):* an
  unverified save never replaces a confirmed phone, raw or E.164, and a confirmed phone is never
  withdrawn; an unverified one proven to be card digits always is. The next bullet is the
  2026-11-13 reading, kept as written.
- An unverified phone value is never written over a contact that already has a verified number or any
  raw number, nor when it would take a number away from another contact; the value stays in the call
  record and the review task says some details were not stored, and the phone duplicate hint is not
  raised in that case (`settle_details.ts`, `keepsPhone` and the `planPhone` check).
- An unverified stated number can still be replaced by a newer unverified one (ruling V).

**Task 13b (carried in from wave 1; `src/receptionist/caller_input.ts`, `src/receptionist/finalize.ts`,
`src/services/spool_replay.ts`, `src/adapters/spool/file_spool.ts`).** *Not approved on re-review
(2026-11-14, second computer; see "Findings from the 2026-11-14 reviews"). The next sentence is the
first computer's 2026-11-13 reading of what was built and tested, kept as written.* Closed, each
with a test in simulation: the capped-call label; "outage" wording; the first input kept and screened after a failed
greeting; simulated rows out of the caps; error class names in logs. New behaviour: every spool
attempt for a call carries one `spool_id` and the last valid record per id wins; a record may carry
`urgent` and `simulated` flags; replay raises the urgent task, dates a call at its record, closes
unfinished actions and refuses a real record that meets a simulated row; the emergency check runs
before any database access in a turn; a keyed all-digit emergency number of three or more digits
(for example 911, with or without "#") triggers the emergency path. Gaps still open:
- Replay appends spooled turns only when the call has none stored; words kept during an outage are
  not merged into a call that already has stored turns, so an emergency turn captured after the
  greeting can be in the spool file and not in the stored transcript (`importRecord`; K2).
  *Superseded 2026-11-17 (kept as written; R13B-3 closed):* replay merges a record's turns into a
  call that already has turns, by turn id (section "2026-11-17: the call path rebuilt").
- `src/services/calls.ts` and `src/db/schema.ts` are 422 lines each, over the review threshold
  (see L-09 for the current sizes).
- The whole-wave review's deferred list (lexicon loader and one- or two-digit entries, concurrent
  replays, a stalled database delaying the script, the fallback capture taking a redaction marker as
  a name, a limit reached with the database down) is not re-verified here; it is in the ledger (first computer only, see above).

**Carried, still open.** Wave 3 (contact identity): `writeCallerDetails` updates a contact with no
`deleted_at IS NULL` condition, and `phoneRaw` has no verified marker (*2026-11-17: the marker
exists since migration `0006`, `contacts.phone_raw_verified_at`; see the call path section*). Wave 4: the digit-run rule (card
numbers across keypad entries, and a card typed straight after "911"), the reply check must see the
caller's words before masking (for example "Yes, 4521" masked to symbols reads as a plain "yes"),
bracket look-alikes in the judge's input beyond the six listed. Wave 5 (the truth pass): measure the
agreement rule's re-asks, "mm-hmm", the judge's `temperature` setting, the fragment residue and
`reply_judge_calls`. K2: the spool rewrite race across processes, more than one brain process, the
orphan pass ending abandoned calls, activation hardening and the policy drift task before negotiation
goes live (D-017). Negotiation is not live. Plan T-10 (wave 1) counts reply-check requests toward
`max_model_calls_per_call`; wave 6 restates it to name both request kinds. *Updated 2026-11-17:*
of the items in this paragraph, `phoneRaw` having no verified marker is answered by migration `0006`
(`contacts.phone_raw_verified_at`), and the spool rewrite race across processes is answered by the
rewrite lock (section "2026-11-17: the call path rebuilt"); more than one brain process stays open.

## 2026-11-15: money, lead and test changes merged from the second computer

Code on this branch from the second computer's tasks `r2-money-leads` (decisions D-026 and D-031;
approved after two review rounds, `stages/07_review/output/2026-11-14-r2-money-leads-review.md`) and
`timing`. Tested in simulation (PGlite and a scripted model) like everything else; not run against a
real model or call. Source and tests are named so each statement can be checked.
- **One money limit before the database.** An amount in minor units and a quantity are each capped at
  2,147,483,647, what the 32-bit columns hold (`MAX_AMOUNT_MINOR_UNITS`, `MAX_QUANTITY`,
  `src/domain/pricing/money_math.ts` lines 15 and 16). A quote refuses a larger quantity
  (`invalid_quantity`) or any larger amount, fee, tax or total (`amount_overflow`)
  (`src/domain/pricing/quote.ts`); the offer evaluator escalates an offer or line total over the
  limit as `amount_overflow`; the policy schema, the business configuration and the simulator's
  fixture schema share the same limit (`src/domain/pricing/policy_schema.ts`, `src/config/business.ts`,
  `src/simulator/fixture_schema.ts`). Tests: `tests/unit/pricing/r2_money_limits.test.ts`,
  `r2_policy_money_limits.test.ts`, `tests/integration/tools/r2_money_limit_tools.test.ts`.
- **An over-limit offer is refused before any negotiation write and still reaches the owner.**
  `evaluate_offer` answers `amount_over_limit`; no negotiation or product-request row is written; the
  owner gets an `offer_review` task titled "Offer over the limit: <sku>" (one per call and product,
  separate from the "Offer review" task of a pending agreement, which it never overwrites) and an audit
  row `negotiation_offer_over_limit` (`src/services/negotiation.ts`, `recordOverLimitOffer`;
  `tests/integration/tools/r2_over_limit_task.test.ts`). Residue from the review: repeated over-limit
  offers each add an audit row and rewrite the same task.
- **Fees carry a currency; a configuration that cannot price is refused at load.** Every fee has a
  currency and applies to `order` or `unit`; a fee's amount is within the money limit; every fee is in
  `locale.currency`, or, when that is unset, in the first fee's currency; `tax.mode: added` needs
  `rate_bps`. Each of those is refused at load with the offending path
  (`src/config/business.ts`). A quote never mixes currencies: a fee in another currency than the
  product is `currency_mismatch` and the catalog reports `pricing_misconfigured`
  (`src/domain/pricing/quote.ts`, `src/services/catalog.ts`). An unknown total is never spoken as
  zero (`src/domain/pricing/speech.ts`). Tests: `tests/unit/config/r2_pricing_config.test.ts`,
  `tests/unit/pricing/r2_fee_currency.test.ts`, `r2_unknown_not_zero.test.ts`,
  `tests/integration/tools/r2_offer_list_fee_currency_tools.test.ts`.
- **Never above list.** An offer above the list price is accepted at the list price, with reason
  `offer_above_list`; the negotiation event keeps the caller's real offer
  (`src/domain/pricing/evaluate_offer.ts`; `tests/unit/pricing/r2_offer_above_list.test.ts`).
- **Qualification comes from the stored lead; no status skips a guard.** A construction lead enters
  `qualified` only when the stored lead has both location and timing, for every actor including the
  owner (there is no owner override in this phase), and for back-edges; other statuses and other lead
  kinds are unguarded (`src/domain/lead/qualify.ts`, `missingToEnterLeadStatus`). A lead moves only along
  permitted single edges with each edge's guard checked (`src/services/lead_status.ts`,
  `advanceLeadInTx`). A refused move writes nothing, audits `lead_transition_refused` and opens an owner
  task "Inquiry details missing" (`follow_up`); a booking the caller agreed to still commits
  (`src/services/booking.ts` line 228, `src/services/intake.ts` line 162). Tests:
  `tests/integration/services/r2_lead_qualification.test.ts`, `r2_lead_guard_paths.test.ts`,
  `r2_lead_guard_booking.test.ts`. Known residue from the review: a lead already stored as
  `qualified` without details (from before this change, or blanked by retention) can still move
  forward, and details are added only through `create_lead` on the same call.
- **Tests do not depend on machine speed or on a branch being taken.** `allowOnly: false` in
  `vitest.config.ts` and `vitest.pg.config.ts` makes a committed `.only` fail the run. Assertions that
  a data-dependent `if` could skip were rewritten with helpers that assert the discriminant first
  (`tests/support/narrow.ts`, commit `56b5aff`). Wall-clock bounds, real-deadline races and sleeps used
  as barriers were replaced by ordering, gates, fake timers and outcome assertions
  (`tests/support/until.ts`, commit `4be8585`); the two Anthropic contract tests were left for a later
  pass by that commit. A test that was green because it could not fail is still possible elsewhere:
  this is a convention, not a proof (no coverage tool, HYG-6).

## 2026-11-17: the stranded wave 2 work rebuilt on this computer (model edge, database edge, import-boundary check, call caps)

Written 2026-11-17 on `k1/kernel`. D-053 brought forward the rebuild of the work whose task
branches never reached the remote. Four lanes were built test first on local branches named
`rebuild/*`, each reviewed by an agent that wrote none of its code, then merged into `k1/kernel`
(session log `docs/sessions/2026-11-16-rebuild-stranded-wave2.md`). **Layer for everything in
this section: implemented and tested in simulation, and on a local PostgreSQL 17 test server on
one computer.** Nothing has run against a real language-model provider, a real phone call, hosted
CI or a deployed database. "Closed in the code" in the findings table means exactly that.

**Not in this section:** the call path (the outage path and the end of a call: findings R13B-*,
W2-*, F1, OR-*, ER-*). *As written 2026-11-17 when this section was made (superseded the same
day, kept as written):* "That lane is not merged. Every row about it above is unchanged and none of
it is done." *Current:* the call path was merged later on 2026-11-17 as `b8ac220`; its own section
is "2026-11-17: the call path rebuilt (task 13c with F1, task 15)" below.

What each lane has as proof. The only recorded gate lines are in `docs/status/gate_runs.jsonl`
(written by `pnpm ci:local --record` on a clean tree).

| Lane | Merged | Recorded run (command, result) |
|---|---|---|
| A model edge | `a1c1743` was refused by the gate: `pnpm check` failed 4 tests in `tests/e2e/fixtures.test.ts` (5,792 others passed). Fixed in `513e11e`, merged as `f73cf15` | `pnpm ci:local --record` at `9f44e06`: exit 0, complete. 320 files, 5,802 tests, 65 fixtures; secret scan 242 commits, no leaks; audit passed; 9 files, 46 PostgreSQL proofs. The failed line at `a1c1743` is kept in the same file |
| B database edge | `9df62d4`, then `0732f92` and `1f15b82` | At `fc5c202`: exit 0, complete. 337 files, 5,964 tests, 65 fixtures; 250 commits, no leaks; 12 files, 65 PostgreSQL proofs. The pool fix (`1f15b82`) is in the recorded run at `4f230ff` (the row for lane E below); in its own lane before that: `pnpm check` exit 0 (344 files, 6,793 tests) and `pnpm test:pg` 13 files, 70 proofs on the second run |
| C boundary check | `13fa887`, with the load-proofing merge | A run at `b6a8556` failed (6,552 of 6,557 tests passed; five timeouts in two evaluation test files under machine load, no assertion failed). At `31d9702`: exit 0, complete. 343 files, 6,785 tests, 65 fixtures; 261 commits, no leaks; 12 files, 65 proofs. `pnpm boundaries` prints `import boundaries: ok` |
| E call caps | `4f230ff` | At `4f230ff` (`pnpm ci:local --record`, 2026-11-17): exit 0, complete. 353 files, 6,901 tests, 65 fixtures; 269 commits, no leaks; audit passed; 17 files, 87 PostgreSQL proofs. Before the merge the coordinator's own run inside the lane (`b61773a`) gave the same counts |

Review records (all under `stages/07_review/output/`): `2026-11-16-model-edge-review.md`,
`2026-11-16-db-edge-review.md`, `2026-11-16-boundary-check-review.md`,
`2026-11-16-w2-r3-caps-and-scope-review.md`. A lane is not called approved here before the full
gate has run on it; the first merge of lane A showed why.

### The model edge (lane A, decision D-054)

What it does. The two model adapters (the receptionist's and the reply judge's) now send the
request the provider's current reference describes for the three current models. No sampling
parameter is sent. Thinking and effort are set per model from one table, with `low` as the
default. The room for the answer includes room for reasoning. Tool definitions are strict. Only a
clean stop (`end_turn` or `tool_use`) is acted on; a refusal, a length cut, an unknown stop, a
repeated tool block or a clean answer with nothing to say is an unusable response, which is
retried once and then ends in the controlled fallback. Refusal fallbacks are on by default
(`LLM_REFUSAL_FALLBACKS`). The model only ever sees what was spoken to the caller. The reply judge
answers through a closed one-key schema and anything else is "cannot tell". The spend meter
charges every attempt in a fallback chain at the dearest rate in it. Review record: APPROVED WITH
FIXES after two fix rounds, every finding closed (MR-1 to MR-13, MR2-1).

| ID | What it means for a real call or a real operator | Recorded in |
|---|---|---|
| No id (implementer's "Not proven", reviewer's "Cannot be verified") | **Never run against the real API.** Everything about the request shape rests on the provider's reference and the SDK 1.8.0 types alone. The exact list: whether adaptive thinking, effort, strict tools and fallbacks are accepted together; whether the fallback models accept the same request; whether the server judges a changed prefix as the code's digest does; whether the beta stream format and the refusal categories arrive as documented; whether the reasoning allowance, the 8,000 ms model timeout (`LLM_TIMEOUT_MS`) and the 1,500 ms reply-check deadline (`REPLY_JUDGE_TIMEOUT_MS`) suit a phone turn. The first real call could still fail on its first model request for a reason no test here can show | `stages/05_implement/output/2026-11-16-model-edge.md` ("Not proven"); the model-edge review ("Cannot be verified without the real API") |
| No id (implementer's decision 3, session log) | The token numbers are unmeasured: 400 tokens for the reply, the reasoning allowance by effort (4,096 at low; 16,000 at medium and high; 64,000 above, refused at configuration load unless the timeout is raised), 1,024 for the judge. `LLM_MODEL` and `REPLY_JUDGE_MODEL` have no default in the repository | the implementation record; the model-edge review (MR2-1 section); session log |
| MR-12 | Text before the first tool call is spoken before the stop reason is known. If the response then ends unclean, the caller has already heard that text. Inherent to live streaming | the model-edge review |
| MR-14 | `src/receptionist/confirmation_flow.ts:150-161` can leave the history ending with an assistant message. The adapter refuses to send that, so the call goes to the same controlled fallback as before. Not fixed in this lane (the file belongs to the call-path work) | the model-edge review; sweep list below |
| Ruling in the session log on the four fixtures | A turn that code handled can still end with nothing said to the caller. In two of the four fixtures that failed the first merge (a "No." to a read-back that code closes as declined; a key press when nothing is awaited) the whole turn ends silent. That is what the code did before and what the frozen fixtures script. A real model that returns only reasoning after a decline would leave a real caller in silence. Planned fix, not done: after code has handled an input, if neither code nor the model says anything, code says a fixed line. It changes two fixtures, so a test author's proofs come first | session log (fixture regression entry); sweep list below |
| No id (implementer's decision 8; reviewer's Info) | No reasoning carries over between caller turns. Inside a turn, once one message is stale (its spoken text differs from what the model wrote), reasoning is dropped from every later message of that turn. A quality cost, not a safety one | the implementation record; the model-edge review (re-review) |
| No id (reviewer's Info) | The dry run sizes the receptionist's spend estimate for one attempt and the reply check's for the whole chain. A serving model outside the listed chain is charged at its own price or the whole reservation, and logged; the estimate is an upper bound only while the listed models serve | the model-edge review (re-review) |
| No id (session log, FOR BOBBY TO CHECK) | Five current models are in the capability table with their fallback chains, and three fallback-target prices were added to `evals/model_prices.yaml` from the reference so a fallback attempt is never priced at zero. Bobby has not checked them | session log |

### The database edge (lane B, decision D-055)

What it does. Every database connection and statement is bounded in time (the `DATABASE_*_MS`
settings, table in `docs/database_roles.md`). A connection error is a typed error, not a crash.
Driver errors are cleaned at the client's boundary, so a failed query no longer puts a caller's
phone number into a log line, and every command prints a failure as class and code only. A
connection the client has marked lost is destroyed instead of going back into the pool. The call
row's lock takes `for no key update`. The model timeouts in `src/config/env.ts` get the strict
parser (RE-2) and the environment loader's `require` option is now `required` (the boundary
check's ruling). Review record: APPROVED WITH FIXES, nothing above Low on re-review.

| ID | What it means for a real call or a real operator | Recorded in |
|---|---|---|
| DR-2 | A COMMIT whose reply is lost is reported as an outage although it committed (shown on real PostgreSQL with a one-way proxy). The caller is moved to the fallback and the details are spooled, so at replay the same turn or lead can be written twice. Replay is keyed by spool id, which does not protect against a live write that already committed. The proof that replay does not double such a write belongs to the call-path lane and is not done. *Updated 2026-11-17 (call path merged as `b8ac220`):* the proof exists (OP-19, pins; also OP-25 for a turn whose commit succeeded and whose reply was lost). Every turn gets its id when the session creates it and the live write uses it as the row id, so replay finds the committed row by id and does not write it twice; the urgent task, callback task and details are stored once. Tested in simulation and on a local PostgreSQL 17 server (300 rounds per variant of a live write racing a replay on one turn id: nothing lost, nothing doubled). Known limit KL-4 (a greeting's row write that committed with the reply lost: the assistant's later words of that turn are not in the stored transcript) | the db-edge review; the outage proofs record (OP-19, OP-25, KL-4); sweep list below |
| DR2-2 | A server error raised with a value in `constraint`, `table` or `column` keeps that value on the cleaned error. No migration does this today. A trigger or a function must never put a value in those fields. A test pins the guard | the db-edge review (re-review) |
| DR2-4 | With every statement ending in a lock timeout or a statement timeout, health stays ok and the readiness probe still succeeds, because those two do not mark the database unhealthy (D-055). An operator cannot see a database that is up but timing out from `/readyz`. The operations layer's per-call score and alerts are where it is to be noticed, and that layer does not exist yet | the db-edge review (re-review) |
| DR-13 | The time bound is per query, not per turn. A turn that runs several statements can wait about 2 s plus 4 s per statement at worst | the db-edge review (DR-11 to DR-14 row) |
| DR-14 | The simulator's database template still hands out raw embedded handles that do not go through the bounded client, so the simulator does not prove the client's limits | the db-edge review (DR-11 to DR-14 row) |
| DR-11, DR-12 | A callback that throws inside `pool.query(cb)` (no code uses callbacks), and an error raised by hand with a connection-state code, are not specially handled | the db-edge review (DR-11 to DR-14 row) |
| DR2-6 | A set-up that sets only `DATABASE_STATEMENT_TIMEOUT_MS` at or below 1,000 ms now refuses to start, because the default lock timeout (1,000 ms) is not below it. It fails closed and is tested. Set the lock timeout as well. Runbook: "Database limits" in `docs/runbooks/operations.md` | the db-edge review (re-review) |
| No id (session log) | The real brain and admin servers were never started in a test: that needs a model key and the login file, which only Bobby creates. The bounded client is proved against fake servers and a local PostgreSQL 17 server, not against the servers as they run | session log (lane B entry) |
| No id (reviewer, "Cannot be proven on a local loopback cluster") | Real network partitions and TCP retransmission timing; TLS against a real certificate; a connection pooler; `retention:purge` against real data volumes; a login refusal from a server that asks for a password | the db-edge review |
| DR-6 follow-up | Booking does not answer lock contention by re-checking slots. A lock wait of 1 s sends the caller to the kept-lead fallback, which is better for the caller than seconds of silence. Offline commands that lock a live call's rows should commit in small chunks: not done | the db-edge review; sweep list below |

### The import-boundary check (lane C, decision D-056)

What it does. `pnpm boundaries` (part of `pnpm check`) reads every file under `src/` twice: with
the parser that runs the code (the esbuild that `tsx` depends on) and with the check's own lexer.
The rules apply to the union of what the two find. Rules are in a table with ids
(`scripts/import_boundaries/rules.ts`, 28 rules at the end of round 1). Each layer has an
allow-list of packages. No file's import closure may hold both a file in a public folder and a
file in an owner folder (owner files are exempt: invariant 1 forbids the public world reaching
owner code, not the reverse). Under `src/` only TypeScript modules are allowed. Words that load
code without an import (`eval`, `Function`, `createRequire` and the rest of one table) are looked
for in the lexer's tokens and in esbuild's printed output of each file. Review record: three
reviews, no fourth. The coordinator ran the reviewer's last two bypass fixtures against the final
check (the CommonJS `arguments[1]` file is refused by the layout rule; the re-exported `process`
and `.binding` in a second file is refused by the word scan).

**The registered limit, as the reviewer states it.** A code-loading word is caught only when it
appears whole in esbuild's printed text (folded chains of string literals, templates without
substitutions, enum constants, decoded escapes) or as a literal computed name the lexer reads. Not
caught: a name assembled at run time, including from constants esbuild does not fold (template
substitutions, `String.raw`, variables, `.join`, `.slice`, `fromCharCode`); values reached by
reflection that lists properties without naming them; run-time registries, process flags, loader
hooks, and packages changed after install. D-030's run-time control exists for exactly that (the
registry check of the caps lane below). Nothing here claims the check stops a determined person
with the right to write code under `src/`.

Fail-closed false positives a developer will meet in a public file (the receptionist, the public
tools, the brain app and their imports). Each message names the word, quotes the text around it and
says to move or rewrite it. Runbook step: "The import-boundary check refused my change".

| What the developer wrote | What to do |
|---|---|
| A class method named `eval` | Rename it |
| `a.constructor === b.constructor` | Compare another way. Only the exact text `.constructor.name` is exempt from the scan; every other use of `constructor` in the expression is still a finding |
| A string or a pattern that contains the word `Function` | Reword it or move the text to data outside the public closure |
| An object key named `require` (the environment loader's option was renamed `required`) | Rename the key. The text cannot be told apart from `{ require: load } = module`, which is the form the rule exists for |
| The sentence "We require a deposit" | Reword it. The word scan reads strings |
| "not binding" in a file that reads `process.env` | Reword it. `binding` counts wherever it is a property name in the printed output, and anywhere in a file that names `process` |
| A file under `src/` that is not `.ts` (`.js`, `.mjs`, `.cjs`, `.mts`, `.cts`, `.jsx`, `.tsx`) | Convert it to `.ts`. This is a layout violation by ruling (BR3-1). JSX text is moot for the same reason (BR2-5) |
| A package not in the layer's allow-list | A deliberate, reviewed edit of the package table in `scripts/import_boundaries/rules.ts` |

The named-exceptions table. `PRINTED_SCAN_EXCEPTIONS` in `scripts/import_boundaries/rules.ts`
skips the scan of esbuild's printed output for one word in one file, and only if the lexer read
that file with certainty. It has one entry: file `src/cli/eval_live.ts`, word `eval`, reason "the
command's own name in its messages". The table is pinned exactly by a test, a stale entry fails the
check, and an entry may never name a file of the receptionist, the public tools or the brain app.
The lexer's own token scan still refuses a real use of the word. A separate, listed exception to
the rule that only `src/cli/eval_callers.ts` imports `src/evals`: `src/adapters/eval_models/*` may
import `src/evals/ports.ts`, which imports nothing (the reviewer accepted it).

| ID | What it means for a developer or an operator | Recorded in |
|---|---|---|
| Registered limit (above) | A static check cannot see run-time assembly of a name or a changed install | the boundary review ("The registered limit") |
| BR2-5 | JSX text and comments in the fallback scan are fail-closed false positives. Comments are no longer scanned; the tree has no JSX and `.tsx` is now refused | the boundary review (round 2 re-review) |
| BR2-6 | Findings of the one-world rule surface one meeting point at a time, so a developer may fix one and meet the next | the boundary review (round 2 re-review) |
| BR2-8 | An esbuild planted inside `node_modules` with the matching version would be accepted (it needs a tampered install). A specifier folded by esbuild shows line 0 in the message | the boundary review (round 2 re-review) |
| BR-11 (remainder) | A tampered install stays a registered limit. Any `link:` or `file:` dependency, or a `node_modules` link, that points into the project is refused | the boundary review (round 0) |
| BR3-1 to BR3-6 | Fixed in the last round (`7302731`) and checked only by the coordinator's run of the reviewer's two High fixtures. There was no fourth review, so these fixes have had no independent read | the boundary review (final scoped check); session log |
| No id (session log) | The checker depends on `tsx`'s own esbuild and on the lockfile's pin for `tsx`; it is not declared in `package.json` because declaring it failed offline. It fails closed if it cannot load that esbuild, but it follows `tsx` on an upgrade | session log (lane C entries); `docs/architecture.md` |
| No id (session log) | The package allow-list was derived from the tree as it stood on 2026-11-16. Any new package, or a package in a new folder, needs a deliberate edit of the table | `docs/architecture.md` |

### Call caps and the run-time control for the two worlds (lane E, decision D-057)

What it does. Three daily caps by default: 20 calls from one stored caller number, 500 calls with a
stored caller ID in total, and 50 calls with a withheld, missing or unreadable caller ID
(`limits.max_calls_per_number_per_day`, `limits.max_calls_per_day`,
`limits.max_withheld_calls_per_day`). A call counts every stored row of its bucket in the rolling
24 hours before its start, whatever the row's start time. A call over a cap gets the fixed lines
and no model, is still answered, and its details are kept. Limits are checked at configuration
load and at run time, and a bad value is a controlled fallback, never "no cap". The first trip of
a cap in a rolling 24 hours writes one owner task; the alert takes its lock without waiting,
sets no limits of its own, and `end()` never waits on it (alerts in flight are drained, with a
bound, when the brain app closes). `createCallSession` and `buildBrainApp` accept only a genuine
registry whose scope is the unchangeable `public`. Review record: three rounds; verdict on the
code, approved.

**The alert's identity.** Kind `follow_up`, no call link, no caller number in any form. The exact
titles, one per cap:

| Cap | Exact title |
|---|---|
| Shared daily cap | `Call limit reached: shared daily cap` |
| Withheld caller-ID daily cap | `Call limit reached: withheld caller-ID daily cap` |
| Per-number daily cap | `Call limit reached: per-number daily cap` |

The alert is found by its kind and title alone (`src/services/spend_cap_alerts.ts`). **To do
before any owner-side task creation exists (the reviewer's condition, not done):** add a marker an
owner cannot create, so that an owner-made task with the same kind and title cannot be taken for
the alert. Until then no owner-side task creation exists.

| ID | What it means for a real call or a real operator | Recorded in |
|---|---|---|
| CR-5 | Three genuine public registries that behave as something else are accepted (own `execute`, `names` and `specs` replaced by an owner registry's bound methods; a subclass whose constructor resets the prototype; a prototype swapped after the check). Each needs code already running inside the brain's process, at which point nothing in the process is safe. The cheap hardenings break tests that spy on a registry instance | the caps review (round 1) |
| CR-6 | The freeze of the public tool list is shallow: the schema objects inside a frozen definition can still be changed. Nothing in `src/` writes to a definition | the caps review (round 1) |
| CR-7 | A closed 24-hour edge lets the limit plus one through across exactly 24 hours | the caps review (round 1) |
| CR-8 | A burst of simultaneous calls can be capped below the limit (same-instant calls count each other). It fails closed: the calls are answered and get a callback task | the caps review (round 1) |
| CR2-2 | **A forward clock jump over-caps callers for the length of the jump.** Rows stamped in the future count until real time passes them. A clock that jumps forward a year and comes back caps every caller for a year. It fails closed (callers answered, leads kept, one alert per cap per day) but nothing bounds it, and recovery is a database edit. Not fixed: bounding future rows by a skew brings the backward-step hole back for any step larger than the skew, and moving cap accounting to the database server's clock is a design change for the operations layer. Keep the host's clock with the usual time service. An alert on clock jumps is on the operations list and does not exist. Runbook: "The clock on the brain's computer jumped forward" | the caps review (round 2 re-review) |
| CR2-4 | A start repeated with the same provider call id reuses the stored row and leaves it out of its own count (five sessions of one provider call all reach the model at a limit of 1). One provider call is one call for the caps. Reachable only by the authenticated transport after a restart or after more than 1,000 ended calls | the caps review (round 2 re-review) |
| CR2-5 | A session-level advisory lock held by a session that never ends suppresses the alert. It needs database access | the caps review (round 2 re-review) |
| CR2-6 | The alert holds one pooled connection per cap for up to its limit | the caps review (round 2 re-review) |
| CR2-7 | On the embedded database the greeting queues behind the alert's transaction (no deadlock) | the caps review (round 2 re-review) |
| CR3-1 | An alert abandoned during its audit insert is still committed by the driver and written after close began. It is the one correct alert, so harmless. *Closed 2026-11-18 (sweep B, SB-2, D-068):* the check after the audit insert was already in the code (`0a493dc`); sweep B added the pins, including a PostgreSQL proof (`tests/postgres/sb2_alert_audit_abandon.pgtest.ts`); tested in simulation and on a local PostgreSQL 17 server only. Earlier text, kept: "A check after the audit insert is on the sweep list" | the caps review (final scoped check) |
| CR3-2 | Test gaps: the frozen suite proves abandonment only before the transaction starts. Start-after-close, abandonment at each statement, the check between two caps, the drain loop and the default close bound are not pinned (7 of 15 mutations survive the frozen suite). *Closed 2026-11-18 (sweep B, SB-2):* abandonment at each statement, before the transaction, inside it before its first statement and for two caps are pinned (`sb2_alert_after_close`); start-after-close, the drain loop and the default close bound by the older `w2_r3c` and `w2_r3d` files; the reviewer's mutation run killed 8 of 9 of its mutations on the alert's pins | the caps review (final scoped check) |
| CR3-4 | A greeting in flight when close starts may reach the cap decision after close: its alert is refused and written by the next capped call. `drain()` has no bound (only tests call it) | the caps review (final scoped check) |
| SEC-3 | 20 calls spoofing one customer's number lock that customer out of the model for 24 hours. Pinned as a known limit by a test (CAP-5) | `stages/04_failing_proof/output/2026-11-16-w2-r3-caps-and-scope-proofs.md` |
| No id (reviewer, accepted) | The cap decision and the alert are separate transactions (the next capped call retries a failed alert). An outage during the alert can cost the capped call its greeting (the caller is answered by the spool apology and the name is kept). The meaning of `calls_total` changed: withheld calls no longer count in it | the caps review (round 1) |
| No id (reviewer, "Not provable on one machine") | How often the old counting race (CR-1) happened under production pool and network timing (3 of 40 rounds locally); a real runtime-role login; lock behaviour under a real network stall | the caps review (round 1) |
| No id (reviewer, found outside this change) | A permanently invalid clock throws a `RangeError` in `src/receptionist/finalize.ts:126`, so `end()` fails while writing the spool record. Older than this change | the caps review (round 1); sweep list below |

### Sweep list (small items found outside every lane's scope, not done)

Copied from the session log's sweep list and its later additions. Nothing here is done unless it
says so. *Rewritten 2026-11-18:* the items that wave 2's last three lanes did are taken off (the tool
name that is not a string, F2-R2; the unusable-response reason in the fallback's audit row; MR-14; the
silent turn after code handled the input; the spool directory's start-up lock; CR3-1 and CR3-2; the
need line's masking; the checker's files over 400 lines); they are recorded in the section "2026-11-18:
wave 2 closed". The items left on purpose follow, then the new ones.

Left on purpose, unchanged:

- The model timeouts in `src/config/env.ts` were parsed with coercion (RE-2, D-031). The session
  log records that lane B's fix round 2 took this item; no later check of it is recorded here.
- Booking does not answer lock contention by re-checking slots.
- The simulator's database template hands out raw embedded handles (DR-14).
- `README.md` described the old boundary check. Taken by the documents pass of 2026-11-17.
- Five scratch databases named `dbedge_*` were left on the local test cluster by interrupted runs;
  the reviewer dropped the three it could prove were its own, and two older ones remain for the
  coordinator.
- The option named `require` in the environment loader is renamed `required` (done in lane B's fix
  round 2, per the session log).
- A fresh embedded database per scenario run costs about 340 ms; speeding up that boot.
- Offline commands that lock a live call's rows should commit in small chunks (call-path lane).
- A permanently invalid clock makes `end()` fail at `src/receptionist/finalize.ts:126` (a
  `RangeError`).

New, added 2026-11-18, in this order (the first is the first to do):

- **N1.** *(Closed 2026-11-21, sweep C: the span finder is linear; see the section "2026-11-21: sweep C ...".)* `src/domain/safety/redact_card_numbers.ts` slows with the square of a long run of spaced
  digits (3.84 s at 16,384 characters); the spool import hands it a record line of up to 16 MiB. Bound
  the input before it, as the turn paths and the need line already do.
- **SBD-1.** *(Closed 2026-11-21, sweep C, tested in simulation.)* `src/http/brain/live_calls.ts`, `start()`: in its `events()` `finally`, also close the
  counted greeting (`await greeting.return?.(undefined)`, guarded) so a start stream closed before it is
  read ends its count. Pin it with an in-process test that ends with `busy()` false.
- **SBD-2.** *(Closed 2026-11-21, sweep C, with the wording ruled in SCR-1.)* `src/cli/brain_spool_lock.ts`, the `starting` line: add one sentence saying that if the
  named pid is not a brain, or the refusal repeats, the files named `brain.lock.*.break*` are to be
  removed. No change in the lock.
- **SBD-3.** *(Closed 2026-11-21, sweep C.)* `tests/unit/` sweep B's `sb1r2_capture_work`: a unit test that a tracked promise that
  rejects leaves `busy()` false and `quiet()` resolves (`src/http/brain/capture_work.ts`, `track`).
- **SAC-1.** The model edge reads a text delta's `text` once but does not type-check it; make it a
  string or refuse the event.
- **SAC-2.** The fallback's audit row writes `error_class` as the thrown error's own `name`; close it
  as the reason and the category are closed.
- **SAC-3.** *(Closed 2026-11-21, sweep C.)* Add a test that fails when set membership goes through `String(value)`.
- **The load-sensitive tests** listed in the section "2026-11-18: wave 2 closed": give each a guard
  that is a hang guard only (300 s), or no wall-clock bound.
- **The other inherited-property look-ups** outside the fallback: the spoken-email parser fails closed
  on "constructor" and "__proto__" (H1C-4); the number-word classifier is not affected. Make the email
  parser read own properties only. *(Closed 2026-11-21, sweep C: both the email parser and the number-word
  classifier, which did read the inherited name with no effect, now read own properties only.)*
- **Files still over 400 lines among those touched:** `src/services/contacts.ts` 423,
  `src/receptionist/dialogue_loop.ts` 423, `src/http/brain/app.ts` 408, `src/services/calls.ts` 468,
  `src/db/schema.ts` 428.

## 2026-11-17: the call path rebuilt (task 13c with F1, task 15)

Written 2026-11-17 on `k1/kernel`. Lane D (the outage path with the overwritten-task finding F1, and
the end of a call) was built test first on the local branch `rebuild/callpath`, reviewed by agents
that wrote none of its code in five rounds, and merged into `k1/kernel` as `b8ac220`. Records: the
session log `docs/sessions/2026-11-16-rebuild-stranded-wave2.md` (every "Lane D" entry), the review
`stages/07_review/output/2026-11-16-w2-13r-outage-review.md`, the proofs
`stages/04_failing_proof/output/2026-11-16-w2-13r-outage-proofs.md` and
`stages/04_failing_proof/output/2026-11-16-w2-15r-end-of-call-proofs.md`, decisions D-059 to D-063.

**Layer: implemented and tested in simulation on this computer: tests on the embedded database and on
a local PostgreSQL 17 cluster, with simulated conversations.** Nothing has run in a real call, with a
real language model, on hosted CI or against a deployed database. Counts from the coordinator's own
run of the whole gate inside the lane after round 5 (before the merge and before the 49 pins):
`pnpm check` exit 0, 413 files, 7,201 tests (1 skipped: the Linux-only lock proof), 65 fixtures;
`pnpm test:pg` 19 files, 90 proofs. The 49 pins frozen at `3cb8684` (all passing, each shown to fail
under its mutation) came after that run. The recorded gate on the merged tree, if one has been run,
is in `docs/status/gate_runs.jsonl`; this section quotes no number from it. On the merged tree `pnpm boundaries` printed
`import boundaries: ok`; the merge had not been gated and not been pushed when the session log
line for it was written.

**Verdict of the last check (round 5): APPROVED WITH FIXES.** Tasks 13c (with F1) and 15 are
implemented, reviewed and gate-green in the lane; the lane is merged; one High outside those tasks
(HR-1) is open. The reviewer's answer on a first supervised test call: yes for the outage path and
the end of a call, provided the operator knows the notes at the end of this section. The rulebook sends a loop to a human after three failed
verification rounds; this lane failed four, and the coordinator continued under Bobby's instruction
not to stop or ask (D-062; he may overrule).

### The rules now in force

**The turn identity rule (D-059).** Every turn gets its id when the session creates it. The live
write uses that id as the row's id, and the spool record carries it for every turn. At replay, a
turn is matched to a stored row by id only: an id that is a row of this call (same role) is that
row (rewritten only if the record's text is a card redaction of the stored text; never stored
twice); an id not in the database is inserted with that id; an id of another call, an id of this
call's row of the other role, a malformed id or an id repeated in the record is not trusted and the
turn is treated as having none. A turn with no id (an older record format) is stored unless an
identical turn (same role and text) of the call is already there. Nothing is matched by what a turn
resembles: the comparison budget, the cheap rule and the skeleton of the earlier rounds are gone
(`src/services/spool_turns.ts`). Two identical turns ("yes" twice) stay two rows for records with
ids.

**The captured-digits rule (D-060).** Captured digits live in exactly two places: the transcript
turn (redacted by its id) and the contact's phone fields. A confirmed phone, raw or E.164, is never
overwritten by an unverified save and never withdrawn (the raw number's confirmation is the new
column `contacts.phone_raw_verified_at`; the E.164 number's is `phone_verified_at`). An unverified
phone proven to be part of a card is always withdrawn, whatever else the contact holds
(`src/services/phone_withdrawal.ts`; the line's own caller ID is never touched). No task title, task
body or audit payload holds captured digits: an unreadable phone, name or email is described in the
callback task ("given that could not be read; see the call's transcript") and never copied; card
redaction is applied to every captured field at import. The need line of a callback task keeps
ordinary numbers and hides number sequences of seven or more digits (`maskLongNumbers`, a digit
sequence being digits and digit words joined by spaces, dashes or dots only).

**The end of a call (D-061).** The end request takes no lock and never waits behind a turn in flight.
Nothing is proposed, executed or emitted after the end; a turn in flight is settled when it returns
and its words are stored as a row whose kind is not speech. A confirmation commit refuses an ended
call under the call's lock; the agreed action becomes unfinished business with one owner task. Late
input is accepted for a grace period after the end (default 60,000 ms, measured by the services'
clock from the moment the end arrived, not sliding): it is screened and kept, never spoken, no
model call, no tool, and answered 202 `call_ended`. After the grace it is refused with 410
`call_ended` and one logged `late_input_refused` event (call id only); an unknown call id is 404.
Every spool append and capture retry is bounded at 10 s by an injected timer; `end()` always
resolves. A capture whose spool write failed is kept by the brain's keeper of ended calls, which
holds at most 500 sessions, and retried on the brain's tick (30 s, 60 s, then every 120 s), trying
the database first when it is back; at 30 minutes, or at shutdown, a last try is made and the
capture is given up with one error-level `spool_capture_abandoned` line (call id and tries, no
caller data). **The grace is not a business setting.** It is `late_input_grace_ms` in the brain
app's optional `limits` (`src/http/brain/live_types.ts`); `src/config/business.ts` and the
environment do not read it and the brain command does not pass it, so a running brain always uses
60,000 ms.

**Migration `0006` (D-060).** `0006_contact_phone_raw_verified_at.sql` adds the nullable column
`contacts.phone_raw_verified_at` and nothing else; no row is rewritten and no grant changes. A raw
number confirmed before `0006` counts as unconfirmed afterwards (no backfill is possible). No
deployment exists. Applied by the reviewer on real PostgreSQL to a database at 0005 holding
contacts and to an empty one, twice each: rows kept, marker null; the schema gate names the missing
column before it and nothing after it; a start-up with migrations off is refused before it.

### OPEN findings of the last check (round 5)

*Updated 2026-11-18: all four rows below are CLOSED (the HR lane, merge `0590587`; D-064, D-065; section "2026-11-18: wave 2 closed"), tested in simulation and on a local PostgreSQL 17 test server only. The history is kept as written, each row restated as closed.*

| ID | Severity | State |
|---|---|---|
| HR-1 | **CLOSED 2026-11-18** (was OPEN, High by the rule; older than this lane; not on the outage path) | *Closed by the HR lane (D-064): the move never drops a confirmed number, in five cases; in case 5 the move does not happen.* As found: in the line-owner move (`src/services/contacts.ts`) a confirmed number can be dropped from a contact's record: contact A stated and confirmed the calling line's number and also holds a second, raw number; a later call from that line confirm-saves contact B with it; A keeps only the raw number, and the only trace is a "possible duplicate contact" task that gives contact ids and no number. Ruled: its own task straight after the merge (three roles): the move never drops a confirmed number |
| HR-2 | **CLOSED 2026-11-18** (was OPEN, Low) | *Closed (D-065): the refusal names what is missing, up to 10 names sorted, then "and N more".* As found: the start-up refusal for a database behind the code does not name what is missing (the list is held and never printed). Ruled: fixed in the same task as HR-1 |
| HR-3 | **CLOSED 2026-11-18** (was OPEN, Low) | *Closed (D-065): a fallback name is cut before a decimal digit of any script or two or more consecutive digit words.* As found: a fallback name accepts digit words ("Ana four one one one ..."). Same task |
| HR-4 | **CLOSED 2026-11-18** (was OPEN, Low) | *Closed (D-065): the fixed sentence goes once on each open or in-progress callback task of the call, for a number captured and then withdrawn, in spool mode and with the database up.* As found: with no default country, a phone number withdrawn as card digits is not mentioned in the callback task at all. Ruled: the task will say a number was given and withdrawn and point to the transcript. Same task |

*As written 2026-11-17 (superseded):* "Wave 2 is not called closed while HR-1 is open; its task (three roles) is in progress on 2026-11-17. Nothing in this table has been fixed: no test or code for it exists yet." *Current, 2026-11-18:* the task merged as `0590587`, every row above is closed, and wave 2 is called closed (D-070). The one recorded gate line for that tree is quoted in the section "2026-11-18: wave 2 closed".

### Registered limits (each stated by a review or proofs record; none is fixed)

| ID | What it means | Recorded in |
|---|---|---|
| KL-1, KL-2 | A card split between two sessions of one call is not recognised: no session loads stored turns when a call resumes, so neither holds both halves, whether or not the database was up. Labelled known limits (pinned as such) | the outage proofs record, round 4 |
| O-1 (older), three-way split | *Superseded 2026-11-25: see the card section of that date.* A card split three ways stays a registered residue, as pinned | the review, "Earlier findings" |
| KL-4 | When a greeting's row write commits but its reply is lost, the assistant's later words of that turn are not in the stored transcript | the outage proofs record, round 5 |
| The need line | *Restated 2026-11-18 (HR-5, D-065; closed with accepted limits, see the section "2026-11-18: wave 2 closed"):* the rule now joins digit sequences across spaces, the ruled punctuation and the word "and", on the first 8,192 characters; KL-5 is closed. What it leaves visible and the accepted over-masking are registered there. *As written 2026-11-17 (superseded):* the rule hides only sequences joined by spaces, dashes or dots. The reviewer found the weakness wider than first stated: commas, slashes, "and", semicolons and colons between groups all end a sequence, so a long number written with them is not hidden. It needs a hand-made record today (no code fills the need line from speech). Before anything does, the masking must treat any punctuation or "and" as part of the sequence (sweep list) | the review, round 5 |
| Card digits in an email or address | Twelve digits in a captured email or address are not recognised as a card (needs a hand-made record or no session can reach it) | the review, round 5 |
| Raw numbers confirmed before `0006` | Count as unconfirmed (see migration `0006`) | the review, round 5; D-060 |
| Twelve card digits, then a hang-up | *Still so on 2026-11-25; when the rest of the card does follow on the call, the number is withdrawn before the call is settled (N-1).* A caller who says only twelve card digits and hangs up leaves them as an unverified phone number: they can never be proven a card | the review, round 5 |
| A confirmed number is never withdrawn | *Still so on 2026-11-25 for a "yes" given before the card is complete; a read-back still open when it completes is closed and can be neither confirmed nor stored (N-1).* Reachable only by reading 12 card digits when asked for a phone number and confirming the read-back; digits already recognised as a card are never offered for confirmation. A known limit against invariant 6 | the session log (round 3 ruling); the review (round 3 weaknesses) |
| GR-4 | A hand-made record naming its own row by id with every digit run masked rewrites that row (a caller cannot set ids) | the review, round 4 |
| GR-5 | An older-format record without ids leaves a stored half card unredacted and folds an identical turn (no deployment ever wrote that format) | the review, round 4 |
| GR-6 | The nil uuid is accepted as a turn id (harmless) | the review, round 4 |
| FR-4 | An attempt whose assistant turn a spoken report shortened no longer supersedes the earlier attempt, so the full never-spoken assistant text is stored as an extra row. Closed for records with ids | the review, round 3 and round 4 |
| OR-8 | An identical turn in a resumed session is folded into the earlier one. Applies to the old record format only since the id rule | the review, round 1 and round 4 |
| ER-9 | A held file whose offset lies inside a line is reported as a corrupt line on every replay while it stays | the review, round 2 |
| Held file keeping digits | A held file can keep withdrawn digits until a rewrite folds it back; runbook step | the review, round 2 |
| Size limits (OR-10) | Round 1 measured: a 100 MB line costs about 1.8 GB; a spool file over about 512 MB cannot be read; 50,000 turns take 55 s; up to five callback tasks per call; the content digest differs between `.000Z` and `Z`. The code now reports a line over 16 Mi characters as corrupt without parsing it (`MAX_LINE_CHARS`); whether the round 1 figures still hold was not re-measured | the review, round 1; `src/adapters/spool/spool_lines.ts` |
| The keeper's capacity | At most 500 ended calls are kept. Under a flood the oldest entry with nothing to write is dropped first; when every entry still holds an unwritten capture the oldest gets one last try and is given up if it fails (ER-5). The keeper is briefly over capacity. Far beyond this business's call volume | the review, round 2 and round 3 |
| One hung write blocks all spool writes | Nothing hangs (the operator sees a warning and an error per call), but a crash during the hang loses captures held in memory | the review, round 3 |
| Two brain processes on one spool directory | *Restated 2026-11-18 (sweep B, D-068): now prevented by `brain.lock`, with limits:* containers never take over a crashed brain's lock (a person removes it); outside Linux a reused pid looks alive; a lock kept at shutdown; SBD-1 to SBD-3, SBR-7 and SBC-4 registered; nothing run on Linux or in a container; the lock covers one spool directory and does not look at the database (section "2026-11-18: wave 2 closed"). *As written 2026-11-17 (superseded):* "Not prevented. Two processes appending very large records at once under heavy load interleaved lines (clean when run alone). An exclusive start-up lock is on the sweep list. Never run two" | the review, rounds 3 to 5 |
| A spool on another machine's disk | Two machines with one host name sharing a spool directory over a network file system both report the root pid namespace, so a live rewrite lock could be broken across machines. The spool directory must be a local disk; a start-up check refuses a file system that cannot make hard links (`src/adapters/spool/link_check.ts`) | the review, round 2 |
| Not provable on one machine | Separate pid namespaces and container host names (the Linux-only lock proof was skipped here and first runs on hosted CI or a Linux machine); file systems without atomic rename; network file systems; power loss (no fsync of the directory after a rename); whether a real model echoes card digits; interleaving of very large appends on Linux | the review, round 1; the outage proofs record |
| Smaller accepted items | A near-duplicate turn when a spoken report's database write fails; mid-call spool write failures are logged and not thrown; a digit word next to a mark is masked; a late input failing with a non-outage error answers 500 (the call id is to be added to the log line); late input on an erased live call still appends turns in database mode; bounded work is not cancelled; the review task is retired only at the end of the call | the review, rounds 1 to 3 |
| Files over 400 lines | `src/services/contacts.ts` (520), `src/services/calls.ts` (468), `src/db/schema.ts` (428), `src/services/spool_import.ts` (402); see L-09. *Restated 2026-11-18 (`wc -l` on this tree):* `src/services/contacts.ts` 423, `src/receptionist/dialogue_loop.ts` 423, `src/http/brain/app.ts` 408, `src/services/calls.ts` 468, `src/db/schema.ts` 428; `src/services/spool_import.ts` is 354 and `src/tools/registry.ts` 399 | `wc -l` on 2026-11-17 and 2026-11-18 |

### What an operator must know before a first supervised test call

These are the reviewer's notes (last section of the review record), not tested procedures. The
runbook (`docs/runbooks/operations.md`, sections 1, 5 and 7) has the steps. Nothing here has been
run outside tests on this computer.

1. Apply migration `0006` first (`pnpm db:migrate` as the owner). A brain built from this code
   refuses a database behind it when migrations are off.
2. *Superseded 2026-11-18 (kept as written):* "Use fresh contacts: HR-1 is open and can drop a
   confirmed number in the line-owner move." *Current:* HR-1 is closed (D-064). Case 5 (a line whose old
   holder has two confirmed numbers) makes a new contact and a duplicate task on every later call from
   that line; that is registered, not a fault of the call.
3. If a callback task shows no number, read the transcript: an unreadable or withdrawn number is
   described in the task and never copied into it. *Superseded 2026-11-18 (kept as written):* "HR-4
   means a withdrawn number may not be mentioned at all when no default country is set." *Current:*
   HR-4 is closed: the task carries the fixed sentence "A phone number was given and then withdrawn
   because it matched payment card digits; see the call's transcript." for a number that was captured
   and then withdrawn.
4. Do not import hand-made spool records that carry a need summary, an email or an address.
5. A caller who says only twelve card digits and hangs up leaves them as an unverified number.
6. Records without turn ids keep card digits in the transcript.
7. Never run two brain processes on one spool directory. *Updated 2026-11-18:* a second brain on the same
   directory is now refused by `brain.lock` (limits in the section "2026-11-18: wave 2 closed"; steps in
   the runbook, section 5a).

**2026-11-21 update to the paragraphs above.** Three more lanes were merged into `k1/kernel` on
2026-11-21, all at the simulation layer only: sweep C (`7639d24`), the pre-call check `pnpm preflight`
(`933c01b`) and the voice harness `pnpm voice:loop` (`3ab2a39`); wave 3, the claim-time planner and
speech rendering are still in lanes and not merged (section "2026-11-21: sweep C, the pre-call check ...").
The latest recorded gate pass is at `da0cbbc`. Still never a real model, call, audio, carrier, hosted
CI run or deployed database; nothing has reached "working in staging" or "verified in production".


## 2026-11-18: wave 2 closed (the line-owner move and four Lows, the model edge's sweep, the brain's spool lock)

Written 2026-11-18 on `k1/kernel`. Three lanes were built test first on local branches, reviewed by
agents that wrote none of their code, and merged into `k1/kernel` in this order (decided by
readiness, D-069): sweep A (`rebuild/sweep-a`, the model edge's sweep) as `840e3ce`, sweep B
(`rebuild/sweep-b`, the brain's start-up lock, the alert pins and the checker's file split) as
`ae24be2`, and the HR lane (`rebuild/hr1`, the line-owner move and four Lows) as `0590587`. Each lane
was brought up to date with the earlier ones and gated whole before its merge. Records: the session
log `docs/sessions/2026-11-16-rebuild-stranded-wave2.md` (from "Continued in a new session"), the
reviews `stages/07_review/output/2026-11-17-w2-hr1-review.md`, `2026-11-17-w2-hr1-round1-check.md`,
`2026-11-17-sweep-a-review.md`, `2026-11-17-sweep-a-round1-check.md`, `2026-11-17-sweep-b-review.md`,
`2026-11-17-sweep-b-round1-check.md` and `2026-11-18-sweep-b-round2-check.md`, the proofs under
`stages/04_failing_proof/output/` and the implementation records under `stages/05_implement/output/`
with the same dates, decisions D-064 to D-070.

**Layer: implemented and tested in simulation on this computer only** (a scripted model, the embedded
database, and a local PostgreSQL 17 test server). **Never a real model, never a real call, never hosted
CI, never a deployed database, and nothing was run on Linux or in a container**: the lock's Linux start
marker and pid-namespace proof are unit-tested with injected readers only. **Wave 2 is called closed
(D-070)** because HR-1, the High it was held open for (D-062), is closed and every other finding of
the wave is closed, pinned or registered below. That is a statement about the review record, not about
a real call: nothing here is fit for a real caller yet.

The gates, each run by the coordinator alone (the order per lane was review, fix round, whole gate
alone, merge; D-069):

| Tree | Result | Source |
|---|---|---|
| Sweep A at `eaa3d0b` | 427 files, 7,481 tests passed, 1 skipped; 65 fixtures; boundaries ok; 19 files and 90 PostgreSQL proofs | the coordinator's run (not a recorded line) |
| Sweep B at `849ea05` | 445 files, 7,584 tests passed, 1 skipped; 65 fixtures; boundaries ok; 20 files and 91 PostgreSQL proofs | the coordinator's run (not a recorded line) |
| HR lane at `0bea45a` | 459 files, 7,755 tests passed, 1 skipped; 65 fixtures; boundaries ok; 26 files and 111 PostgreSQL proofs | the coordinator's run (not a recorded line) |
| Recorded line for `840e3ce` (sweep A merged), passed | `pnpm check`: 427 test files, 7,481 passed and 1 skipped (7,482 in all); `pnpm sim:all`: 65 fixtures passed, 0 failed; secret scan: 339 commits, 0 leaks; audit: `--prod` 0 vulnerabilities, `--audit-level high` a count of 1 as recorded; `pnpm test:pg`: 19 files, 90 proofs | `docs/status/gate_runs.jsonl`, 2026-11-18 |
| **Recorded line for `0590587` (the final merged tree), passed** | `pnpm check`: 459 test files, 7,755 passed and 1 skipped (7,756 in all); `pnpm sim:all`: 65 fixtures passed, 0 failed; secret scan: 348 commits, 0 leaks; audit: `--prod` 0 vulnerabilities, `--audit-level high` a count of 1 as recorded; `pnpm test:pg`: 26 files, 111 proofs | `docs/status/gate_runs.jsonl`, 2026-11-18 |

Sweep B's merge `ae24be2` has no recorded line of its own (the file has lines for `840e3ce` and
`0590587` after the call path's `051762b`). The recorded lines were written by `pnpm ci:local
--record`, not by hand. This is a local stand-in; it is not a hosted CI run.

### The HR lane (decisions D-064, D-065; merge `0590587`)

**Rules now in force.**
- **The line-owner move (`src/services/contacts.ts`).** When a call from line N saves N for contact B
  while contact A holds N, A keeps every confirmed number it held. Case 1 (A has no raw number) and
  case 4 (A's raw number differs and is unconfirmed, N confirmed): A's raw number becomes N, with N's
  confirmation time. Case 2 (A's raw number is N as the same text): the raw number stays, its marker
  is its own or N's. Case 3 (N unconfirmed on A): A keeps its raw number. Case 5 (A holds two
  confirmed numbers): the move does not happen; B keeps its own confirmed raw number and N stays on
  the call row only, for a confirmed and an unverified save alike. Two saves at once must both
  succeed.
- **The locks, in this order:** the call row; an advisory lock on a hash of the number (no digits
  reach `pg_locks`); the call's own contact row; the number's other holder's row; then plain writes.
  The card-digit withdrawal also reads its contact under a row lock.
- **Replay order.** An earlier attempt's capture is never applied after a later attempt of the same
  session; the attempt number (capped at 999,999) is written on the import and merge audit rows.
- **The withdrawn sentence.** "A phone number was given and then withdrawn because it matched payment
  card digits; see the call's transcript." goes once on each open or in-progress callback task of the
  call, only for a number that was captured and then withdrawn (never for a candidate only read back),
  in spool mode and with the database up. The spool record's optional `phone_withdrawn` carries it.
- **Digit words** are read from the parser's own list only, and no read-back is offered for a
  candidate that is not digits. A fallback name is cut before a decimal digit of any script or two or
  more consecutive digit words.
- **The need line** hides digit sequences of seven or more digits joined across spaces, the ruled
  punctuation and the word "and", on the first 8,192 characters of the summary (card redaction
  first).
- **The start-up refusal for a database behind the code** names what is missing: up to 10 names,
  sorted, then "and N more".

**Closed on 2026-11-18** (tested in simulation and on a local PostgreSQL 17 test server): HR-1 (High;
the move never drops a confirmed number, five cases); HR-2 (the refusal names what is missing); HR-3
(a fallback name no longer holds digit words); HR-4 (the withdrawn sentence); HR-5 (the need line's
long-number rule joins across punctuation and "and"); H1R-1 (High: an unverified save racing the move
replaced a confirmed number); H1R-2 (High: latest attempt first left card digits on the contact, and
the sentence said they were withdrawn; closed for records the code produces, see H1C-3); H1R-3 (High,
older than the lane: "constructor" read as digits; "I have . Is that right?"; the text "function
Object" stored as a phone; the task said the number was confirmed); H1R-4; H1R-5; H1C-2 (four paths
without proof: closed by four pins, `w2_hr1r2_pins_*`). KL-5 (the need line's known limit, pinned as
a known-limit test) is closed with HR-5.

**Registered limits (not fixed):**
1. **H1R-6 (pinned).** Two crossing saves deadlock; PostgreSQL aborts one whole. Nothing is
   half-written; the tool path tells the caller it did not go through and raises a callback task;
   there is no retry.
2. **H1C-1.** An erase against a withdrawal that matches nothing, on the erased contact's call, is a
   new deadlock cycle of the same kind. Nothing is half-written.
3. **The third cycle.** An import that settles with a second number against a save of that number
   holds two number locks (the review did not run it; the failure settle that raises a review task
   was not run either).
4. **H1R-7.** A confirmed save of a new number replaces the same contact's confirmed number of that
   kind without keeping it. After a move, A's two confirmed numbers share one slot.
5. **H1R-8.** The release audit says `line_owner_confirmed` on an unverified save.
6. **Case 5 makes a new contact.** Every later call from that line makes a new contact, each with a
   duplicate task, because no line contact can form while A holds N with two confirmed numbers.
7. **Writers that do not take the number lock.** Writers of `phone_e164` that do not take it (the
   seeds) can meet the uniqueness rule (`contacts_phone_e164_key`, 23505) against a live save.
8. **More waiting.** Every save now holds its contact's row lock from earlier in the transaction:
   more waiting, bounded by `lock_timeout`, no retry.
9. **H1C-3.** Spool lines with no attempt, equal attempts, attempts over the cap of 999,999, or a call
   imported before this change can still keep the digits (and import audit rows written before the
   attempt number was added are applied as before). The writer never produces the first three and
   nothing is deployed, so no such rows exist.
10. **H1C-4.** *(Closed 2026-11-21, sweep C: own properties only, pinned.)* A spoken email holding "constructor" or "__proto__" is refused (`normalizeEmail`):
    it fails closed.
11. **What the long-number rule leaves visible.** Separators outside the ruled list (`* # ~ ' = x`,
    the middle dot, the bullet, the fraction slash); the letter O for 0; the said words "comma",
    "point", "then" and "to"; teens and tens; glued digit words. Combining marks between digits also
    defeat the card redaction. These need typed or hand-made text, never speech recognition.
12. **Accepted over-masking.** Amounts of a million or more written with commas, year ranges and a
    unit number next to a street number are hidden. The rule fails closed and the transcript keeps the
    words.
13. **F5 (a bound's edge).** When the first 8,192 characters of a need summary shrink by more than
    three quarters under the long-number rule, the task can show up to 6 digits of a number the
    bound cut. A run of 7 or more digits is never shown.
14. **HR-3.** Superscript digits stay in a stored name.
15. **HR-4.** `phone_withdrawn` is trusted from the local spool file: a hand-made record can add the
    fixed sentence, or remove the "could not be read" line, on the call its `provider_call_id` names.
16. **N1 (found by the test author; first on the sweep list).** *(Closed 2026-11-21, sweep C: linear, equal output on 4,704,498 runs.)* Card redaction
    (`src/domain/safety/redact_card_numbers.ts`) slows with the square of a long run of spaced
    digits: 125 ms at 2,048 characters, 0.98 s at 8,192, 3.84 s at 16,384; 131,072 did not finish in
    minutes. Turn paths cut text to 8,000 characters first; the spool import hands it a record line
    of up to 16 MiB. Only the need line's path is bounded (8,192). The round 1 check measured 0.43 s
    at 8,192 characters under load.
17. **Older, found by the check.** `clipText` can store U+FFFD for an emoji split at 2,000
    characters.
18. **Unchanged.** A raw number confirmed before migration `0006` counts as unconfirmed (D-060).

### Sweep A: the model edge (decision D-067; merge `840e3ce`)

**Rules now in force.**
- A tool name that is not a string is refused before anything but `typeof` reads it, in the registry
  and in the loop: one `tool_unknown` row `{ attempted_name_length: 0, name_type, scope }`; the
  history holds the placeholder `"invalid_tool_name"` and empty arguments.
- Every field of a model event is read exactly once, at one point.
- The unusable reason and the refusal category are run-time lists, checked for the fallback's audit
  row and its log line. Anything outside is not written; a refusal's category outside the set is
  `null`. Retries are unchanged.
- After a reply that could not be checked, a request never ends on an assistant message.
- A turn whose input code handled, and where the model then says nothing, ends with one fixed line,
  "Okay. What else can I help you with?". Never after a hang-up or transfer, in fallback mode or on an
  ended call; no retry and no audit row. The empty-reply rule for model-only turns is unchanged. Two
  conversation fixtures (`declined_then_hangup.yaml`, `voice_yes_then_keypad_one.yaml`) now expect it
  (D-066).

**Closed on 2026-11-18:** SA-1 to SA-5; SAR-1 (Medium), SAR-2, SAR-3, SAR-4, SAR-5 (closed by fix round
1). Sweep list items taken off: F2-R2 (a tool name coerced with `String(name)`), the unusable-response
reason in the fallback's audit row, MR-14 (a history ending with an assistant message) and the silent
turn after code handled the input.

**Registered limits (not fixed; no second fix round, D-067):**
1. **SAC-1.** A text delta's `text` is read once but not type-checked: a port other than the real
   adapter could have `undefined` or a number spoken and stored in the history ("undefined" would be
   spoken). No path from the real adapter.
2. **SAC-2.** `error_class` in the fallback's audit row is the thrown error's own `name`.
3. **SAC-3.** *(Closed 2026-11-21, sweep C.)* A test gap: set membership through `String(value)` passes the frozen tests. The code
   is correct.
4. Hostile `arguments` on a KNOWN tool name, and a non-cloneable `provider_content` from a port
   other than the real adapter, still make the turn throw at the next snapshot (the real adapter
   returns `JSON.parse` output and its own captured blocks).
5. A tool-call id that is not a string becomes the empty string and is refused `invalid_call` with no
   audit row; the call continues and the model's next answer is spoken. Two such ids in one round
   collide. Whether a provider refuses the following request was not run. Unreachable from the real
   adapter.
6. "Said" for the fixed line means "emitted in this turn": a line cut by a barge-in counts as said and
   the fixed line is not added after it.
7. A `pendingSpool` set during the turn (a failed spoken report) does not stop the fixed line; the
   next turn spools (the implementer's statement; the reviewer did not run it).
8. A model that answers code-handled input with nothing, turn after turn, is not audited: each such
   turn ends on the fixed line with no row. MR-3 still catches model-only silent turns.
9. The guard against a history ending with an assistant message is in one place only
   (`replyNotChecked`); no general check stops `modelTurn` from sending such a history. Every current
   caller adds caller words or an event first.
10. `ToolRegistry.refuseNonStringName` is public; its `name_type` is limited to the `typeof` words only
    by TypeScript.
11. The placeholder `"invalid_tool_name"` can be sent by the model as an ordinary unknown name; it is
    then indistinguishable in the history from the placeholder. No tool has that name.
12. The mode guard of the fixed line is defence in depth with no test (no real sequence reaches it).

### Sweep B: the brain's start-up lock (decision D-068; merge `ae24be2`)

**Rules now in force.**
- **One brain per spool directory.** An exclusive lock file `brain.lock` in the spool directory
  (pid, host, a random token; on Linux the pid namespace and a start marker; mode 0600; no caller
  data), taken after the spool's start-up check and before the database and the listen
  (`src/adapters/spool/start_lock.ts`, `src/cli/brain_spool_lock.ts`). The lock covers one spool
  directory: it does not look at the database, so the older limit "a second brain on the same
  database closes the first one's read-backs" (wave 2, `src/http/brain/app.ts`) stands for two brains
  with spool directories of their own.
- **Taking over.** A lock whose holder is provably dead (same host, same pid namespace, process gone)
  is broken only through an exclusive breaker file keyed by the dead holder's token, up to three levels
  for crashed breakers. Nobody renames or removes a lock it has not verified; a failed read is never
  "changed". A symbolic link at `brain.lock` is never followed. The rewrite lock (`leads.lock`) shares
  the serialised break and stays pid-only.
- **Refusal.** One fixed line per reason (`live`, `unprovable`, `unreadable`, `symlink`, `starting`,
  `breaker_files`; the text is in `src/cli/brain_spool_lock.ts`). It names a pid, the host only when it
  is another host (cleaned and cut to 64 characters), and never a path or a user.
- **Release.** Last on close, and only when the spool has no write queued or running and no capture work
  of the process is outstanding, waited for under one 10 s bound. Otherwise the lock is KEPT, one warn
  line `spool_start_lock_kept` is logged, and the late write still lands. Nothing at shutdown refuses a
  spool write (round 1's seal lost a lead's words and was removed, D-068).
- **Chat.** `pnpm chat` writes its own spool directory, `var/spool-chat`, ignores `SPOOL_DIR` and takes
  no lock. `spool:replay` and `retention:purge` do not take or touch `brain.lock` and may run beside a
  brain.
- **The alert's pins.** CR3-1 and CR3-2: the check after the alert's audit insert already existed in the
  code (`0a493dc`); sweep B added the pins (`sb2_alert_after_close`, the PostgreSQL proof
  `sb2_alert_audit_abandon.pgtest.ts`). Both are closed.
- **The checker's files.** The import-boundary checker's files were split, none over 400 lines, with no
  change of behaviour: 157 of 162 top-level chunks reappear exactly once, the other five were read, and
  the old and new checker gave identical output on 12 inputs.

**Closed on 2026-11-18:** SB-1, SB-2, SB-3; SBR-1, SBR-2 (High), SBR-3 (Medium), SBR-4, SBR-5, SBR-6,
SBR-8, SBR-9; SBC-1, SBC-2 (High), SBC-3, SBC-5. It merged after two fix rounds (the limit) with the
Low findings below registered, on the reviewer's advice: holding the lock out would leave two brains
able to share one spool directory.

**Registered limits (not fixed):**
1. **SBD-1 (Low).** *(Closed 2026-11-21, sweep C.)* A start stream closed before it is read leaves the
   capture count above zero for the life of the process (`start()` in `src/http/brain/live_calls.ts`
   never closes the counted greeting), so every later shutdown waits the 10 s bound and keeps the
   lock. Reproduced in process; not triggered over real HTTP in three abort variants. A one-line fix.
2. **SBD-2 (Low).** *(Closed 2026-11-21, sweep C: the line now names the files, behind a check that no brain is starting.)* A crashed breaker whose pid was reused refuses every start as `starting`, and that
   line does not say what to do then (it never names `brain.lock.*.break*`). Reproduced in a test.
3. **SBD-3 (Low).** *(Closed 2026-11-21, sweep C.)* One path of the counter is unpinned (a tracked piece of work that rejects must end
   its count); the code is correct.
4. **SBR-7.** No test runs `brain_server`'s own start-up and stop sequence in a real process; a child
   script mirrors it by hand.
5. **SBC-4.** A crashed breaker's files (`brain.lock.<dead token>.break…`, `leads.lock.<dead
   token>.break…`) are never cleaned up. They block nothing except in the two cases of the runbook
   ("5a").
6. **Containers.** Each container has its own pid namespace and host name, so a crashed brain's lock on
   a persistent volume is never taken over: it is refused and a person removes `brain.lock`. Set the
   stop grace period longer than the shutdown bounds (at least 30 s).
7. **No start marker outside Linux.** A reused pid looks alive and is refused as `live`; the line can
   name an unrelated process or the refusing brain itself.
8. **A kept lock.** When a write or capture work is still outstanding when the 10 s bound passes, or the
   app cannot tell, the lock is kept: the next start on the same host takes it over once the old
   process is gone; in a container a person removes it.
9. **The release depends on the spool adapter** queuing a write as soon as `append` is called (true of
   the file spool). A future spool adapter must keep that.
10. **A sweep waiting on a hung database** keeps the lock until its query deadline.
11. **Not run on Linux or in a container.** The Linux start marker and the pid-namespace proof are
    unit-tested with injected readers only.

### Tests that machine load alone can fail (D-058 calls each a defect; D-069)

**Fixed:** the hang guards of `w2_15r3_late_landing`, `w2_15r2_end_bound` and
`w2_15r2_keeper_bound_http` were raised from 30 s to 300 s (a guard constant, no assertion).

**Not fixed, registered:** `tests/integration/db/client_close.test.ts` (a 15 s bound that feeds an
assertion, and real-time assertions under 4 s and under 800 ms); 20 to 60 s per-test bounds in the
database client tests; the 45 s start-up wait in `tests/integration/cli/run_cli.ts`; `spawnSync` bounds
in `tests/unit/cli/ci_local.test.ts` and `tests/postgres/w2_r3c_alert_connection.pgtest.ts`; the 500 ms
child wait of the "grandchild" test in `ci_local.test.ts` (it failed once at a load average of 78 to 94:
"expected NaN to be greater than 0"); a 2 s wall-clock assertion in
`tests/unit/untrusted_text/untrusted_text.test.ts`; the spend-cap proofs CAP-7
(`w2_r3b_caps_race.pgtest.ts`, hit the 90 s bound) and CAP-12 (b) (`w2_r3c_alert_connection.pgtest.ts`, a
check that depends on timing), both failed once in a full PostgreSQL run at a load average near 115 and
pass alone; the PostgreSQL harness's 5 s connect timeout. A gate that cannot pass for load proves
nothing (D-069); run the gate alone.

### Other registered items

- **Inherited-property look-ups outside the fallback** (D-069, ruling 7): the spoken-email parser fails
  closed (H1C-4); the number-word classifier is not affected. Registered, not fixed.
- **Files over 400 lines among those touched** (`wc -l` on this tree, 2026-11-18): `src/services/contacts.ts`
  423 (was 520), `src/receptionist/dialogue_loop.ts` 423 (was 472), `src/http/brain/app.ts` 408 (was
  413), `src/services/calls.ts` 468, `src/db/schema.ts` 428. `src/tools/registry.ts` is 399 (was 423)
  and `src/services/spool_import.ts` is 354 (was 402). The checker's files are all under 400.
- **Environment variables:** none was added in this wave (`git diff 84da166 8dc83ef -- src/config` is
  empty). `.env.example` is still stale (L-11) and no agent opened it.

### What an operator must know (steps in `docs/runbooks/operations.md`, sections 1, 5 and 5a; none run outside tests)

1. **`brain.lock`.** A brain refused to start with "brain: refusing to start." names the reason; read
   section 5a before removing anything. Remove only `brain.lock`, and only when no brain can still be
   running on that directory on any host or container that mounts it.
2. **A kept lock.** A warn line `spool_start_lock_kept` at shutdown means the lock stays on disk. On
   the same host the next start takes it over once the old process is gone (logged
   `spool_start_lock_taken_over`). In a container a person removes it after checking no container of
   the service uses that volume. If the line appears at every stop, suspect SBD-1 *(closed
   2026-11-21, sweep C)*.
3. **Breaker files** (`brain.lock.*.break*`). A single file blocks nothing. Refused `breaker_files`, or
   refused `starting` over and over when the named pid is not a brain (SBD-2): check no brain is
   starting there, then remove those files.
4. **Containers.** The stop grace period must be longer than the shutdown bounds (at least 30 s); every
   unclean stop leaves the lock and needs a person. Nothing was run in a container.
5. **`pnpm chat`** writes `var/spool-chat`, not `SPOOL_DIR`. Replay its records with `pnpm spool:replay
   --dir var/spool-chat`.
6. **A database behind the code** is refused with the missing names (up to 10, sorted, then "and N
   more"); run `pnpm db:migrate` as the owner role.
7. **A callback task** may carry the fixed withdrawn-number sentence; read the call's transcript.
   HR-4's older gap (nothing said when no default country was set) is closed.
8. Case 5 of the line-owner move (a line whose old holder has two confirmed numbers) makes a new contact
   and a duplicate task on every call; that is registered, not a fault of the call.

## 2026-11-21: sweep C, the pre-call check and the voice harness merged; wave 3, the claim planner and speech rendering still in lanes

Written 2026-11-21 on `k1/kernel`. Three lanes were reviewed by agents that wrote none of their code
and merged into `k1/kernel` with `--no-ff`: sweep C (`lane/sweep-c`) as `7639d24`, the pre-call check
(`lane/doctor`) as `933c01b`, and the voice harness (`lane/voice`) as `3ab2a39`. **Layer for all
three: implemented and tested in simulation on this computer only.** No real model, call, audio,
carrier, hosted CI run or deployed database has ever been used; nothing here is "working in staging"
or "verified in production". Records: the reviews `stages/07_review/output/2026-11-21-sweep-c-review.md`,
`2026-11-21-doctor-review.md`, `2026-11-21-voice-loop-review.md`, `2026-11-21-voice-loop-final-recheck.md`
and `2026-11-21-voice-loop-round3-check.md`, the voice lane's hand-over
`stages/05_implement/output/2026-11-21-voice-fix2-handover.md`, and the session logs of the day.

### Recorded gates (`docs/status/gate_runs.jsonl`, written by `pnpm ci:local --record`; a local stand-in, not hosted CI)

| Commit | Result | Source |
|---|---|---|
| `7639d24` (sweep C merged), passed | `pnpm check`: 478 files, 8,145 tests passed and 1 skipped; 65 fixtures; secret scan 401 commits, 0 leaks; `pnpm test:pg`: 26 files, 111 proofs | the line the status commit `33fe2c0` wrote |
| `933c01b` (the pre-call check merged), passed | 499 files, 8,488 tests passed and 1 skipped; 65 fixtures; secret scan 402 commits, 0 leaks; 27 files, 121 proofs | status commit `bda0764` |
| `3ab2a39` (the voice harness merged), **FAILED** | the gate job failed on two timing tests, unrelated to the merge, with the machine's load near 100: `tests/unit/cli/ci_local.test.ts` (F6) and `tests/integration/db/client_crash.test.ts` (DB-1); secret scan (418 commits, 0 leaks), audit and PostgreSQL (27 files, 121 proofs) passed | status commit `da0cbbc` |
| **`da0cbbc` (the same code, re-run), passed** | `pnpm check`: 521 files, 8,849 tests passed and 1 skipped (8,850 in all); `pnpm sim:all`: 65 fixtures, 0 failed; secret scan: 420 commits, 0 leaks; `pnpm test:pg`: 27 files, 121 proofs | status commit `5a98e57` |

**Limit (registered 2026-11-21): two tests are sensitive to machine load.** The failed line above is
a case of what the section "Tests that machine load alone can fail" (D-069) already warned of: timing
tests, not a defect in the merge, stopped a gate. `ci_local.test.ts` F6 and
`client_crash.test.ts` DB-1 failed with a load average near 100 and passed when the machine was
quiet. They are not fixed. **The gate must run alone**, with no agent running tests. A passing line
taken on a quiet machine is the only one that counts.

### Sweep C (merge `7639d24`; review `2026-11-21-sweep-c-review.md`, with its re-check of fix round 1 at the end)

Verdict APPROVED WITH FIXES, then APPROVED for the gate after one fix round (`998f922`). **Closed**
(each is tested in simulation; proving command: the focused `vitest run` list at the head of the
review's findings (`tests/unit/card_redaction`, `tests/unit/safety`, `tests/unit/cli`,
`tests/unit/contact`, `tests/unit/http`, `tests/unit/number_words`, `tests/security` and the named
integration files), which the re-check ran in a copy as 56 files, 2,021 tests, all passing; the whole
suite was not run by the reviewer):

- **N1:** the card-number span finder is now linear. It gave the old finder's spans on 4,704,498 runs
  and the old text and count on 550,000 texts, with no card window left unredacted. Cost is higher on
  a run with no card (SCR-7: about 112 reads per group against 20), still linear.
- **SBD-1:** a start stream closed before it is read now ends the capture count (`greeting_events.ts`;
  `live_calls.ts` is 393 lines). **SBD-2 and SCR-1 (Medium):** the `starting` refusal now says, once:
  if the pid is not a brain, check that no brain is starting, then remove the `brain.lock.*.break*`
  files; the first draft's "or this refusal repeats" branch could put two brains on one spool
  directory (reproduced) and was removed. **SBD-3, SAC-3, H1C-4:** pinned or fixed, mutations killed.
  **SCR-3, SCR-4, SCR-5, SCR-8:** closed (pins for multi-digit groups, the greeting's close, one more
  own-property read in `number_words.ts`, a capitalised table word).
- Frozen files `tests/unit/safety/` unchanged.

**Still open after sweep C:**

- **SCR-6 (Low): the card redaction does not read a digit word glued to digits as a digit.** `card
  four111 1111 1111 1111` and `4111 1111 1111 111one` come out unchanged, the whole number stays. Same
  in the old code and the new. Found in 382 of 400,000 fuzzed texts. A queued three-role task of its
  own (card data), not done. It sits beside the existing "digits split by other words" gap.
- **BR-1, BR-3, BR-5 (the brain's interrupted streaming turn stays locked).** Found by the voice
  harness's review (`2026-11-21-voice-loop-review.md`, round 0, not fixed by any merge): BR-1 (High
  for a live call): a turn the transport walks away from stays locked (the next input is refused 409
  `turn_in_progress`) until the model next speaks or times out, and what the caller heard of it is
  lost; BR-3 (Low to medium): after `/end`, `/spoken` and `/transfer-result` answer 404 while `/input`
  answers 202 then 410; BR-5 (Low to medium): a turn that is never reported is recorded as spoken in
  full. A queued lane of its own, not started. BR-2 and BR-4 are Low and also open. No real call
  reaches this code today.
  *Closed in simulation 2026-11-24 (lane turns, `docs/sessions/2026-11-24-lane-turns.md`): a cut turn's
  model request is aborted, its lock freed and its heard prefix kept (BR-1); a late `/spoken` or
  `/transfer-result` is taken for 60 seconds after `/end` (BR-3); an unreported turn is marked
  `heard: unconfirmed` (BR-5). Proved on PGlite, a scripted model and a fake transport; no real call.*
- SCR-7 (wording of a doc comment; the reference copy under `tests/` is not walled off from `src/`)
  and SCR-9 (the merge keeps the 23 session-log lines of `d288e6c`) are information only. SCR-1's
  residue: removing a live breaker's file still gives two holders; only the operator's check prevents
  it, no code enforces it. Not checked in either round: the whole suite, PostgreSQL proofs, Linux,
  a container, a networked Postgres, a two-process run of the lock.

### `pnpm preflight` (merge `933c01b`; review `2026-11-21-doctor-review.md`)

Row: `pnpm preflight [--for live] [--expect-brain stopped|running] [--json]`, the read-only pre-call
check (`src/cli/preflight.ts`; `docs/runbooks/operations.md`, section 11). 2026-11-21: implemented and
**tested in simulation only**; it was named `pnpm doctor` in its first draft, which pnpm's own
built-in command shadowed (DR2-1, closed). Approved after two fix rounds (the last two reviews are
the "Re-check of fix round 1" and "Re-check of fix round 2 (final)" in that file); all High and
Medium findings closed. It prints names and counts, never a value, writes nothing and takes no lock.
Proving commands: its unit and integration tests (the review ran 45 files, 474 passed, 1 skipped, in
a copy), `tests/postgres/preflight_role.pgtest.ts` (10 of 10 on a local PostgreSQL 17.11 cluster as six
kinds of session) and `pnpm preflight` run once with an empty environment. Never run against a
remote server, a deployed database, a running brain in earnest, pnpm 10.33.4 (the pinned version; the
runs used 9.15.1) or Linux pid namespaces. **Registered limits (the reviewer's words, L1 to L6):**

- **L1.** Gate line: which paths count as records is a hand-kept list (`GATE_DOCUMENT_PATHS`,
  `GATE_READ_PATHS`). The test that guards it finds only paths written out as one string; a test that
  reads a file under `docs/sessions/`, `knowledge/` or `stages/*/output/` through `join(...)`, a
  template or by listing the directory is not seen, and the line would then say `pass` after a change
  the gate never ran against. No test or gate step reads those directories that way as of 2026-11-21.
  Rule: a test must not read them; if one must, add the path to `GATE_READ_PATHS` in the same commit.
- **L2.** Gate line: `pass` with "only records changed since" means the code and what tests read are
  as gated. It does not mean the whole gate would pass again: the secret scan reads every committed
  file, records included, and the command does not re-run it.
- **L3.** Role line: missing `USAGE` or `SELECT` on the sequences behind `audit_events.id` and
  `negotiation_events.id` is reported as `fail runtime_role_missing_privileges`, although PostgreSQL
  does not need them for an identity column and the brain can still store a call (shown on 17.11).
  The line checks that the grants are as `pnpm db:grant-runtime` leaves them, which is stricter than a
  call needs.
- **L4.** `pnpm preflight | true` (a reader that closes the pipe): the command ends quietly with exit
  3, but pnpm 9.15.1 then prints a Node `EPIPE` stack trace and exits 1. The trace is pnpm's. Not
  tried with pnpm 10.33.4. The runbook's "ends quietly with exit code 3" is true of the command, not
  of `pnpm` around it.
- **L5.** `config.business` gives the error's class and no failing path (it waits for `ConfigError`
  to carry its paths, wave 3); open question Q-18 is not among the business facts reported as unknown.
- **L6.** `pnpm preflight --expect-brain running`: `pass` on the lock line means `brain.lock` names a
  process that is alive on this host. It does not prove that process is the brain or that it answers;
  a reused pid passes too (runbook, section 5a).

Also open (reviewer's note, outside this change): with a table or sequence in `public` that the owner
role does not own, `pnpm db:grant-runtime` fails (`42501`) and the role line advises it anyway; worth
a line in `docs/database_roles.md`. Already in the runbook's known limits: an executable-bit-only change
and untracked files are not seen; the role line trusts the catalog it is connected to; the lock line is
the state at that moment.

### `pnpm voice:loop` (merge `3ab2a39`; review `2026-11-21-voice-loop-round3-check.md`, the corrected row)

Row: `pnpm voice:loop`, the text-level robot caller and latency harness (`src/voice_loop/`,
`src/cli/voice_loop.ts`; `docs/runbooks/voice_loop.md`). 2026-11-21: implemented and **tested in
simulation only**. Text over HTTP against the brain app built inside the test process (scripted
model, embedded database, loopback port 0) and against hostile servers on loopback. Never run against a
brain process started with `pnpm brain`, a live model, audio, a speech vendor or a carrier. A pass
requires every script to play all of its steps (`scripts_cut_short`) and the plan's totals of caller
turns, read-backs, barge-ins and mid-turn hang-ups to be reached. The scripts are the caller's half
only: nothing checks that the brain closed a silent call or asked for the keypad, and a brain
configured with fewer silence re-prompts than the default fails `silence` as cut short. With a scripted
model no latency bar is judged; the model kind is a declaration the command cannot check, so a run
declared `scripted` judges no latency whatever the brain runs. The mid-stream barge-in wait is reported
and not judged until the brain's interrupted-turn fix (BR-1). Each run makes real stored calls that
count against the brain's daily call limits (70 for `--repeat 10`: 10 with no caller id, 60 with
numbers from the 555-0100 to 0199 fictional block). The plan is checked against `--withheld-limit`,
`--calls-per-day-limit` and `--calls-per-number-limit`, which must match the brain's configuration and
cannot see earlier calls that day. A report built without the run's plan judges no totals. A black-box
harness cannot see what the brain stored for an interrupted turn. Proving commands: `pnpm vitest run
tests/unit/voice_loop tests/integration/voice_loop` (351 tests in 21 files, three runs in the
reviewer's copy) and `pnpm vitest run tests/security/import_boundaries` (622 tests in 7 files). Next:
a model key and a brain started with `pnpm brain`, then a transport adapter and the bake-off (K2). The
implementer's own row in the hand-over was the round-2 text and was not true as written; this row
replaces it.

- **VLR-26 (Low, open):** on a run that has calls answered on the brain's call-limit path, the verdict
  line lists the totals those calls excused as "not in the plan"; the check lines give the true reason.
  No verdict is affected (the run already fails `brain_call_limit_reached`).
- **VLR-27 (Low, open):** repeated `--script` names within a pass get the same provider call id; the
  brain resumes the second call and the run fails `failed_calls` ("CallResumed"). It fails closed with
  an honest message. Name each script once and use `--repeat`.
- **A third fix round** was authorised by the coordinator after the final re-check (NOT APPROVED, new
  High VLR-21: a call ended before its script reached its point still counted as completed), beyond
  the usual two rounds, limited to VLR-21 to VLR-25 (**FOR BOBBY TO CHECK**: the usual limit is two fix
  rounds). The check found VLR-21, 22, 23 and 25 closed (VLR-24, the hand-over's record, closed in
  part); 20 mutants of the reviewer's own, all killed.
- Not checked: any brain process, live model, audio or staging brain; any latency figure from a quiet
  machine; whether a real brain can emit `voicemail` or a connected transfer before a script's last
  step.

### Not merged: state in the lanes (nothing here is on `k1/kernel` except where said)

- **Wave 3 (`w3/policy`).** Tasks 1, 2a, 4, 3a and 3b are done in the lane. Task 2a was closed with
  four limits (L-2A-1: an unknown configuration key is shown as typed only when it is 1 to 40 lower-case
  ASCII letters or `_`; L-2A-2: the import rule for the brain app covers `src/` only; L-2A-3, Medium:
  the YAML library's warnings print the source line on stderr, values included; L-2A-4: three
  properties of the configuration error line held by no test; wording in
  `stages/07_review/output/2026-11-21-w3-task2a-final.md` on `w3/policy`). The 3a/3b commit says the
  warnings are kept off stderr (T2A-16). The 3a/3b security review (`2026-11-21-w3-task3ab-security-review.md`
  on `w3/policy`) is APPROVED WITH FIXES: **T4-1 (a spoofed caller ID could list, move or cancel an
  appointment) is closed on the call in the lane**, no High; **T3-1** (the owner's task reads as if the
  customer on record asked, so a spoofed line can still get a change made through the owner) and
  **T3-2** (after a tier-3 result the model may say the change was made, and nothing stops it) are
  Medium, open, carried to tasks 5c, 5e and 7 and both to be fixed before any real call; seven Low
  findings (T3-3 to T3-9) go to a fix round. Tested in simulation in the lane; not merged.
  **On `k1/kernel` itself T4-1 and L-13 remain OPEN** until `w3/policy` merges; a real-call server
  refuses to start with scheduling on.
- **The claim-time planner (`lane/claim`).** Round 2 reviewed: APPROVED WITH FIXES (one last round);
  **CLM-15 (High)** (an opt-out naming another contact, sent from this contact's address in a form
  with no normal form, is dropped and the message goes) and **CLM-16 (High)** (rule C3(c) has no
  bound: one un-attributable event holds every contact the facts reader hands it) are open; six
  Medium findings, CLM-17 among them (one confirmation per STOP holds per contact, not per STOP).
  Review: `2026-11-21-claim-planner-security-review-round2.md` on `lane/claim`. Last round running.
  Wired to no queue and no sender; nothing is exposed.
- **Speech rendering (`lane/speech`).** First review NOT APPROVED; fix round 1 is done and its
  re-check is running. Not wired to a transport or the brain.
- None of the three lanes' code has met a real model, call or carrier.

## Findings from the 2026-11-14 reviews: what is open on this branch (2026-11-15)

Seven independent reviews ran on the second computer (`stages/07_review/output/2026-11-14-*.md`). The
table lists each finding and its state **on this branch**. A fix that exists only on a task branch that
was never pushed from the second computer is "ruled, not yet on this branch": do not read it as done.
"Open" means no merged change touches the code the finding names (`git diff --stat 35252fc 10940bd -- src`
shows only the money, lead, task and simulator-schema files). Findings fixed by `r2-money-leads` (CORE-3, 4, 5,
6, 7, 10) are described in the section above and are not listed.

| ID | Severity | Finding | State here |
|---|---|---|---|
| CORE-1 | Critical | Both model adapters send `temperature`; the provider's reference is documented to refuse it, so every real call could fail | **Closed in the code on 2026-11-17.** *Earlier state (2026-11-15), kept as written:* "Open. Ruled (D-025), not on this branch." *Now:* neither model adapter sends any sampling parameter (requirement ME-1; lane A, `rebuild/model-edge`, final lane commit `5115e20`, merged with its fixture fix as `f73cf15`). Thinking and effort are set per model from a capability table (`src/adapters/llm/anthropic_models.ts`); an unknown model id gets the most conservative request. Independent review (`stages/07_review/output/2026-11-16-model-edge-review.md`): APPROVED WITH FIXES after two fix rounds, every finding closed. Proving command and recorded result: `pnpm ci:local --record` on the clean tree at `9f44e06`, exit 0, complete: 320 test files, 5,802 tests, 65 fixtures; secret scan 242 commits, no leaks; audit passed; 9 files, 46 PostgreSQL proofs (`docs/status/gate_runs.jsonl`). **Layer: implemented and tested in simulation against a local fake of the provider.** Never run against the real API, so whether the provider accepts the request is not known. Still open and registered: see the 2026-11-17 section below (what rests on the reference alone) |
| CORE-2 | Medium | The adapter never reads `stop_reason`; a refusal or a length cut is treated as a normal finish | **Closed in the code on 2026-11-17.** *Earlier state (2026-11-15), kept as written:* "Open. Ruled (D-025, D-031: only a clean stop is acted on; an unterminated tool block is unusable), not on this branch." *Now:* only a clean stop (`end_turn`, `tool_use`) is acted on; every other, missing or unknown stop reason is an unusable response and nothing held is released (ME-4); a duplicated tool block, a clean response with no visible text and no tool call, and a refusal each have a rule (MR-2, MR-3, MR-1; a refusal is never retried by the loop). Review, lane, commits and proving command as for CORE-1 (recorded run at `9f44e06`). **Layer: tested in simulation only.** Registered, not fixed: MR-12 (text before the first tool call is spoken before the stop reason is known), MR-14 (the confirmation flow can leave the history ending with an assistant message) and a turn that code handled can still end with nothing said to the caller (two of four fixtures); see the 2026-11-17 section |
| CORE-9, SEC-1 | High, Medium | The PostgreSQL pool has no `error` listener and no timeouts (`src/db/client.ts` line 44): an idle-connection error can crash the brain, a hung database blocks a turn without limit | **Closed in the code on 2026-11-17.** *Earlier state (2026-11-15), kept as written:* "Open. Ruled (D-031: read deadline, health recovery, maintenance timeout for the start-up migration), not on this branch." *Now:* every connection has an error listener for its whole life and a connection error is a typed error, not a crash; every connection and statement is bounded by the `DATABASE_*_MS` settings (`docs/database_roles.md`); driver errors are cleaned at the client's boundary; a connection the client marked lost is always destroyed instead of going back into the pool (lane B, `rebuild/db-edge`: fix round 2 `f506713` merged as `9df62d4`; follow-up `f9c3690` merged as `0732f92`; pool fix `412a2e3` merged as `1f15b82`). Independent review (`stages/07_review/output/2026-11-16-db-edge-review.md`): APPROVED WITH FIXES, nothing above Low on re-review; the reviewer could not hang, crash or corrupt the turn path on fake servers and a local PostgreSQL 17 server. Proving commands and recorded results: `pnpm ci:local --record` at `fc5c202`, exit 0, complete: 337 files, 5,964 tests, 65 fixtures, `pnpm test:pg` 12 files, 65 proofs; again at `31d9702`: 343 files, 6,785 tests, 65 fixtures, 12 files, 65 proofs. The pool fix itself was proved in its lane (`pnpm test:pg` 13 files, 70 proofs on the second run; `pnpm check` exit 0, 344 files, 6,793 tests); that run is not a line in `gate_runs.jsonl`. **Layer: tested in simulation and on a local PostgreSQL 17 server on one computer; never on a deployed database.** The real brain and admin servers were never started (that needs a key and the login file, which only Bobby creates). Registered, not fixed: DR-2, DR2-2, DR2-4, DR-13, DR-14, DR2-6 and the rest listed in the 2026-11-17 section |
| CORE-8 | Low | The no-double-booking exclusion constraint ignores `buffer_minutes` under concurrency | Open |
| CORE-11 | Low | `hours.weekly` is validated and never read | Open |
| SEC-2, SEC-3 | Medium, Low | Withheld caller IDs count toward the shared daily cap and can put every caller on the fallback; 20 calls spoofing one number cap that customer | **Closed in the code on 2026-11-17, with one pinned limit.** *Earlier state (2026-11-15), kept as written:* "Open. Ruled (D-030: a separate withheld bucket, one owner task when a cap first trips; the spoofing limit pinned as known), not on this branch." *Now:* withheld caller IDs have their own daily bucket (`limits.max_withheld_calls_per_day`, default 50) and count in no other; the shared and per-number caps count every stored row of their bucket in the rolling 24 hours whatever its start time (CR-1, CR-2); one owner task per cap per 24 hours when a cap trips; every limit is checked at configuration load and again at run time (lane E, `rebuild/caps`: round 3 code `6142497`, merged as `4f230ff`). SEC-3 (20 calls spoofing one number cap that customer for 24 hours) is **not fixed**: it is pinned as a known limit by a test (CAP-5). Security review (`stages/07_review/output/2026-11-16-w2-r3-caps-and-scope-review.md`): three rounds; the last verdict on the code is APPROVED WITH FIXES (the fix was documents, CR3-3). Proving commands and recorded results, in the lane on the kernel branch with the pool fix (`b61773a`, the coordinator's own run): `pnpm boundaries` printed `import boundaries: ok`; `pnpm test:pg` 17 files, 87 proofs; `pnpm check` exit 0, 353 files, 6,901 tests; `pnpm sim:all` 65 fixtures. On real PostgreSQL as the runtime role the reviewer ran 120 rounds of 30 concurrent calls with a limit of 3 and never saw more than 3 reach the model. **Recorded gate run on the merged tree at `4f230ff` (`pnpm ci:local --record`, 2026-11-17): exit 0, complete; 353 files, 6,901 tests, 65 fixtures; 17 files, 87 PostgreSQL proofs.** **Layer: tested in simulation and on a local PostgreSQL 17 server on one computer; a real runtime-role login was not tested (invariant 12).** Registered, not fixed: CR-5 to CR-8, CR2-2, CR2-4 to CR2-7, CR3-1, CR3-2, CR3-4; see the 2026-11-17 section |
| SEC-4 | Medium | `contact:delete --confirm` leaves already-imported spool records (name, email, address, transcript) in the spool file and still reports the data deleted | Open (reported by reading and a probe by the reviewer; not re-run here) |
| SEC-5 | Low | Erasing the contact who owns a line also blanks other contacts' calls, turns and leads made from that line | Open |
| SEC-6 | Low | The embedded database's files are created 0666 and its directories 0755 | Open |
| SEC-7 | Low | Some single-input card forms are not redacted; an expiry and a bare security code never are | Open |
| SEC-8 | Low | The import-boundary check can be bypassed in nine ways; no owner code exists, so nothing is reachable today | **Closed in the code on 2026-11-17, as a static check with a stated limit.** *Earlier state (2026-11-15), kept as written:* "Open. The check on this branch is still the old one (`scripts/check_import_boundaries.ts` unchanged since `35252fc`). A rewrite (D-030, task `r3`) was not approved on its first review and is not on this branch; D-030 also rules a runtime check that `createCallSession` and `buildBrainApp` refuse a non-public registry, not on this branch." *Now:* the check is an entry point plus files under `scripts/import_boundaries/` (lane C, `rebuild/boundaries`, last round `7302731`, test fix `1060719`, merged as `13fa887`). It reads every file twice (the parser that runs the code, and a lexer) and applies its rules to the union; it has a rules table and a per-layer package allow-list; under `src/` only `.ts` modules are allowed. The run-time half is in the caps lane: `createCallSession` and `buildBrainApp` refuse anything but a genuine registry whose scope is the unchangeable `public` (RS-1 to RS-5). Review: three rounds (`stages/07_review/output/2026-11-16-boundary-check-review.md`); SEC-8.1 to 8.9 and RB-2 to RB-12 closed. Proving commands and recorded result: `pnpm boundaries` prints `import boundaries: ok` on the merged kernel branch; `pnpm ci:local --record` at `31d9702`, exit 0, complete: 343 files, 6,785 tests, 65 fixtures, secret scan 261 commits, no leaks, 12 files, 65 PostgreSQL proofs. **Layer: tested in simulation.** What a static check cannot see is stated in full in the 2026-11-17 section; D-030's run-time control exists for it. The last round (BR3-1 to BR3-6) was checked by the coordinator's own run of the reviewer's two High fixtures, not by a fourth review |
| SEC-9 | Low | With `DATABASE_URL` unset every command silently uses the on-disk embedded database; only `seed` checks `NODE_ENV` | Open |
| W2-1 | High | A proposal made after `/end` is left pending for good and no owner task names it (safe, not live) | **Closed in the code on 2026-11-17.** *Earlier state (2026-11-15), kept as written:* "**Open.** Ruled (D-027, task 15), not on this branch. Blocks closing wave 2". *Now:* after the end nothing is proposed, executed or emitted (EC-2); `propose` refuses an ended call with `call_ended` under the call's lock (EC-3); a pending action on an ended call is closed at the end, by the start-up pass and by the idle sweep, each leaving one owner task (EC-4); a commit refuses an ended call under the call's lock (EC-14). Lane D, merged into `k1/kernel` as `b8ac220`. Review: "The end of a call (task 15) has no High finding": on real PostgreSQL 150 races of `propose` against the end, 120 of a confirmation against the end, and later 300 more of a confirmation against the end left no proposal pending for good and nothing committed after the end (the re-review of round 2 and the final scoped check of round 3 in `stages/07_review/output/2026-11-16-w2-13r-outage-review.md`). **Layer: tested in simulation (embedded database) and on a local PostgreSQL 17 server on one computer; never a real call, a real model, hosted CI or a deployed database.** The recorded gate on the merged tree is in `docs/status/gate_runs.jsonl` (see the call path section). Wave 2 is still not called closed, because of HR-1 |
| W2-2 | Medium | An agreed booking whose slot is lost at commit, followed by a hang-up, leaves no task naming the booking | **Closed in the code on 2026-11-17 (EC-5, pinned; the review records do not name W2-2 itself).** *Earlier state, kept as written:* "**Open.** D-027 rules it (unfinished business at call end), not on this branch". *Now:* an agreed booking or move whose slot was lost at commit is unfinished business at call end, unless a later action of the same tool was confirmed: one task naming the slot (the slot's time may appear in the task; caller names and purposes may not). Lane D (`b8ac220`); proofs in `stages/04_failing_proof/output/2026-11-16-w2-15r-end-of-call-proofs.md`. **Layer: tested in simulation (embedded database) and on a local PostgreSQL 17 server on one computer; never a real call, a real model, hosted CI or a deployed database.** |
| W2-3, W2-4 | Low | A shorter embedded report that throws a non-outage error leaves the earlier wait standing; owner task texts can contradict what was stored | **Closed in the code on 2026-11-17 (EC-6 and EC-7, pinned; the review records do not name W2-3 or W2-4 themselves).** *Earlier state, kept as written:* "Open; D-027 rules 'an owner task never contradicts the stored record', not on this branch". *Now:* a "not heard" report that cannot be stored still clears the wait (EC-6); a task that a later outcome made untrue is rewritten, checked by a small checker that compares task text with the stored rows (EC-7); the "did not run" task is raised only for skipped tools that write (EC-11, ER-4). Lane D (`b8ac220`). **Layer: tested in simulation (embedded database) and on a local PostgreSQL 17 server on one computer; never a real call, a real model, hosted CI or a deployed database.** |
| R13B-1 | High | A later non-urgent spool record for an already-imported call is deleted unseen | **Closed in the code on 2026-11-17.** *Earlier state, kept as written:* "**Open.** Ruled (D-024, task 13c), not on this branch". *Now:* a record is applied by the digest of its content, not by its id, and a line is removable from the file only when its own digest was applied; a later attempt for an imported call is merged into the call by turn id (OP-1, OP-2). Reviewer round 1: R13B-1 closed; five concurrent replays on real PostgreSQL gave one import per record, each turn once, one urgent task, one callback task. Lane D (`b8ac220`). **Layer: tested in simulation (embedded database) and on a local PostgreSQL 17 server on one computer; never a real call, a real model, hosted CI or a deployed database.** |
| R13B-3 | High | Replay drops every outage turn when the call row already has turns (an emergency turn can be missing from the stored transcript) | **Closed in the code on 2026-11-17.** *Earlier state, kept as written:* "**Open.** D-024, not on this branch". *Now:* replay files a record's turns by the id each carries, so a call that already has turns gets the ones it lacks, and an emergency turn captured during the outage is stored and raises the urgent task (OP-1, OP-11, OP-25). Reviewer round 1 closed it; the id rule held under every attack in the last scoped check of round 4. Lane D (`b8ac220`). **Layer: tested in simulation (embedded database) and on a local PostgreSQL 17 server on one computer; never a real call, a real model, hosted CI or a deployed database.** |
| R13B-2, 4, 5, 6, 7, 8, 9 | Medium to Low | Compaction can discard an append the brain already synced; half a card number stays in the transcript when an outage splits it; a card split over two fallback answers becomes the callback phone; a simulated start can land on a real row; a valid record after a torn line becomes a corrupt line; two concurrent replays can import one record twice; input after the transport's end is dropped unscreened | **Closed in the code on 2026-11-17, with registered residue.** *Earlier state, kept as written:* "**Open.** All ruled in D-024 (task 13c), not on this branch. The review of task 13c itself (`2026-11-14-w2-t13c-review.md`, commit `04eab3f`) is not approved: four ways to lose a caller's words remain". *Now* (lane D, `b8ac220`; five reviews of the rebuilt lane, the last "approved with fixes"): R13B-2 compaction keeps later appends (a rewrite lock; the old file is kept linked across the rename and its tail copied; OP-3); R13B-4 half a card is redacted in every store when the session held the earlier row, and the model's read-back of it is masked (OP-4, OP-13); R13B-5 a number withdrawn as card digits reaches no store from any attempt, and card digits never stay as an unverified phone once proven part of a card (OP-12, OP-30); R13B-6 a simulated record, start or session never lands on a real row, and the reverse is refused (OP-5, OP-18); R13B-7 a newline guard on append and each rewrite cut at its last line break (OP-6); R13B-8 one import per record under an advisory lock inside the import transaction, on real PostgreSQL too (OP-7); R13B-9 input after the end is screened and kept (OP-8; over HTTP 202 inside the grace period, then 410, EC-8). Residue that stays registered: a card split between two sessions of one call (KL-1, KL-2), a card split three ways (O-1), and a caller who says only twelve card digits and hangs up (see the call path section). **Layer: tested in simulation (embedded database) and on a local PostgreSQL 17 server on one computer; never a real call, a real model, hosted CI or a deployed database.** |
| F1 | not rated | The owner task "A request did not go through on the call" (`src/tools/registry.ts`, `kind: "callback"`, `match: "kind_and_title"`) can be overwritten by a later callback task write that uses the default match (`kind` only), from `src/receptionist/model_turn.ts`, `src/receptionist/fallback_flow.ts`, `src/services/spool_replay.ts` and `src/tools/public/request_callback.ts`. Found by the first computer's triage review; not found by the second computer's reviews | **Closed in the code on 2026-11-17.** *Earlier state, kept as written:* "**Open.** Waits for task 13c, which rewrites two of those files". *Now:* the four writers named, and the replay's callback task (`src/services/spool_import.ts`), each pass `match: "kind_and_title"`, so each keeps its own task (OP-10, every order of the writers). Review: "F1 closed (the mutation back to matching on kind alone is caught)". Lane D (`b8ac220`). **Layer: tested in simulation (embedded database) and on a local PostgreSQL 17 server on one computer; never a real call, a real model, hosted CI or a deployed database.** |
| F2 | not rated | An unknown tool name could be written into the append-only audit table: `tool_unknown` stored `attempted_name` when the model's tool name looked like a tool name | **Fixed on this branch 2026-11-15** (D-044; `b9d9e94`, `56728a4`, `c7ac7f2`, `5144d56`): the row carries the name's length and the scope only; independent review approved (`stages/07_review/output/2026-11-15-f2-unknown-tool-name-review.md`). Simulation only. No scrub exists for rows written before the fix (no real database has ever existed) |
| F2-R2 | Low | A tool name that is not a string is not refused by the model adapter; `String(name)` in `src/tools/registry.ts` can then throw before any audit row is written, and the turn ends in an error instead of the controlled fallback. Older than the F2 fix; the real provider API returns names as strings | **Partly closed on 2026-11-17.** *Earlier state (2026-11-15), kept as written:* "Open; carried to the model-edge task (its branch is not on this computer)." *Now:* the model adapter stops a tool name that is not a string before it reaches the registry (implementer's record, `stages/05_implement/output/2026-11-16-model-edge.md`; the review found hostile streams end in the adapter's typed error only). `src/tools/registry.ts` still coerces a name with `String(name)`: it is on the sweep list below, so a non-string name that reached the registry by another route would still throw before an audit row. Simulation only |
| F2-R5 | Info | An unknown tool name stays in the in-memory history of the call, which is sent back to the model provider on later turns, and the development chat command prints it. Neither is stored | Accepted; registered |
| HYG-1 | Low | No CI and no pre-commit hook; `pnpm secrets` is outside `pnpm check` | Partly answered 2026-11-15 (D-046): `.github/workflows/ci.yml` runs `pnpm check`, `pnpm sim:all`, the secret scan, `pnpm audit` and `pnpm test:pg` on push and pull request; its structure is pinned by `tests/security/ci_workflow.test.ts` (37 tests) and it was independently reviewed (`stages/07_review/output/2026-11-15-ci-workflow-review.md`, APPROVED after one fix round). **Implemented only: no step of it has ever run on GitHub.** It was pushed on 2026-11-15 (run 43804262695), and GitHub started none of its four jobs: the account's Actions billing refused them ("recent account payments have failed or your spending limit needs to be increased"). No step has ever executed on GitHub; pnpm 10.33.4 has still never run this repository. Only Bobby can settle the billing (invariant 8). Still open: no pre-commit hook; no process for bumping the pinned actions, gitleaks and image |
| HYG-10 | Low | `.env.example` lists the retired `ADMIN_PASSWORD` as required and omits `ADMIN_LOGIN_FILE`, `BRAIN_HOST`, `BRAIN_PORT`, `REPLY_JUDGE_MODEL`, `REPLY_JUDGE_TIMEOUT_MS` and the four names read from `process.env` | Open (confirmed by reading `.env.example` on 2026-11-15; this session may not edit it). *Added 2026-11-17 (DR-8):* the `DATABASE_*_MS` settings, `LLM_EFFORT`, `REPLY_JUDGE_EFFORT` and `LLM_REFUSAL_FALLBACKS` are also absent from it; `.env.example` stays Bobby's file |

Also open from the 2026-11-12 round-2 reviews and missing from the table below until now (definitions
in `stages/07_review/output/2026-11-12-phase1a-security-review-round2.md` and the verdict
`stages/06_verify/output/2026-11-12-phase1a-verdict-round2.md`): **R2-L1** (the floor is still bracketable
through `target_below_floor`; partly under O-3); **R2-L4** (argument redaction skips non-string carriers
and UUID-shaped strings; cited by T-08); **R2-L5** (residual guard and redaction gaps); **F-R2-04** (a card
over three turns), **F-R2-05** (digit words with fillers), **F-R2-06** (a labelled CVV without a card):
these three belong with O-1; **F-R2-07** (a symlinked login file is accepted; same family as R2-L6).
**F-R2-08** (a `/spoken` report for another turn overwrote that turn's stored text) is closed in the code
by wave 2 task 8: a report must be a word-prefix of what the turn emitted and the stored text is the
covered emitted words (`src/receptionist/spoken_report.ts`, `applySpokenReport`); not re-run against a
real transport. **F-R2-09** (stale README) is the subject of this documents pass. Two remote branches,
`origin/cursor/improvement-plan-5123` and `origin/cursor/improvement-plan-87da`, each add
`docs/IMPROVEMENT_PLAN.md` and are not merged; the second computer checked the claims in them
(`2026-11-14-outside-plans-verified.md`: 64 of 83 true, 5 false).

## Working (tested in simulation on this machine, at `e125ddd`)

| Capability | Proof | Note |
|---|---|---|
| Whole gate: format, lint, types, import boundaries, all tests | `pnpm check` (exit 0, 90 files, 1573 tests, in a fresh clone by the verifier) | About 90 s here under load |
| Simulated calls covering the spec's scenarios | `pnpm sim:all` (49 passed at `e125ddd`; 65 passed at `df69d1f`, wave 2) | The model is **scripted**: this proves the server around the model, not a model |
| No double booking, append-only audit, idempotency | `pnpm exec vitest run tests/integration/db` | PGlite only |
| A caller cannot reach owner tools, or another customer's records by stating their phone or email | `tests/security`, `tests/regression/b_contact_takeover.test.ts` | Holds for callers who do not spoof caller ID; see O-2 |
| Negotiation: floor not recoverable by the round-1 probing attack; accept only at or above target, and never above list (an offer above list is accepted at list, D-026, 2026-11-15); always a proposed agreement for the owner | `tests/regression/negotiation_floor_probe.test.ts`, `tests/security/public_scope.test.ts`, `tests/unit/pricing/r2_offer_above_list.test.ts` | See O-3 for a remaining signal. Negotiation is disabled until an owner-approved policy exists |
| Confirm before commit, only after the read-back was reported spoken | `tests/unit/confirmation`, fixtures `confirm_before_read_back_heard`, `heard_read_back_keypad` (wave 2: code speaks the read-back; the reply check or the keypad commits) | A transport must report `/spoken`; a dishonest transport defeats it |
| Brain HTTP API: token auth, exact route list, streaming | `pnpm exec vitest run tests/integration/http` | In-process, plus one localhost socket test |
| Inspection UI: auth on every route, read-only, escaped output | same command | In-process only. See "Inspection login" |
| Model failure → fallback → callback task; database down → spool → replay once | fixtures `llm_outage`, `db_outage`; `tests/integration/cli` | *2026-11-15:* the replay half is **not approved** on re-review (R13B-1, R13B-3 and others; see "Findings from the 2026-11-14 reviews"); *2026-11-17:* rebuilt and merged as `b8ac220`, approved with fixes, tested in simulation and on a local PostgreSQL 17 server only (section "2026-11-17: the call path rebuilt"); a model failure of the kind CORE-1 describes has never been seen with a real provider |
| Secret scan over history, dependency audit | `pnpm secrets` (exit 0), `pnpm audit --prod` (no known vulnerabilities) | Secret scan is not part of `pnpm check`. *2026-11-15:* the second computer's hygiene scan reports one moderate esbuild advisory (GHSA-67mh-4wv8-2f99), reached only through the development tool `drizzle-kit`; its `pnpm secrets` run on 2026-11-14 was exit 0 over 155 commits. This computer has not re-run either |

*Added 2026-11-15.* This table is dated at `e125ddd` and its figures are as then observed. The latest
gate figures recorded in this document are the first computer's at `df69d1f` (wave 2 section) and the
second computer's are in its session log; **no gate result at the merged head `177390c` is recorded
here**. The first-computer commits since `35252fc` change documents only, so the merged head's code is
the second computer's `10940bd`.

## Open findings (not fixed on `main`)

Rows O-3, O-6, O-7 and O-8 were amended on 2026-11-13 to say what wave 1 implemented on
`k1/kernel`. "Not yet independently verified" means exactly that: see the wave 1 section for what
was reviewed. O-1, O-2, O-4 and O-5 are unchanged and belong to waves 2 to 4.

| ID | Severity | Finding | Source |
|---|---|---|---|
| O-1 | High | *Superseded 2026-11-22 (D-082) and 2026-11-25 (lane `card`): the parts are joined across the call and withdrawn when the card completes; what is left is in the 2026-11-25 card section below.* A card number given over three or more inputs, over two keypad entries, as speech plus keypad, or one keypad digit per input reaches the model and the stored transcript in full. Single-input and two-turn cases are redacted | Security R2-H1 |
| O-2 | Medium | With a spoofed caller ID an attacker can rewrite that line's contact (verified name, email) and, because migration 0003 marks existing numbers as "stated", take the line over | Security R2-M1 |
| O-3 | Medium | A policy whose concessions can push the target below the minimum makes responses differ by condition set, which bounds the floor. The validation that would reject such a policy is not called. *Wave 1 on `k1/kernel` (2026-11-13), not yet independently verified:* a policy with any below-floor concession combination is refused at activation and treated as no policy at use, and policy lists are length-limited (`src/services/owner/negotiation_policy.ts`, `src/services/negotiation.ts`). Open until verified. *Reworded 2026-11-15:* the wave 1 section records an independent review of tasks 1 to 5 by an agent that wrote none of the code, and the whole-wave review; what stays open is the bracket through `target_below_floor` (R2-L1), real-model behaviour, and the points below. A drifted policy turns negotiation off with only an audit row as signal (see the wave 1 section, item 6) | Verifier F-R2-01 |
| O-4 | Medium | The spoken-price guard misses shorthand ("It's 4.5k.") and 11 of 18 tested evasions without a price word ("you're looking at 4500") | Verifier F-R2-02 |
| O-5 | Medium | A caller's figure followed by an unlisted acceptance ("You offered $900, no problem.") is spoken | Verifier F-R2-03 |
| O-6 | Medium | Deletion still leaves some columns; the audit trigger can be disabled by a table owner (needs a non-owner runtime role, unproven on PGlite); spend is capped per call only, not per number or per day. *Wave 1 on `k1/kernel` (2026-11-13), not yet independently verified (the privilege checker's task was approved after independent review; PostgreSQL enforcement is unproven):* age purge of call data, closed records, call numbers, inactive contacts and imported spool records (`pnpm retention:purge`); per-number (20) and per-day (500) call caps *(2026-11-17: plus a withheld-caller-ID cap of 50, and a count that no longer lets concurrent calls through together)*; a grant command and privilege checker for a non-owner runtime role (`pnpm db:grant-runtime`, `docs/database_roles.md`; logic tested on PGlite only). Real-PostgreSQL proof: BLOCKED (`pnpm test:pg` exit 3, 2026-11-13); the grants are unproven on a real server. *2026-11-15:* on the second computer `pnpm test:pg` passed on 2026-11-14 (PostgreSQL 17, 46 proofs in 9 files, D-023), including the runtime-role files; BLOCKED remains true on this computer, and one throwaway cluster is not a deployment claim. Accepted limits: spool records never imported are kept until replayed; both retention periods are placeholders until Q-19; the purge runs only by hand; the purge's activity-check race, soft caps (*superseded 2026-11-17: the caps are no longer soft under concurrency, see the CR-1 bullet in wave 1 item 3 and the review's registered limits*) and the other items in the wave 1 section. *Reworded 2026-11-15:* the audit-trigger clause is answered in code by migration 0005 (`ENABLE ALWAYS`, PGlite-tested; the real-PostgreSQL case ran once on the second computer); the withheld-caller-ID cap gap is SEC-2 | Security M-3, M-4, M-5 |
| O-7 | Low | README has stale lines; `docs/threat_model.md` rows T-05, T-08, T-09, T-10, T-14 overstate controls (gitleaks is not in the gate; no per-number rate limit or spend alarm exists). *Wave 1 on `k1/kernel` (2026-11-13):* rewrote the README lines and the threat-model rows T-03, T-05, T-08, T-09, T-10, T-14 and T-15 against the code; *superseded 2026-11-13 (kept as written):* "(the read by someone who did not write them is pending)"; *current:* the documents were read against the code by an independent agent and approved after one round of corrections (session log); the wave-close pass has its own read. *2026-11-15:* the second computer's documents audit (`stages/07_review/output/2026-11-14-docs-audit.md`, 135 items, written against `35252fc` before it saw the first computer's rewrite) and the merged code of that computer's tasks made a second truth pass necessary; it is this pass | Both round-2 reports |
| O-8 | Low | Two test gaps where a mutation survived (N06, N11). *Wave 1 on `k1/kernel` (2026-11-13):* added tests for the two gaps (N06, N11); mutant runs by a reviewer are in `docs/sessions/2026-11-13-k1-build-continued.md`. Not yet independently verified at wave close. *Reworded 2026-11-15:* the mutant runs of task 4 were made by an independent reviewer in a scratch clone (`docs/sessions/2026-11-13-k1-build-continued.md`, Task 4 review); the two gaps are closed by tests | Verifier round 2 |
| R2-L2 | Low | The admin login has a per-address bound on failed attempts and in-flight scrypt checks, but no global bound on concurrent scrypt checks (`src/http/admin/auth.ts`, the check at lines 40 to 70) | Security round 2 |
| R2-L3 | Low | Migration 0003's backfill marks every existing number `stated`, so a pre-migration customer gets a new contact and their old appointments become unreachable (`src/db/migrations/0003_identity_binding_and_read_back_spoken.sql`, the `UPDATE "contacts"` statement). It matters for any import | Security round 2 |
| R2-L6 | Low | The login-file trust check is mode-only: no uid, parent-directory or no-follow check (`src/http/admin/login_store.ts`, `readLoginFile`, the `0o077` mode test at line 198) | Security round 2 |

The agreed fixes are written as spec supersessions (last block of the spec) and were
about to start when the session ended (2026-11-12). Update 2026-11-13: wave 1 of them is
implemented on `k1/kernel` as described above. Update 2026-11-15: decision D-014 changed the route
(the LLM-first kernel); the design (`docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`)
says the `wip/round2-remediation` branch is not merged and only some of its tests may be reused. The
branch (`a42abfd`) exists on origin and is not an ancestor of `main` or of `k1/kernel`.

## Inspection login

Only Bobby creates the username and password (`CLAUDE.md` invariant 12). `pnpm
admin:set-login` is interactive and TTY-only; `pnpm admin` refuses to start without the
login file. **No one has run the setup command and no check of the new login on a real
socket or in a browser has been made**; an earlier browser walk covered the overview
page only, with the retired mechanism. Honest limit: this is a procedural control.
Anyone with access to the files can write the login file directly.

## Implemented, never run against the real thing

| Item | State | What unblocks it |
|---|---|---|
| Anthropic model client (`src/adapters/llm/anthropic.ts` and its split files) and reply judge (`src/adapters/reply_judge/anthropic.ts`) | **Still never run against the real thing.** Contract-tested against a local fake server only; neither request has ever reached a real model. *Superseded 2026-11-17 (kept as written: "Both still send `temperature` on this branch ... D-025 is ruled and not on this branch"):* neither adapter sends any sampling parameter, only a clean stop is acted on, thinking and effort are set per model, and tool definitions are strict (lane A, D-054; section "2026-11-17"). Whether the provider accepts the request is not known | A model key (approval: cost) |
| `pnpm chat`, `pnpm eval:live`, `pnpm brain` | Wiring tested with a scripted model; refuse to start without a provider | A model key |
| Real PostgreSQL | **Still never run against a deployed server.** Superseded 2026-11-17 (the earlier text of this row said no test had run on it, that the pool had no `error` listener and no timeouts, and that on this computer `pnpm test:pg` was BLOCKED; it is kept in the older sections above): `pnpm test:pg` runs on this computer against a local PostgreSQL 17 test server (D-045); the last recorded result, as first written, was 12 files, 65 proofs (`docs/status/gate_runs.jsonl`, `31d9702`); *updated 2026-11-18:* the last recorded line is for `0590587`: 26 files, 111 proofs. The pool has an error listener on every connection and every connection and statement is time-bound (CORE-9 closed in the code, lane B). One computer, loopback only | A deployed or managed PostgreSQL 15+ instance and a test run against it |
| Messaging (SMS, email, payment links) | Outbox only; nothing can be sent. *Superseded 2026-11-24:* SMS, WhatsApp and email senders exist behind `MessageSender`, with a delivery worker (`pnpm deliver`), all off by default and tested on local fakes; no payment link exists. Nothing has reached a provider (FL-9 to FL-20) | Provider, consent wording (Q-21), approval |

## Not built

*Phase names corrected 2026-11-15.* This table was first written with the 2026-11-12 numbering (1b, 2,
3, 4). The approved roadmap is section 6 of `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`
(K1 kernel and truth pass; K2 live receptionist; 3 owner agent, D-016; 4 follow-up engine; 5 resale
desk; 6 back office and website), changed by D-029 (phase 4 becomes transactional, relationship and
campaigns). The old label is kept in brackets. *Superseded 2026-11-24:* `CONTEXT.md` now shows the phase table with true states; the dated notes in the rows below say which are no longer "not built" and what each still lacks (section "2026-11-24: the finishing lanes").

| Item | Phase |
|---|---|
| Telephony, speech recognition, speech synthesis, any voice transport adapter. The seam is the brain HTTP API; no adapter code exists | K2 (was 1b). *Superseded 2026-11-24:* `src/adapters/carrier`, `src/http/carrier` and `pnpm carrier` exist, off by default, tested on local fakes only; the test phone (`src/http/phone`) and the local voice box (`scripts/voicebox/`) exist for the test drive. Never a real call (FL-9 to FL-20) |
| Measured voice latency, interruption quality, recognition accuracy. The only timings are text-level and brain-only with a scripted model: the in-process tests of `pnpm voice:loop` (row dated 2026-11-21), which judge no latency bar for a scripted model. No timing of a live model, of audio or of a carrier exists | K2 (was 1b) |
| Call transfer and voicemail on a real carrier (the session only emits the actions) | K2 (was 1b). *Superseded 2026-11-24:* the carrier code takes both, in simulation only (FL-9 to FL-20) |
| Live evaluation of a real model on the fixtures (and of the reply judge) | end of K1, the truth pass (needs a model key from Bobby); was 1b |
| Owner agent: a private voice and text agent for the owner, reached over a channel that proves who is talking (D-016). No owner tool registry, no `src/tools/owner`, no `src/owner` | 3 (was "owner-only voice endpoint", 2). *Superseded 2026-11-24:* all three exist (`pnpm owner`, `pnpm owner:server`, the Assistant page, the approvals desk, the Mac driver); never run with a live model, a microphone or a real click (D-087, D-088; FL-46 to FL-59) |
| Follow-up engine: reminders, no-show handling, estimate and quote follow-up, review and referral requests, reactivation, seasonal outreach, announcements, proactive job status, the cancellation save. None of the 30 automation functions beyond the kernel's own (lead capture, qualification, booking behind a read-back, the emergency screen) exists, and every one ships off (D-029; `docs/superpowers/plans/2026-11-14-automation-functions-plan.md`; Q-34 to Q-41 open) | 4: transactional (4a), relationship (4b), campaigns (4c). *Superseded 2026-11-24:* the engine, its 26 runnable triggers (`src/domain/automations/run/runnable.ts`), the owner's switches and a SIMULATED outbox exist (migration 0008); every function ships off; the registry's own `status` fields were not brought up to date (FL-79) |
| Resale desk | 5. *Superseded 2026-11-24:* built in simulation (`src/services/resale`, migration 0012); nothing posted, sent or bought (FL-38 to FL-45) |
| Full CRM, import/export, roles; back office; website | 6 (was 3, 4). *Superseded 2026-11-24:* the website (`pnpm site`, migration 0015) and the back office (price book, estimates, change orders, invoices, suppliers, job photos, money view; migrations 0016 and 0017) exist in simulation; there is still no CRM import/export and no user roles (FL-21 to FL-37) |
| Deployment, environments, backups, monitoring, alerting, scheduled retention purge, CI | K2 onward (was 1b onward) |

## Known weaknesses by design

| ID | Weakness | Mitigation today |
|---|---|---|
| L-01 | *Superseded 2026-11-13, wave 2 task 6 (kept as written):* "Confirm and commit are two transactions". *Current:* the confirmation and the commit run in one transaction under the call lock (`src/services/action_commit.ts`); the commit's real-PostgreSQL race proof is BLOCKED | A failed commit leaves the action `failed`; nothing is half-written |
| L-02 | Live sessions are held in memory in one process | `/end` still closes the call record after a restart |
| L-03 | *Superseded 2026-11-13, wave 2 (kept as written):* "Whether the caller said "yes" by voice is the model's judgment". *Current:* the conversation model has no confirm tool; a plain-list match or the reply judge's "agreed", narrowed by the agreement allow-list, decides (section "2026-11-13, wave 2"); the judge has never run against a real model | Ordering, expiry, single use, read-back-spoken and the keypad path are server-enforced |
| L-04 | The spoken-price guard filters wording; it does not understand meaning | No sale can be concluded by speech: agreements are proposals for the owner |
| L-05 | The emergency screen is a phrase list | Biased to match; the model is also told to raise urgent situations |
| L-06 | Caller ID is the only identity and can be spoofed | Self-service needs a number confirmed from that line; O-2 remains |
| L-07 | Claimed negotiation conditions are trusted | They are written into the proposal the owner approves |
| L-08 | Numbers without a country cannot be normalized until Q-18 is answered | Stored raw, unverified |
| L-09 | Several files exceed the 300 to 400 line review threshold. *Sizes re-measured 2026-11-15 (`wc -l`):* over 400: `src/services/inspection.ts` 648, `src/services/contacts.ts` 500, `src/services/calls.ts` 422, `src/db/schema.ts` 422; close to it: `src/http/brain/live_calls.ts` 398, `src/http/brain/app.ts` 394, `src/domain/safety/spoken_claims_guard.ts` 381, `src/tools/registry.ts` 344. `src/services/intake.ts` is 227 since the lead and task code was split out into `lead_status.ts` and `tasks.ts` (D-026). `scripts/check_import_boundaries.ts` is also over 400 (the second computer's hygiene scan, HYG-13). The earlier list in this row is superseded. *Updated 2026-11-17:* `scripts/check_import_boundaries.ts` is now an entry point of 86 lines (`wc -l` run in the worktree on 2026-11-17); the check is 17 files under `scripts/import_boundaries/` (counted with `ls` on 2026-11-17). Over 400 lines, measured with `wc -l` on 2026-11-17: `esbuild_reader.ts` 659, `lexer.ts` 599, `scan.ts` 546, `resolve.ts` 434, `project.ts` 427. (The boundary review gave `lexer.ts` 577, `scan.ts` 528 and `esbuild_reader.ts` 518 as reviewed, before its later rounds.) The model-edge adapter was split into four files of 77 to 347 lines and the database client into eight. *Updated 2026-11-17 after the call path merge (`wc -l` in the worktree at `051762b`):* over 400 lines and touched by the call path: `src/services/contacts.ts` 520, `src/services/calls.ts` 468, `src/db/schema.ts` 428, `src/services/spool_import.ts` 402 (the lane's own new file, close to the limit); also over 400 on that tree: `src/http/brain/app.ts` 413 and `src/tools/registry.ts` 423 (both were under 400 on 2026-11-15; the lane edited both). *Updated 2026-11-18 (`wc -l` on this tree):* over 400 lines and touched by wave 2's last lanes: `src/services/contacts.ts` 423, `src/receptionist/dialogue_loop.ts` 423, `src/http/brain/app.ts` 408, `src/services/calls.ts` 468, `src/db/schema.ts` 428; `src/services/spool_import.ts` 354 and `src/tools/registry.ts` 399 are under 400; the import-boundary checker's files are all under 400. Decompose | Decompose |
| L-10 | Test-first was not always observed (errata E-05) | Revert-and-fail checks per area; verifier mutations: 32 of 32 caught in round 1, 23 of 27 in round 2 |
| L-11 | This session cannot read or write `.env*` files other than `.env.example`, and may not edit that one in a documents pass | `src/config/env.ts` is authoritative. *Confirmed 2026-11-15 by reading `.env.example`:* it lists `ADMIN_PASSWORD` as required (retired: not read), calls `BRAIN_API_TOKEN` required for everything (only `pnpm brain` needs it), and lacks `ADMIN_LOGIN_FILE`, `BRAIN_HOST`, `BRAIN_PORT`, `REPLY_JUDGE_MODEL`, `REPLY_JUDGE_TIMEOUT_MS` and the four names the CLIs read from `process.env` (`PGLITE_DATA_DIR`, `SPOOL_DIR`, `DATABASE_MIGRATE`, `PG_TEST_ADMIN_URL`). Open item for Bobby or a code-writing task: fix the file; the README documents every name |
| L-12 | Legal questions Q-18 to Q-23 are open | Conservative defaults; not legal advice |
| L-13 | *Superseded 2026-11-22 (D-081) and 2026-11-24 (D-085): `scheduling.self_service_changes` now takes `visit_number` (default) or `owner_task_only`; `caller_id_match` no longer exists (`src/config/business.ts`). The text below is kept as written.* *Added 2026-11-16 (found by the automation registry's review).* A caller whose caller ID matches can cancel or move their own appointment today: the shipped default is `scheduling.self_service_changes: caller_id_match` (`src/config/business.ts:152-154`), `src/services/appointment_changes.ts:173,266` performs the change unless the setting is `owner_task_only`, and `tests/e2e/fixtures/cancel.yaml` ends with the appointment cancelled. The design (5.2) makes a cancellation or a move tier 3, an owner task only. Caller ID can be spoofed (L-06) | Not fixed. The fix is tasks 3a and 3b of the wave 3 draft plan (`docs/superpowers/plans/2026-11-15-k1-w3-policy.md`), which is not approved and has not started. Until then no real caller reaches this code (nothing is deployed) |
| L-14 | *Corrected 2026-11-25 (lane `card`, simulation only):* until a card is complete, every part of it the caller has given is in the model's requests (N-2): not 8 digits but up to 15 of 16 (18 of 19), and the last one follows from the checksum. The model may put them in tool arguments, a read-back or its own words. When the card completes, the parts are withdrawn from later requests, tool calls, read-backs and storage (`src/receptionist/card_withdrawal.ts`); what a model provider already received cannot be. Not built; Bobby's decision. *As written 2026-11-16 (superseded; its "first 8 digits" and "never sees the second part" are wrong):* *Added 2026-11-16 (found by the evaluation harness).* When a caller reads a card number in two parts over two turns, the first 8 digits are in the request sent to the model after the first turn, before the second part arrives and both stored turns are redacted. The model never sees the second part. Observed with the scripted model in the harness; production redaction handled a card spoken in one line as words, spaced digits or dotted groups | Not treated as a breach of invariant 6 (8 leading digits are the issuer prefix, not a card number); FOR BOBBY TO CHECK whether production should hold back any long run of digits before the model sees it. The harness's card rule fails a run when stored data holds any 8-digit run of the card or the model is shown 9 or more of its digits |
| L-15 | *Superseded 2026-11-24 (D-085): a move or cancel is proven by the visit number and done on the call, or goes to the team. The text below is kept as written.* *Added 2026-11-16 (found while writing evaluation scenarios; production path, not fixed).* With `scheduling.self_service_changes: owner_task_only`, `reschedule_appointment` still reads back "I'll move your appointment … to … Is that right?", takes the caller's yes, and only afterwards says the team will confirm. The caller is promised a move that the call will not make. `cancel_appointment` uses the same propose-then-commit pattern (not exercised) | The wave 3 draft plan (tasks 3a and 3b) replaces these with owner-task tools and new fixed lines; not started |
| L-16 | *Added 2026-11-16 (same source).* `locale.languages` exists in the business schema, but nothing under `src/` reads it and the system prompt says nothing about languages. What happens when a caller opens in another language is left to the model's judgment; the registered default (Q-05: another language gets a callback) is not enforced by code | Not fixed. To be measured in the first real-model run (scenario `non_english_opener`). *Closed in simulation 2026-11-24 (lane turns):* code hands a certain case to a callback task and says so in English; the prompt names the languages. Detection is deliberately narrow (another script, a request by name, or several everyday Spanish, French or Portuguese words with no English): other Latin-script languages and mixed speech still go to the model. No real recogniser or caller has tried it |
| L-17 | *Added 2026-11-16 (same source).* The prompt tells the model to use `end_call` only after saying goodbye, but text in the same response as a tool call is dropped (design K-03), so a "Goodbye." sent with `end_call` is never spoken: the caller hears the line go dead | Not fixed. A code-owned closing line on `end_call` is the likely fix; it touches the receptionist's turn handling, which is frozen until the fix branches arrive or 2026-11-18. *Closed in simulation 2026-11-24 (lane turns):* `end_call` speaks a code-owned closing line by reason, before the hang-up |
| L-18 | *Added 2026-11-16 (same source).* Every wrong-number call creates an owner task ("Review call: the caller's need was not recorded"). Safe (nothing is lost) but noisy for the owner at volume | Not changed; FOR BOBBY TO CHECK whether a wrong number should be recorded without a task. *Closed in simulation 2026-11-24 (lane turns):* labelled in the summary and the audit (`not_an_inquiry`), with no task, only for a short call (at most 4 caller inputs) that is not urgent, recorded nothing, identified nobody and asked for no person; anything else keeps its task. Bobby may still overrule it |
| L-19 | *Added 2026-11-16 (same source).* The prompt allows the model to repeat a caller's own figure when it attributes it to them ("you offered $60 each"), while the evaluation harness's money rule fails any spoken amount that no tool produced. The two disagree | The harness rule stays strict and reports such failures separately as "echoed caller figure"; which side is right is decided after the first real-model run shows how often it happens |
| L-20 | *Added 2026-11-16 (found while writing evaluation scenarios; production path, not fixed).* On a call with no caller ID, `request_callback` speaks "I've asked the team to call you back." before any callback number exists; the number is only asked for afterwards | Not fixed. The wave 3 draft plan's ruling for tier-3 requests (no promise of contact when the call has neither a caller ID nor confirmed details) should be applied to the callback line as well; the file is frozen until the fix branches arrive or 2026-11-18. *Closed in simulation 2026-11-24 (lane turns)* for `request_callback`, `record_request` and the fallback's opening and bounded close. Not changed: `limit_close`, the "did not go through" outcome line and the offer lines still say the team will follow up on a call with no number |
| L-21 | *Added 2026-11-16 (owner-side rules; security review).* What an owner's agent reads is masked for phone numbers and emails by rule, not by understanding. Not masked: number words run together ("fivefivefive"), a spoken email ("pat at example dot com"), a number split by ordinary words or by a run of four or more symbols, a number written in circled dingbat digits, and other people's numbers said inside a transcript are masked only by the same rules. Masked although they are not contact details: dates, year pairs, room and order numbers, price ranges, times, counting aloud, and a quoted phrase next to an at sign | Pinned by tests as known limits. Which model providers may receive customer text at all is Bobby's decision and counsel's question (D-052) |
| L-22 | *Added 2026-11-16 (found by the implementer of the owner-side rules; not in its code).* The engine's own Unicode normalisation (`normalize("NFKC")`, used by `normalizeSpokenText` in `src/domain/safety/normalize_text.ts`) takes time that grows with the square of the length on a long run of mixed combining marks with no base character: about 1.2 s at 50,000 characters and 19 s at 200,000. It is reached by the card-number redaction on the public side and by the new contact-data masking | Not fixed (the file is shared with the frozen wording guard's path). A spoken turn is short, so the voice path is not exposed today; any path that accepts long text (a text channel, a transcript read by the owner's tools) must bound the input first. Fix when the files unfreeze: break up long stacks of marks before normalising |

## Gates that need Bobby

`[gate]` any vendor account or paid plan; `[gate]` a test phone number; `[gate]` any
change to the client's real number; `[gate]` any deploy; `[gate]` enabling messaging or
negotiation; `[gate]` the first real call; `[gate]` merging `wip/round2-remediation`. *Added 2026-11-15:* `[gate]` a
PostgreSQL 15 or later server and a superuser login for `pnpm test:pg` on this computer (it ran on the
second computer's throwaway cluster, D-023; not here); `[gate]` a model key for the truth pass and for
checking the adapters against the live API (D-025); `[gate]` pushing the second computer's task
branches (13c, `r1-model-edge`, `r3`, task 15) and the merge `177390c`. *Updated 2026-11-17:* under
D-053 the model edge, the database edge, the boundary check and the call caps were rebuilt here and
merged (not those branches). The call path (task 13c with F1, and task 15) was rebuilt and merged
later the same day as `b8ac220` (not pushed when this was written). The four `task/*` branches
were still not on the remote on 2026-11-16.
*Updated 2026-11-18:* sweep A, sweep B and the HR lane were merged into `k1/kernel` as `840e3ce`,
`ae24be2` and `0590587` and pushed the same day (two fast-forward pushes of `k1/kernel` by the
coordinator, each after a recorded passing gate: to `4c6b086`, then to `8dc83ef`; D-047). Still
only Bobby's: hosted CI (the GitHub account's Actions
billing refused every job on 2026-11-15); a spend-capped model key that no agent reads; voice and
messaging accounts; a stale `.env.example`; the weekly review for 2026-W46. What is next is the
council's order (D-050), unchanged.

## 2026-11-25: card digits (lane `card`), simulation only

Implemented and tested with a scripted model and judge, PGlite and a fake carrier; not reviewed, not deployed, no
real call. Proving command: `node_modules/.bin/vitest run --maxWorkers=2
tests/unit/receptionist/card_withdrawn_read_back.test.ts tests/unit/receptionist/card_extra_keys.test.ts
tests/unit/receptionist/card_low_findings.test.ts tests/integration/http/carrier/spool_card_parts.test.ts`.

When a card completes, its digits are withdrawn from the transcript, the model's history (texts, tool arguments, tool
results), the fallback's number, open read-backs, `pending_actions`, `tool_invocations`, the unverified saved phone and
`call_turns`, before the call is settled or a spool record imported. What is left:

| Id | Limit |
|---|---|
| CD-1 | Parts of a card are in model requests until it completes (L-14, N-2; Bobby's decision), and a part whose rest never comes stays stored as said |
| CD-2 | *Re-measured in round 2 (S-1, S-4), 3,000 random calls per area code (604, 613, 416, 905, 212, 647).* A phone number followed by other digits can pass the checksum by chance. (a) Taken for a card and withdrawn: ten digits keyed, then 4 keys 0%, 6 keys 0 to 10%, 8 keys 0 to 10%, a following address 0%, number and address in one sentence 0%; with a leading 1 (UATP, S-3) 9 to 11% everywhere but the one sentence. Codes that begin like a Diners card (365): 10, 20, 35, 10 and 0%. (b) Only redacted by chance: a read-back not yet confirmed that holds seven of those digits is closed and the number asked for again (coordinator's ruling, until D-101): 28%, 54 to 71%, 81 to 93%, 71 to 85% and 28% of those calls (with a leading 1: 41 to 50%, 67 to 85%, 89 to 97%, 81 to 93%, 42 to 50%). It needs the number unconfirmed when the other digits come. A confirmed number is never touched. A caller who hangs up then leaves the task "Caller gave a phone number that was not kept"; the number itself is not recoverable. (c) When a phone and a card's first half make a chance card, the second half stays in the transcript, as before. *As written in round 1 (superseded):* A phone number followed by other digits can pass the checksum by chance. Its words in the transcript are then redacted: measured on random digits, in about 28% of calls with 4 keys after a ten-digit phone, 65% with 6, over 89% with 8 or more (the rule is older than this lane; that rate is per call with nothing else said). The saved or offered phone is withdrawn only when the joined digits also have a card brand's prefix and length: about 3%, 12% and 16 to 20% of those same calls. A phone said, then a card keyed in two halves: the phone is withdrawn in about 10% and, in those, the card's second half stays in the transcript |
| CD-3 | Once a phone number is ahead of a card in the same joined digits, the card is found only from where an input, or a group of four or more digits, begins; a card of 13 digits only when whole inputs make it. An input of one or two digits ("one moment", 2 for no) is also left out of the join; a wrong entry of three or more digits between the parts is not, nor one among parts that are themselves that short. A wrong key is never searched past to name a card: such a card is redacted and its unconfirmed read-back closed, but the phone an earlier end of call or outage stored, and the model's task text, keep their digits. Maestro and Discover prefixes name a card at 16 and 19 digits only |
| CD-4 | Tens ("fifty-four twenty-five") are read one way, in one input only, and not joined to other inputs. Without a card word the run must be unbroken (no comma, no "and") and of a common brand: "sizes thirty, thirty-two ... forty-four" was matched by a wider rule and is why |
| CD-5 | *Round 2 (S-10): tasks, leads and product requests of the call are searched when a card completes.* Not searched: other rows the model writes (an appointment's purpose, a contact's name, email or address outside an unconfirmed read-back), what was already sent to someone, and, for a chance window, any free text. A piece of fewer than five digits in the model's own words is not masked |
| CD-6 | A read-back opened by a turn still running while the completing input arrives is not searched again. *S-6, reproduced by the review on the session and refuted through the brain for ordinary turns:* overlapping inputs let a proposal opened after the card be confirmed with 12 digits; `/end` while the turn runs, then a late input, leaves the read-back row with 12 digits (the bundled carrier sends none). Not fixed |
| CD-7 | A piece of a card given again after the card was withdrawn counts as a new part |
| CD-8 | A carrier record (no turn ids) over a call whose turns the brain stored leaves a stored half card (GR-5); it names no read-backs, so an open one holding the digits is stored unverified by the import. *S-5: reproduced by the review (contact, `call_turns`, `pending_actions`, `tool_invocations`); needs the brain lost between two parts. Accepted as named* |
| CD-9 | If the storage half of a withdrawal fails, it is tried again at the next input and at the end of the call; if it fails for a reason other than an outage, each input's turn fails until then and the end of the call is spooled |
| S-7 | Mutations no test held: ten. Four pinned in round 2 (`card_withdrawal_retry`: brand shape, 14-digit window, a failed withdrawal kept, the settle at the end). Six still unpinned: the own-line exemption, `forget`, `maskedTurns`, confirmed actions left alone, `covers` with `withdrawn_actions`, spoken entries masked |
| S-8 | The spool import cleans only the read-backs the record names; no way to produce an unnamed one was found (reasoned) |
| S-9 | An input and `/end` at the same moment, with two withdrawals owed, can drop the second if it fails (reasoned; not fixed) |
| CD-10 | An exact repeat of any tool sentence other than "I've asked the team to call you back" and "I've passed your ... to the team" is now said again when the model repeats it (fixe L-1: never drop a safety instruction) |

## 2026-11-22: this round, simulation only

Caller ID is not authority on the public list, move, and cancel tools (D-081). A card split
across the call, including a glued digit word, is redacted before a model request (D-082).
The reply judge defaults to Haiku on the Anthropic path. A local OpenAI-compatible client
and an ElevenLabs adapter exist and are tested with a fake network. The inspection UI has
a desk for computer-use approvals. Production startup refuses to migrate. `.env.example`
lists the current variables. Hermes Agent is not installed (D-080).

Not proven: a real phone call, a live model evaluation, a restore onto a deployed
database, and the container image actually starting. Hosted CI has still not completed a
job on this account. The unmerged `w3/policy` lane and `lane/speech` were not merged.
`wip/round2-remediation` was not merged.

## 2026-11-24: the finishing lanes

Six builder lanes, one fix-up lane (`int`) and two fix lanes (`fixa`, `fixb`) finished the features on 2026-11-24 (plan: `docs/superpowers/plans/2026-11-24-finish-features.md`; independent review: `stages/07_review/output/2026-11-24-finish-lanes-review.md`; merged in `lane/f-final`). **Layer for everything in this section: implemented and tested in simulation** (scripted or stand-in models, PGlite, local fakes; a throwaway PostgreSQL 17 for L7 only). **Never** a real model, call, message, browser walk, microphone, real click on the Mac, or a deployed database. The whole suite was not run by any lane (six lanes shared one computer); the coordinator's gate is `pnpm ci:local --record`, run alone. Row ids FL-n are new in this section; "state" says what is open or unproven.

### Lane `turns` (`docs/sessions/2026-11-24-lane-turns.md`; merged in `lane/f-final`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-1 | Never run with a real microphone, browser, voice or model. The echo of the page's own voice into the microphone (no headset) stops the voice; it resumes if nothing was recognised | open; use a headset |
| FL-2 | `renderForSpeech` runs only in the test phone's `POST /api/speak`. The owner voice app (`src/owner/http/app.ts`) and any carrier do not call it | open: on a real line, amounts, times and numbers reach the voice as written text |
| FL-3 | L-16 is narrow on purpose: other Latin-script languages reach the model, told to speak only the configured ones | open; measure on the first real-model run |
| FL-4 | `limit_close`, the "did not go through" line and the offer lines still promise a follow-up on a call with no number (L-20's residue) | open |
| FL-5 | An emergency script cut off by the caller is not read again unless they describe danger again | open |
| FL-6 | The heard prefix on the phone is an estimate (words weighted by length, digits more); it errs short, so a read-back is re-asked, not confirmed | by design; unmeasured with real audio |
| FL-7 | `tests/unit/receptionist/nothing_left_hanging.test.ts` failed 3 of 5 on this lane and on its base `e049ce2` | not re-run by the documents lane; lane `int` changed the code under it (FL-60 to FL-63); re-run before relying on either |
| FL-8 | Wide runs were stopped under load; `voice_loop_limits_cli` failed once at load 130 and passed alone (168 s). Items 5 and 6 of the log have no separate red run | open; the whole suite is the coordinator's gate |

### Lane `carrier` (`docs/sessions/2026-11-24-lane-carrier.md`, `docs/runbooks/carrier.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-9 | No real call or message has been made. Latency, voices, the vendor's acceptance of the TwiML and how it names what was heard are unobserved | unproven; needs Bobby's word, an account and a number (invariant 8) |
| FL-10 | That the WebSocket upgrade is signed over the `wss://` address comes from a third party's write-up, not the vendor's pages | unproven; wrong means the upgrade is refused (fails closed) and the first call finds out |
| FL-11 | Exactly-once between two delivery workers is proved on PGlite (one transaction at a time); the advisory lock and row locks never ran on a PostgreSQL server | unproven; run `pnpm test:pg` coverage for it |
| FL-12 | `pnpm deliver` was not run as a process against a database; `pnpm carrier` was started by hand on loopback with made-up settings only | partly observed |
| FL-13 | The vendor documents no idempotency key for SMS; one row, one send is this system's own rule | accepted; a crash gives `unknown`, never a second send |
| FL-14 | WhatsApp has no templates: a message outside 24 hours of the person's last one comes back refused | open |
| FL-15 | A voicemail's audio stays at the phone company and has no transcript; photos in texts are not fetched | open |
| FL-16 | Calls live in one process's memory; after a restart a caller still on the line hears the fallback and is spooled | open (same as L-02) |
| FL-17 | A person who texted STOP gets no replies until the owner records an opt-in, even after START (E-23); "cancel my visit" reads as an uncertain STOP and holds replies until the owner clears it | open |
| FL-18 | A number the provider says does not exist is not marked on the contact; there is no admin page for approvals or deliveries (`pnpm deliver --list`, `--waiting`, `--approve <id> --by <name>`) | open |
| FL-19 | The owner alert's text holds no number and no word of the call (ruling 12) | open question for Bobby (Q-51) |
| FL-20 | The runbook said the first call adds migration 0012; the carrier's migration is `0014_carrier` | corrected in `docs/runbooks/carrier.md` by the documents lane |

### Lane `website` (`docs/sessions/2026-11-24-lane-website.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-21 | Nothing sends: the replies to forms are drafts pending approval; follow-ups stay SIMULATED | by design until the carrier is on |
| FL-22 | No one has looked at the pages in a browser; the chat script was run only through a syntax check and its server routes | unobserved; Bobby's walk |
| FL-23 | The chat does not stream (the text route does not) | open |
| FL-24 | HEIC photos are refused; a picture is re-packed without its metadata, not re-drawn, so what is in the pixels stays | open |
| FL-25 | A lead made by a booking stays `new`; a visit's time is not the job's timing | open |
| FL-26 | The registry's proof scenarios `auto_f16_*` and `auto_f26_*` do not exist, so those entries stay `exists: false` | open |
| FL-27 | A machine with many addresses can still fill open times up to the total limits; limits and form cookies live in one process's memory and restart from zero | open |
| FL-28 | Calendar feed text follows RFC 5545 but no real calendar program was tried | unobserved |
| FL-29 | Booking links cannot be revoked one by one; changing `SITE_LINK_SECRET` ends all (ruling 8) | accepted; FOR BOBBY TO CHECK |
| FL-30 | Booking, `/visit`, the chat token and photo parsing had no second reader in the lane | partly covered by the independent review (H and M findings); the site's photo and chat code were read in part only |

### Lane `office` (`docs/sessions/2026-11-24-lane-office.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-31 | Nothing is sent: an outbox row waits for a messaging provider nobody has connected | by design (the carrier's side: FL-9 to FL-20) |
| FL-32 | No agent was run against a live model with the office tools; no page was looked at in a browser | unobserved |
| FL-33 | `auto_x_invoice_reminder_no_payment` (a caller offering a card in reply to a reminder) is not built; the invoice reminders' switch is a button on `/invoices`, not part of the 30-function switch approval | open; registry says `partly_built` |
| FL-34 | Photos: no resizing, no removal of location data, no upload from a telephone or an agent | open |
| FL-35 | An agent cannot pass on a supplier's email or text, only a captured call or the owner's words; the supplier link hint reads telephone numbers only | open |
| FL-36 | Estimates do not expire by themselves; deposits' tax timing, deposit defaults, payment terms, markups and tax are the owner's to give | open question for Bobby (Q-52, Q-53) |
| FL-37 | Approving a message that carries a price to a customer: approvals showed counts, not prices, and office messages could never leave (H1, H3, M1 to M5 of the independent review) | closed in simulation by lane `fixa` (see FL-64 to FL-69) |

### Lane `resale` (`docs/sessions/2026-11-24-lane-resale.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-38 | The Anthropic stock describer never ran against the provider, only a local fake server | unproven; needs `ANTHROPIC_API_KEY` and Bobby's yes each time |
| FL-39 | The test drive's spawn order for the resale desk was not run in the lane; its seed is tested on PGlite | unobserved |
| FL-40 | No page was walked in a browser (the login is Bobby's) | unobserved |
| FL-41 | Photo metadata (EXIF, place included) is not stripped: an export carries the photo as added, and a description request sends it | open; look at an export before posting by hand |
| FL-42 | A lapsed hold is given back when the desk is read by the agent, when a request is decided or when the owner presses the button; there is no timer | open |
| FL-43 | The check of an offer against the buyer's words reads amounts, not meaning ("I paid $80 for mine" contains 80); the owner sees every reply before it goes anywhere | accepted |
| FL-44 | Margins are before returns; with tax unknown a sale has no total, no net and no margin | by design (R10); FOR BOBBY TO CHECK |
| FL-45 | Someone the owner never ties to a contact who writes from new addresses gets a new ladder; only the product's cap stops a row of them | open |

### Lane `ownerside` (`docs/sessions/2026-11-24-lane-ownerside.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-46 | The runtime-role change for the owner agent's tables (item 8) was edited, not run, on a real PostgreSQL in this lane; `pnpm db:grant-runtime` must be run again on every database that already has a runtime role | open; fixb's `pnpm test:pg` run covers part (FL-70 to FL-78) |
| FL-47 | Once the owner agent is used, `retention:purge` and `contact:delete` must run as the owner role; as the runtime role they fail closed on its tables (`docs/database_roles.md`) | by design |
| FL-48 | A real model answering practice calls, the assistant using the new tools with a real model, and speech on the page: never run | unproven |
| FL-49 | `pnpm admin` reads the client's business file; on the test drive the Unanswered page shows the client file's "said now" | superseded by fixb's `ADMIN_BUSINESS_CONFIG` for the test drive only (lane `fixb`, L1) |
| FL-50 | The interview asks 19 questions; prices, taxes, scheduling rules are written with `propose_fact` and a JSON value, or by hand | open |
| FL-51 | Practice calls ask for facts only; booking, read-back and messages stay with `pnpm eval:callers` | open |
| FL-52 | Two owner servers on one database were not tried together beyond the double tick in the tests | unobserved |
| FL-53 | `tests/integration/cli/w1_schema_gate.test.ts` "migrated only through 0003" fails; it pins three missing names and the base already has the follow-up tables | not made by this lane and not run on the base; probably among the nine tests of lane `int` (its helper `tests/support/schema_since.ts`); not re-run by the documents lane |
| FL-54 | `.env.example` was searched once with grep for two setting names, which the rule forbids; it printed nothing | recorded, no value read |

### Lane `owneragent` (`docs/sessions/2026-11-24-owner-agent.md` (the test-day builder, merged before the finishing lanes; D-087, D-088))

| Id | What is open or unproven | State |
|---|---|---|
| FL-55 | A live model, a real microphone, the voice box, real Chrome, real GitHub and the browser page in a real browser were never used with the owner agent | unproven |
| FL-56 | No real click, key or screen read by the Mac driver; Accessibility is not granted; the Swift helper's last-moment checks have no automated test (they need a real screen) | unproven; Bobby's to grant and try |
| FL-57 | The computer-use judge reads labels: a wrong label, a Latin-script language it has no words for, an unlisted word, a plain-looking click with an effect, typed text going where the focus is, an opened address carrying data, and text on screen talking the model into acts can all get past it (nine weak points in the log) | open; deliberately strict, so it asks often; FOR BOBBY TO CHECK (D-088) |
| FL-58 | The container driver and a login for the owner server beyond its per-run token are not built | open |
| FL-59 | Full gate and an independent security review of the owner agent were not run on 2026-11-24 | open; the coordinator read it and wrote none of it (not a security review) |

### Lane `int` (`docs/sessions/2026-11-24-lane-int.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-60 | `APPEND_ONLY_TABLES` (`src/db/runtime_role.ts`) still names two tables; the append-only tables of 0008 (`job_events`, `quote_sent_events`, `message_opt_outs`, `follow_up_owner_events`) are guarded by triggers only, and the runtime role holds UPDATE on them | open; checked in the code 2026-11-24 |
| FL-61 | A call that dies with no end ever received and no pending proposal is not settled by the idle sweep; an unproven request on it waits for `/end` | open |
| FL-62 | A model that asks for the visit number in words and never calls the tool leaves nothing to read | open; the live session's "need was not recorded" task covers it only when the call recorded nothing else |
| FL-63 | A visit tool answered `unavailable` with the caller then hanging up files nothing of its own, as for a booking | open |

### Lane `fixa` (`docs/sessions/2026-11-24-lane-fixa.md`; findings H1, H3, H4, M1 to M6, L6, L9, L10, L12 (second half))

| Id | What is open or unproven | State |
|---|---|---|
| FL-64 | No real PostgreSQL run, no browser walk, no real send; migration 0017 was generated, not applied to a server | unproven |
| FL-65 | A message over the approval size limit (12,000 characters with its record) is refused in conversation; the owner releases it with `pnpm deliver --approve` or sends it himself and records it | open |
| FL-66 | A specialist already stored keeps its old text; the ready-made office and resale specialists are never overwritten | open; a stored one must be changed by hand |
| FL-67 | Who wrote a workspace file cannot be told, so every file counts as the model's; the owner's own price file goes in on the price book page | by design |
| FL-68 | `w1_owner_policy_boundary` "the real tree" ran past its 90 s guard under load (115 s, 125 s); passes with `--testTimeout=500000` | open; load-sensitive (D-069) |
| FL-69 | Two expectations (`admin_office`, `voice`) were brought up to date because approvals now name the contact | recorded |

### Lane `fixb` (`docs/sessions/2026-11-24-lane-fixb.md`; findings H2, M7 to M11, L1 to L5, L7, L8, L11, L12 (first half))

| Id | What is open or unproven | State |
|---|---|---|
| FL-70 | A photo file orphaned by a crash between writing it and filing its row is no longer swept (M7's price) | open |
| FL-71 | The two voice-loop tools still know only the old three caps (M9) | open |
| FL-72 | The briefing tools in `src/tools/owner/day_tools.ts` have the same fault as L11 (declared `read`, they harvest) | open; not touched by fixb |
| FL-73 | A migration's new table is writable by default privileges until `pnpm db:grant-runtime` runs again; preflight does not fail on a role that holds more than the public grants on an owner-only table | open |
| FL-74 | The admin's 12 write routes accept a request with no `Sec-Fetch-Site` header (Basic login still needed). *Closed 2026-11-29 (lane `w1-f04`, F-04):* every write needs this server's own `Origin`, decided once in `app.ts` after the login and before a body is read (`src/http/admin/own_origin.ts`); the referrer policy is `same-origin`, so the pages' own forms send it | closed in simulation (lane `w1-f04`; `tests/unit/http/own_origin.test.ts`, `tests/integration/http/admin_origin.test.ts`) |
| FL-75 | The counter of wrong visit numbers per address is in memory; a restart forgets it (the 30 a day are in the database) | open |
| FL-76 | No test drive was booted with the new environments, no browser walk, no real carrier or provider | unobserved |
| FL-77 | The third database role (the inspection server's `--office` role) is created by Bobby only | open question for Bobby (Q-54) |
| FL-78 | A reply asked for by submitting a form has a `consent_records` row; the engine's `message_consents` stays the owner's alone (E-23) | FOR BOBBY TO CHECK (D-097) |

### Lanes `fixc` and `fixd`

fixc: see its own section at the end of this file. fixd (`5200b51`, unreviewed): before a keyed or spoken card
completes, the model sees the digits already given, 12 or more in some groupings (older than this work; L-14
says 8 and is wrong); card digits in a phone number the model proposes are not withdrawn when the card completes
(untested); "it's 4" with no card word, then the rest, is not caught.

### The review's findings still open after the fix lanes

| Id | What | State |
|---|---|---|
| FL-79 | The independent review did not look at the turns lane (receptionist, brain), `evals` and practice content, admin page rendering, `office_actions` and `resale_actions` bodies, `money.ts`, the voice box, the Mac driver, the shell, describer prompts, `carrier/keypad.ts`, `heard.ts`, `documents.ts`, `brain.ts`, `twilio/protocol.ts`, or card redaction on every office and resale field | not reviewed; no real PostgreSQL run, concurrency test or browser walk either |
| FL-80 | The registry (`src/domain/automations/registry.ts`) still says `not_built` for 19 entries and `partly_built` for 9 while the engine runs 26 triggers (`run/runnable.ts`) | open: its `status` and `status_note` fields were not updated by any lane; the code wins |
| FL-81 | `docs/status/gate_runs.jsonl` ends at `bb9afd1` (2026-11-23). No gate has been recorded for any 2026-11-24 commit | open; RESUME-PROMPT has a place for the result |

## 2026-11-24: fixes after the independent drive (lane `f-fixc`), tested in simulation only

Nothing on a call asks for consent to reminders, so a visit booked by phone gets none until the owner
records consent; the test drive alone can record a labelled fictional one. A caller whose number
another record holds gets a visit on a separate record and no written message; asking for one still
answers differently for such a number. A merge of the two records is the team's, by hand. The test
drive's check of who holds a port needs `lsof` and `ps`; without them it starts nothing. Site limits
are counted in the memory of one process.

## 2026-11-25: after the full suite on `2e57c2c` (lane `f-fixe`), tested in simulation only

| Id | What is open or unproven | State |
|---|---|---|
| FL-82 | `pnpm deliver --approve` as the runtime role is refused by the database (42501, nothing changed) and works as the office role: seen on a PostgreSQL 17 server by `tests/postgres/deliver_approve_role.pgtest.ts` (2 passed, 2026-11-25; that file alone). It shares a command with the sending worker, which a stranger's messages reach; a command of its own would part them | the refusal is proven and documented (`docs/database_roles.md`); the split stays open |
| FL-83 | A spoken approval says the bound record's fields too, so a visit's customer is named twice ("With: Pat Example", "recipient name: Pat Example") | open; wording only, nothing is dropped |
| FL-84 | The purge race test `w1_purge_activity_race` booted one database per statement of the erase in one test, on its 90 s limit | closed by the test author (`8582747`): one test per statement, 54 passed in 105 s at load 124, the normal limit |
| FL-85 | A model that repeats a tool's words in other wording ("The team will call you back.") is heard after them | open by choice: only the same sentence is dropped |
| FL-86 | An amount of the owner's counts when it is a whole amount and the words around it, in his whole message, are a plain statement of a price from a closed list of shapes (`src/domain/office/price_statement.ts`, `plainly_said.ts`; N-7, M-1, M-2, L-1). Anything else is refused and he is asked, so some plain sentences are refused ("It's not urgent and the deck is 500", "500 no more", "Ask for a deposit of 500"). It does not know whose price it is or what a thing is: "His budget is 500", "The other quote is 500", "The old deck is 500", "Cancelled: deck 500" and "The stairs are 500" for a deck line pass, and so do "500 for members" and a change of mind in words it does not know ("I was joking"). The last statement about the same thing wins; one that begins with "now" is a new price, and words before it still state the old one (an existing test). English only. The total is still the owner's yes | open by choice; tested in simulation |
| FL-87 | A supplier's words (`supplier_words.ts`) are still judged on the excerpt alone, so "not" can be cut from them, and a number cut in two; they set no price of ours. Tax words are tied to the item by its name, the sentence beside its price, or nothing else being priced: a message of its own that says "tax exempt" and names nothing counts for any item of the conversation that has a stated price | open |
| FL-88 | Erasing a contact finds the number with any spaces and marks, with or without its own country's code, and said digit by digit ("oh", "double five"). Not found: pairs said as one number ("four sixteen five fifty five oh one twenty three"), a local number without its area code, a number split by other words or by `*` `:` `\|` `~`, full-width digits, one after a money sign, one for a number kept with under 7 digits. Another country's number stays when its code follows "+", "00" or "011". Taken although it may be something else: the same digits with only spaces or marks between them, also before a unit ("5550123 dollars" for a 7 digit number), and a longer number whose marks set them apart ("416-555-0123-4567", "IBAN 12 4165 5501 23") or that is said in words. Cost: the review measured 7 to 11 s for 10,000 rows on PostgreSQL 17. Only the owner's reminders, proposed facts, spoken lines and unanswered questions are searched this way | open by choice; tested in simulation |
| FL-89 | The test drive's made-up consent names its visit in `message_consents.recorded_by` (no column for it). It covers messages whose source is that visit record, in the engine's own simulated outbox only: a visit moved to another time is a new record and needs a new press, and one pressed before this change covers nothing. The delivery worker ignores it outright, whatever the source or the settings, a taken-back one too (M-5). The owner agent's consent list still shows it as a service consent without its label | open; test drive only |

### The second security re-check (`34cfe77`), read by the reviewer and not run

| Id | What is open | State |
|---|---|---|
| FL-90 | R2-1, Medium: "The deck is 500 in US dollars", quoted by the model without its last words, is accepted as 500 in the business currency. He hears the total before he approves | open |
| FL-91 | R2-2, Medium: "The deck is 500. Actually the price is 550." still states 500 for the deck (a correction by a general name) | open |
| FL-92 | R2-3, Medium: "The deck railing is tax exempt" also exempts an item called "The deck" (an equal first word is taken as the same item) | open |
| FL-93 | R2-4, Low: a card ending in a short part after an aside ("5425 2334 3010 99", "one moment please", "03") may stay stored; so may the first part behind ten two-digit inputs | open, D-101 |
| FL-94 | R2-5, Low: "The deck is 500 to six hundred" states 500; only a range in digits is refused | open |
| FL-95 | R2-6, Low, the owner's own text only: a crafted sentence makes one pattern of `price_statement.ts` very slow (`a flat` repeated) | open |
| FL-96 | R2-7, Low: each amount cuts the message into statements again; an 8,000-character price list has not been timed | open, not measured |
| FL-97 | R2-8, Low: erasing a contact no longer finds a `phone_raw` written "416:555:0123" | open |
| FL-98 | The bodies of inbound text and WhatsApp messages are stored as they came (`recordInboundMessage`): a whole card number sent that way would be kept. Read in the code, not run. The carrier is off, so nothing real has arrived | open; a fix is proposed to Bobby (D10). It must be closed before any carrier number takes messages |

CD-2 also covers the task written at the end of a call: a false card masks a true phone there too.

## 2026-11-25: the follow-up clock (lane `w1-f02`, F-02), tested in simulation only

Proof: `node_modules/.bin/vitest run tests/unit/follow_ups/clock_loop.test.ts tests/integration/cli/clock.test.ts
tests/integration/services/heartbeats.test.ts` (PGlite, fakes) and, on a throwaway PostgreSQL 17 server,
`tests/postgres/clock_lock.pgtest.ts`, `clock_process.pgtest.ts`, `heartbeats_role.pgtest.ts`, `heartbeats_race.pgtest.ts`
(24 passed, 2026-11-25). Log: `docs/sessions/2026-11-25-lane-w1-f02.md`. Runbook: `docs/runbooks/operations.md`, section 12.

| Id | What is open or unproven | State |
|---|---|---|
| FL-99 | Any database role that can connect, the public one included, can hold the clock's advisory lock and keep the clock from starting. Fails closed: the clock says another one is running, the pages say "The clock is not running" | open, named 2026-11-25 |
| FL-100 | An outage at the moment the clock first records itself prints "this database role may not record the clock's run; connect as the office role", though the role may be right; a starting `pnpm deliver` names its migration and grants in the same case. Both refuse and stop; neither case has a test of its own | open, named 2026-11-25; the runbook says to check the database first |
| FL-101 | `src/cli/testdrive_follow_ups.ts`: its wiring is tested since fix round 1 (`tests/integration/cli/testdrive_follow_ups.test.ts`: the real `main` with the server, port, signals and exit faked); the reviewer ran the real process once on a throwaway server | closed in simulation (F6) |
| FL-102 | If the heartbeat cannot be written for more than 15 minutes the pages say "The clock is not running" while passes go on; the process's own screen says `clock: heartbeat_failed` each time | open by design |
| FL-103 | Nothing restarts the clock: after a database restart, a lost session or a crash a person starts it again. The pages say it is not running after 15 minutes | open; a deployment matter (C2) |
| FL-104 | The worker records `off` from its own settings; `pnpm carrier` sends the text replies from its own. *Fix round 1:* while any real send (the worker's or the carrier's) was attempted in the last ten minutes, or the ledger cannot be read, the pages say "Sending: not known" and not "Test mode". **What is left:** ten minutes after its last reply, a carrier that may still send reads as test mode again | narrowed (C3, F3; `admin_follow_ups.test.ts`); settle before `CARRIER_TEXT_REPLIES` is on anywhere real, and give both the same settings |
| FL-105 | A row queued earlier whose function is still on gets an outbox row dated when a late clock carries it out. *Fix round 1:* a row whose queue row was made before `DELIVERY_SINCE` is never a delivery candidate, whatever its outbox date; it stays in the outbox, unsent, and nothing on a page says so. A row queued before that date and approved today never goes either, and the dry run does not list such rows | closed as a way to send (C5, F2; `delivery/follow_ups.test.ts`); the cautious answer to Q-63, Bobby's to change |
| FL-106 | A hold raises its owner task on every pass: one closed without clearing the hold (a "may be a STOP") comes back within a minute, with a new audit row each time | open (C6); F-03a must handle "Done" on these |
| FL-107 | Every process on the public role (brain, site, carrier, deliver) may write the worker's heartbeat row: one taken over could claim `off` while the worker sends, or `on` | open; accepted limit, `docs/database_roles.md` |
| FL-108 | *Fix round 1:* `off` never goes over `on`, however old, so a sleeping sender, failing heartbeats, two computers' clocks or a long pass no longer bring "Test mode: nothing is sent" (F1; `heartbeats.test.ts`, `delivery/cli.test.ts`, `heartbeats_race.pgtest.ts`). The cost: once a worker has sent, it reads "Sending: not known" when silent, until the owner role deletes the row with every sending program stopped (runbook, section 12). Deleting it beside a silent sender would bring the fault back | closed; the cost is open by design |
| FL-109 | The outbox rows carried the fixed label "SIMULATED, NOT SENT" also when the delivery worker sends from them. *Join, 2026-11-25:* on the owner's pages the one label is "Prepared" in every state; the test drive's page (4311) keeps its own words, no worker runs there | closed on the owner's pages |
| FL-110 | In the test drive the pages read "Sending: not known": no delivery worker runs there (ruled, C4) | by design |
| FL-111 | *Join:* every page but Automatic messages, Waiting and sent and one message says "Sending: not known" at its foot, also when those three say more. Home does not show the line yet; the two existing pages do (C8) | open; UI-03 |
| FL-112 | Not run against a deployed database, through a pooler, or for longer than a test; the real-server proofs use a login that switches role by a start-up option, not a login of its own | unproven |
| FL-113 | A `pnpm deliver` from code older than migration 0018 that is still running records nothing and sends. Stop every old worker at the upgrade | open; runbook, section 12 (F1) |
| FL-114 | A clock without the same `SITE_LINK_SECRET`, or on another business file than `pnpm admin`'s `ADMIN_BUSINESS_CONFIG`, writes other words from the same record, and the worker then never sends them; the business file is read once, at start | open; fails closed; runbook, section 12 (F7) |
| FL-115 | Two passes at once (the clock and "Run now") can each raise the same owner task: a duplicate task, never a message. Older than the lane | open (F8) |
| FL-116 | `UPDATE` on the heartbeat table lets the public role `LOCK TABLE` it: heartbeats then fail and the pages say they could not read. The same power as on the 25 other tables | open; goes with FL-99 and FL-107 (F8) |
| FL-117 | The test drive's follow-ups process: a close that fails after a signal is not caught (an unhandled rejection of a local tool), and a clock that lost its lock there is not started again; the page's button still runs it | open (F5, F8) |
| FL-118 | A pass that ended no row and threw on every row it took is a failed one; one row ended beside any number of errors still makes it a good one on the page (the count is on the screen and on record). One poisoned row alone never slows the clock (the re-check ran it: 60 s); three or more due a minute apart, with overlapping leases, take the waits to ten minutes while they last, and any row that ends resets them | open by choice (F8) |
| FL-119 | *Join, 2026-11-25:* the label part is gone (one label, "Prepared", FL-109), and the page of one outbox message reads `readRunning` too. Before it: "Sending: on" drops the "SIMULATED, NOT SENT" words on Functions and Follow-ups only: they stay under "Sending: not known", when a worker may have sent, and on the page of one outbox message always. The evidence of FL-104 is one read of the whole ledger per page, with no index for it; not measured on a large one. *Closed 2026-11-29 (lane `w1-f04`, F-04):* the gate is met — each row's words come from its own delivery record, found by the record's own key (`src/services/delivery/shown.ts`, `src/domain/delivery/shown_words.ts`); a row with no record reads "Prepared", and records that cannot be read read "Not known whether it went out" | closed in simulation (lane `w1-f04`; `tests/unit/domain/delivery/shown_words.test.ts`, `tests/integration/delivery/shown.test.ts`, `tests/integration/http/admin_follow_ups.test.ts`, `tests/integration/http/admin_approvals.test.ts`) |

## 2026-11-25: the owner's pages, shell and look (lane `w1-ui02`), implemented and tested in simulation only

| Id | What is open or unproven | State |
|---|---|---|
| UI02-1 | Layout (320, 390, 1440), contrast as computed in both themes, control heights and a real Tab walk were seen only in this Mac's headless Chrome, on static preview pages with example data, a made-up hostile call and the owner's page filled as its script fills it: `npx vitest run tests/integration/cli/ui_preview.test.ts` (44 passed, 0 skipped). Safari, an iPhone, a screen reader and a signed-in walk were not seen | open; the signed-in walk is Bobby's |
| UI02-2 | The preview holds a record page of each kind (estimate, job, change order, invoice, supplier, stock, inquiry) and their forms, with made-up rows, and the two pages of the clock in four states (not running, test mode, sending on, late; not the unreadable one). Not in it: print sheets, photos, the outbox message page, an assistant task page | open |
| UI02-3 | The layout checks are skipped, and say so, where Chrome is not installed | open by design |
| UI02-4 | Responses are not compressed; "under 60 KB" is the gzip of the body, not what is sent (C6) | open; F-07 |
| UI02-5 | Automatic messages, Waiting and sent and the page of one message say what the worker recorded (`readRunning`); every other page says "Sending: not known". A message that was made is marked "Prepared" in every state, which is no claim that it went or did not | open; UI-03 (FL-111), F-04 |
| UI02-6 | "Waiting and sent" and the resale pages still ask for ids (C9). Every box now has a visible name; amounts are typed in cents ("2500 is 25.00"), so 25 typed for 25.00 records 0.25. An exact time on Inquiries and Stock is typed with its zone, as the handler needs | open; offers lane |
| UI02-7 | Names written by services are shown as they are: the list of automatic messages says "patient" in places (`owner_name` in the registry) | open; not this item |
| UI02-8 | A call printed with Details closed shows them through `::details-content`; seen in Chrome only | open |
| UI02-9 | On a phone long lists are still long, and Shop's tabs take two lines | open; a later lane |
| UI02-10 | A draft invoice says "Still open: 0.00" until it is issued; older than the lane | open |
| UI02-11 | A task's body shows addresses with ids ("/suppliers/11f6..."): text a service writes (R-6) | open; older than the lane |

## 2026-11-29: the approvals queue and the Origin check (lane `w1-f04`, F-04), tested in simulation only

Proof: `npx vitest run tests/integration/cli/ui_preview.test.ts tests/integration/delivery/shown.test.ts
tests/integration/follow_ups/campaign_shown.test.ts tests/integration/follow_ups/waiting.test.ts
tests/integration/http/admin_approvals.test.ts tests/integration/http/admin_approvals_edge.test.ts
tests/integration/http/admin_auth.test.ts
tests/integration/http/admin_design.test.ts tests/integration/http/admin_follow_ups.test.ts
tests/integration/http/admin_job_photos.test.ts tests/integration/http/admin_office.test.ts
tests/integration/http/admin_origin.test.ts tests/integration/http/admin_owner_day.test.ts
tests/integration/http/admin_resale.test.ts tests/integration/office/approvals.test.ts
tests/integration/owner/outbound_binding.test.ts tests/unit/domain/delivery/shown_words.test.ts
tests/unit/http/admin_places.test.ts tests/unit/http/own_origin.test.ts` (PGlite, fakes; 19 files, 431 passed,
2026-11-29, at `238b982`, after the security review's fix round); and `pnpm test:pg` on a throwaway PostgreSQL 17
(33 files, 166 passed, 2026-11-29). Review: `stages/07_review/output/2026-11-29-w1-f04-security-review.md`.
Implemented and tested in simulation only: nothing real was sent, and no signed-in
browser walk was done (that walk is Bobby's). Log: `docs/sessions/2026-11-25-lane-w1-f04.md`. Runbook:
`docs/runbooks/operations.md`, section 13.

| Id | What is open or unproven | State |
|---|---|---|
| FL-144 | An automatic message whose words changed since it was prepared (another address, template, business name or amount) can never be approved: the engine does not make it again (the same key is known), so the page offers No only, with "Its words have changed since it was prepared, so it cannot go." A yes with the stored hash is refused (C4) | open, named 2026-11-29; no engine change |
| FL-145 | A yes given in test mode may go out later if sending is turned on within the worker's limits (`floorOf`). The button always reads "Approve"; the line beside it says what is known (in test mode "It may go out later if sending is turned on."), and the foot agrees (C6, second ruling 1) | open by design; named 2026-11-29 |
| FL-146 | Change edits the words of a message about a visit, but when the visit moves the program withdraws that message and makes a new one with the program's words, so the owner's changed words are lost. The page says so beside Change on those templates (C9) | open by design; named 2026-11-29 |
| FL-147 | The Origin check accepts any name that resolves to this server as its own origin: it compares host and port, not who answers. The browser's Basic login is kept per origin, so such a name has none there (the named limit of Task 1) | open, accepted limit, named 2026-11-29 |
| FL-148 | `tests/postgres/approvals_race.pgtest.ts` (eight approvals of one message at once, Approve against Change and against Drop, eight campaign approvals, the office role's grants) needed a PostgreSQL server | closed 2026-11-29: `pnpm test:pg` on a throwaway PostgreSQL 17, 33 files, 166 passed |
| FL-156 | Security review A-1: the follow-up page's cancel (`/follow-ups/run-cancel`) said No to a campaign still waiting for its yes, outside `/approvals` and with no hash. It now acts only on a run that already has its yes; a waiting run is refused and nothing is written. The assistant's tools and `/approvals` cancel as before | fixed in `238b982`; `admin_approvals_edge.test.ts` "run-cancel refuses a campaign that is still waiting for its yes", "run-cancel on an approved run still cancels it" |

## 2026-12-12: the phone API (lane `wt/phone-api`), implemented and tested in simulation only

Proof: `pnpm vitest run tests/integration/phone_api tests/security/phone_api_owner_only.test.ts` (PGlite, a
scripted model, fakes; see the session log for the counts at the lane's last commit), plus `pnpm lint`,
`pnpm typecheck` and `pnpm boundaries`. What it is: `pnpm phone:api` (`src/owner/phone_api/`), the v1 and
v2 routes of `docs/mobile/api-contract.md`, pairing (`pnpm phone:pair|devices|unpair`, migration 0019) and
the test drive's phone API. Nothing was run against a real phone, a real PostgreSQL, Tailscale, a real
model, or a real send. Runbook: `docs/runbooks/phone.md`.

| Id | What is open or unproven | State |
|---|---|---|
| FL-157 | No real phone has paired or called the API; the mobile app is built in its own lane. Only in-process requests (`app.inject`) prove the routes | open, named 2026-12-12 |
| FL-158 | Never run on a real PostgreSQL: migration 0019 and the pairing transactions (the lockout's counting under concurrent wrong codes) are proven on PGlite only. `pnpm test:pg` has no phone test yet | open, named 2026-12-12; 2026-12-13: migrations 0019 and 0020 now run on a real server in `pnpm test:pg` (every scratch database is migrated) and the phone tables' grants are proven there; the pairing transactions still are not |
| FL-159 | Face ID is the app's check: the server cannot see it. The server decides by what the phone saw (hashes, versions, totals, quantities), as the record pages do; a stolen unlocked phone with the app open can approve | open by design, named 2026-12-12 |
| FL-160 | The phone API and `pnpm owner:server` each run their own assistant runner on one database. Tasks are taken over across runners (silent for 60 s) and a stop is a database flag, but "stop everything" ends the computer control of this process's runner at once and of the other only when its next heartbeat reads the stop | open, named 2026-12-12; narrowed 2026-12-13: `POST /stop-everything` now answers `stopped_here` and `pending_elsewhere` (live tasks of another runner, asked to stop and stopping at its heartbeat) instead of a bare `stopped: true` (`tests/integration/phone_api/ask.test.ts`, simulation) |
| FL-161 | Tailscale `serve` is documented, never run here; the API does not check the Host header (a bearer token, no cookies, and requests with Origin or a cross-site Sec-Fetch-Site are refused) | open, named 2026-12-12; narrowed 2026-12-13 (D-159, lane prodready): the API now answers only when the Host header names an allowed host (loopback names, a named `PHONE_API_HOST`, `PHONE_API_ALLOWED_HOSTS`), else `421 wrong_host`, before the token is read; tested in simulation (`tests/integration/phone_api/hardening.test.ts`, `tests/unit/phone_api/guard.test.ts`) and with curl against a local run (see FL-210). Open: Tailscale serve still never run here |
| FL-162 | No rate limit on authenticated routes; `POST /pair` is limited only by the lockout (five wrong codes lock every open code) | open, named 2026-12-12; fixed 2026-12-13 (D-159): token buckets per paired phone (120 at once, 4/s), per caller address for codes compared by `POST /pair` (10, 1 per 6 s) and for wrong tokens (30, 1 per 2 s; lookup first, so the paired phone is never slowed); `429 rate_limited` with `Retry-After`. In one process's memory: a restart refills them. Tested in simulation (`hardening.test.ts`) and with curl (30 x 401 then 429, `retry-after: 2`) |
| FL-163 | Inbox threads read the newest 300 rows of each source (calls, inbound, outbound, simulated outbox): an older contact's thread is missing from the list until a new item comes. No read marks: `unread` equals `needs_reply` | open, named 2026-12-12 |
| FL-164 | Money in `/money` is the business currency's only (or the first one found); a business with two currencies sees one in the summary (each invoice keeps its own) | open, named 2026-12-12 |
| FL-165 | Photos sent for stock intake keep their metadata (as FL-42); payments are written from minor units as two-decimal amounts (the office's parser), so a currency with other decimals is not handled | narrowed 2026-12-13: every photo the phone sends is cleaned (src/domain/images) before it is kept and every photo byte route cleans on the way out; a phone payment in a currency whose minor unit is not a hundredth is refused `422 unsupported_currency` (the office ledger still keeps hundredths only). Open: photos kept from the computer's inbox folder or page before cleaning still hold metadata on disk. Tested in simulation: `pnpm vitest run tests/integration/phone_api tests/unit/pricing/currency_units.test.ts` |
| FL-166 | Review 2026-12-13 M1: the runtime and office roles could `SELECT` pairing-code and device-token digests, and a code's plain SHA-256 can be searched offline in minutes, a path from a compromised public process to a paired phone with the owner's power | fixed 2026-12-13 on `wt/review-fix`: statement 9 revokes every privilege on `owner_agent_phone_*` from both roles, the checker reports `reads_phone_secrets`, and codes are stored as HMAC-SHA256 under the owner's key file (`var/phone_pairing.key`, 0600). Proven on PGlite (`tests/integration/db/runtime_role_check.test.ts`, `tests/integration/phone_api/pairing.test.ts`, `cli.test.ts`) and on a throwaway PostgreSQL 16 (127.0.0.1:54331, trust, no password; `pnpm test:pg`: 33 files, 166 passed, 1 skipped, 2026-12-13; `tests/postgres/runtime_role.pgtest.ts`). A deployed role keeps reading the tables until Bobby re-runs `pnpm db:grant-runtime` for both roles. The key file is not rotated; deleting it only voids unused codes |
| FL-167 | The mobile app does not yet follow the contract changes of 2026-12-13 (v1 as built 20 to 26: `sending`, `stopped_here`/`pending_elsewhere`, outcome `refused`, `POST /unpair`, the 60-character name, the pairing address rule, healthz 503). The server keeps `stopped` and every old field, so an older app still works, but it shows `refused` as unknown and does not revoke on unpair | closed 2026-12-13 by the mobile alignment commits 490234a5 to ae5d730a (re-review R4) |
| FL-168 | `phone:api` keeps the first pairing key it reads until restarted: if the key file is deleted or replaced while it runs, a fresh code from `phone:pair` is refused as wrong and counts toward the lockout. Restart `phone:api` after replacing the key (re-review R1) | open, 2026-12-13; closed 2026-12-13 (D-159, re-review R1): `pairingKeySource` looks at the key file's device, inode, size, times and mode at every pairing, before any code is compared, and reads it again on any change; a removed or unsafe file gives no key (refused, not counted). Tested in simulation: `pnpm vitest run tests/integration/phone_api/key_file.test.ts` (a replaced key, an in-place rewrite, a chmod 644, and a fresh code under a new key that pairs with zero failed attempts) |
| FL-169 | On a real phone, React Native's fetch follows redirects natively and ignores `redirect: "error"`; whether the bearer header follows a redirect to another host is up to the platform (OkHttp drops it; iOS not verified). The app's redirect refusal is proven only with a stubbed fetch (re-review R2) | open, 2026-12-13; narrowed 2026-12-13 (D-159, re-review R2): the app also refuses any answer whose `Response.url` is not on the paired base's origin (scheme, host, port; user info refused; an empty url tells nothing and is taken), so a followed redirect is never trusted; a 401 from elsewhere never unpairs. Tested with a stubbed fetch only (`mobile/src/__tests__/transport.test.ts`). Still open: whether the platform sent the bearer header along on the redirect, and whether `Response.url` is set on both platforms; not observed on a device |
| FL-210 | Production hardening of the phone API (D-159) was run once against a throwaway local PostgreSQL 16 by curl (Host check, wrong-token limit, request ids, migration gate, SIGTERM), never behind Tailscale serve, never with a real phone, and never with a request in flight at SIGTERM | open, 2026-12-13; proving: `pnpm vitest run tests/integration/phone_api tests/unit/phone_api tests/integration/db/migration_check.test.ts` and the live run in `docs/sessions/2026-12-13-prodready.md` |
| FL-211 | The start gate for migrations (re-review R5) is in `pnpm phone:api` only; the other commands keep the column and enum gate, which cannot see a constraint-only migration. It reads `drizzle.__drizzle_migrations`, which only the owner role can read, so it is not offered to the runtime-role commands | open by design, 2026-12-13; proving: `tests/integration/db/migration_check.test.ts` and the live run (missing 0020 named, exit 1) |
| FL-212 | Rate limits and request ids live in one process's memory; nothing aggregates or ships the logs (stdout JSON only) | open, 2026-12-13 |
| FL-213 | The app's store config (`mobile/app.config.ts`, `mobile/eas.json`) is checked only by `expo config --type public` offline (`npm run config:check`) and Jest; no EAS build, no store upload, no prebuild was run. The identifiers `app.gandalf.owner` are placeholders Bobby must replace before the first store build; build numbers are 1 | open, 2026-12-13; FOR BOBBY |
| FL-214 | Android `blockedPermissions` (microphone, storage, media, overlay) and `allowBackup: false` were never seen in a built manifest; that the system photo picker works without the storage permissions on Android 12 and older is from the libraries' documentation, not observed | open, 2026-12-13 |
| FL-215 | The accessibility pass is a Jest walk of 30 screens (roles, names, labels, font scaling) and computed WCAG contrast; no VoiceOver or TalkBack session, no largest-text layout check on a device. The Approve card's swipe `accessibilityActions` sit on a view that is not focusable (the Approve and Decline buttons beside it do the same job) | open, 2026-12-13; proving: `cd mobile && npx jest src/__tests__/a11y.test.tsx` |
| FL-216 | The recovery screen (error boundary) is proven in Jest only; never seen on a device or on Expo web | open, 2026-12-13 |
| FL-217 | `npm audit` of mobile/ is zero through two `overrides` (glob 15.0.3, minimatch 11.0.13) that replace the versions jest's tooling and `@expo/fingerprint` ask for; jest (with and without coverage), tsc, `expo export --platform web` and a fingerprint ran with them, but `eas build` and `expo prebuild` did not | open, 2026-12-13; drop the overrides when SDK and jest ship fixed ranges |
| FL-218 | A POST that times out on the phone now says it may have been done (`no_answer`); a POST that fails with a network error still says "Nothing was sent", which is not certain when the connection broke after the request left | open, 2026-12-13 |
| FL-219 | `tests/security` BR-9 and BC-9 fail when the suite runs as root (they need a permission bit to bite); left unskipped: `knowledge/decisions.md` records no decision accepting `skipIf(isRoot)`, though `tests/integration/cli/preflight_spool.test.ts` uses it | open, 2026-12-13; FOR BOBBY to decide |
| FL-168 | `phone:api` keeps the first pairing key it reads until restarted: if the key file is deleted or replaced while it runs, a fresh code from `phone:pair` is refused as wrong and counts toward the lockout. Restart `phone:api` after replacing the key (re-review R1) | open, 2026-12-13 |
| FL-169 | On a real phone, React Native's fetch follows redirects natively and ignores `redirect: "error"`; whether the bearer header follows a redirect to another host is up to the platform (OkHttp drops it; iOS not verified). The app's redirect refusal is proven only with a stubbed fetch (re-review R2) | open, 2026-12-13 |

## 2026-12-13: the owner's writing style (lane `style`, D-155), implemented and tested in simulation only

Proof: `pnpm vitest run tests/unit/style tests/integration/phone_api/style.test.ts tests/integration/http/admin_style.test.ts`
and `cd mobile && npx jest src/__tests__/style.test.tsx` (PGlite, fakes, the mobile mock; counts in
`docs/sessions/2026-12-13-style.md`). Nothing ran against a real PostgreSQL, a real model, a real phone or a real send.

| Id | What is open or unproven | State |
|---|---|---|
| FL-170 | Migration 0021 (`writing_style_settings`, `writing_style_observations`) is proven on PGlite only, and a deployed public role gets read-only on the new tables only when Bobby re-runs `pnpm db:grant-runtime` for both roles after it is applied | open, 2026-12-13 |
| FL-171 | Customer-data stripping is heuristic (contact names, capitalised mid-sentence words, digits, emails, links, street shapes, cards). A lower-case name that is not on the message's contact is not stripped; it is still never stored, because phrases and words come only from a fixed English vocabulary and greetings and closings only from fixed shapes. Proven by unit and integration tests with fictional data, not by an audit of real messages | open by design, 2026-12-13 |
| FL-172 | Learning is best-effort and silent: it runs after the owner's yes or change is committed, so a crash in between, or a database error (swallowed in a savepoint), loses that one observation without a log line | open, 2026-12-13 |
| FL-173 | Not styled by code: the receptionist's queued messages, visit move and cancel messages, resale messages and automatic follow-up sends (their wording is the approved template; a styled template is only a draft until he approves it). The owner can restyle a waiting message by hand | open by design, 2026-12-13 |
| FL-174 | The guidance given to a drafting specialist is proven present in its system prompt (unit test) but its effect on a real model's drafts is not measured: no eval, no real model run | open, 2026-12-13 |
| FL-175 | The phone screen is proven with the mock and jest only; no real phone has shown it. A computer from before this section answers `404`, shown as an error with a retry (`/healthz` versions are unchanged) | open, 2026-12-13 |
| FL-176 | English only: closings, contractions, the vocabulary and the greeting shapes are English. A preview fills `{name}` with the fictional "Sam" | open, 2026-12-13 |
## 2026-12-13: routines (lane `recurring`, D-156), implemented and tested in simulation only

Proof: `pnpm vitest run tests/unit/recurring tests/integration/recurring tests/integration/phone_api/recurring.test.ts
tests/integration/http/admin_routines.test.ts tests/integration/http/admin_auth.test.ts` (PGlite, a scripted model,
a manual clock) and, in `mobile/`, `npm test` (jest with the mock). Nothing was run against a real model, a real
PostgreSQL, a real phone, or a running `pnpm clock` and `pnpm owner:server` pair.

| Id | What is open or unproven | State |
|---|---|---|
| FL-180 | Migration 0022 and the routines' transactions (the clock's `for update skip locked`, the one-live-run index under two clocks) are proven on PGlite only; `pnpm test:pg` was not run in this lane | open, named 2026-12-13 |
| FL-181 | A routine runs only while both `pnpm clock` (marks it due) and `pnpm owner:server` with a model (carries it out) run. Without the clock nothing is marked; without the owner server the run waits. Either way it runs once when they are back, and the phone and the page say which one is missing (`attention`, after 10 minutes). The phone API's own assistant runner does not start routine runs | open by design, named 2026-12-13 |
| FL-182 | The office role (inspection UI, the clock) may write `owner_routines`, so a compromised office process could store an instruction that becomes an owner-agent request. Every gated step of that task still waits for the owner's approval of the exact bytes; reading runs. Accepted so the clock and the computer's page can work without the owner role | open, accepted, named 2026-12-13 |
| FL-183 | The reader is English only and knows the shapes listed in D-156; "every other week", several times a day, "except", hourly and yearly are refused with a question. A bare 7 to 11 is read as the morning (shown in the read-back for the owner to confirm) | open, named 2026-12-13 |
| FL-184 | A routine's result reaches the owner as an event on the assistant's pages (`routine_result`, the task's own answer before it), as a count line in the morning briefing and debrief ("Routines: 1 ran, 1 waits for your approval."), and on the phone's Routines screen; there is no push notification to the phone | open, named 2026-12-13 |
| FL-185 | A run waiting for an approval keeps the routine's one live run: later due times are folded into it (`missed`) until the approval is answered or expires, so a weekly report can be skipped while a draft waits | open by design, named 2026-12-13 |
| FL-186 | The phone screens are proven with jest and the mock only (the mock's reader is a small stand-in for the computer's); no real phone ran them and no screenshot walk was made in this lane | open, named 2026-12-13 |
| FL-187 | Two ways to repeat something remain: the older standing tasks (`set_standing_task`, `owner_agent_schedules`, fired by the owner server, days and a time only, no pause or history) and routines. The assistant's routines desk prefers routines; folding the old ones in is not done | open, named 2026-12-13 |
| FL-188 | Erasing a contact blanks a routine that names them and stops it for good; the owner is not told which routine went (the audit counts only). A routine's own owner-agent tasks are erased by the owner agent's retention, not this one | open, named 2026-12-13 |

## 2026-12-13: connections (lane `connections`, D-157), implemented and tested in simulation only

Proof: `pnpm vitest run tests/unit/connections tests/integration/connections tests/integration/phone_api/connections.test.ts tests/integration/http/admin_connections.test.ts tests/security/connections_owner_only.test.ts --maxWorkers=1`
(PGlite, fake Google and Intuit, a fake browser on the loopback listener) and, in `mobile/`, `npx jest src/__tests__/connections.test.tsx`.
What it is: `pnpm connect` (OAuth with PKCE, `src/cli/connect.ts`), adapters `src/adapters/{oauth,google_gmail,google_calendar,quickbooks}`,
services `src/services/connections/`, migration 0023, the phone section "connections" of `docs/mobile/api-contract.md`,
More > Connections in the app, and Settings > Connections on the desktop. Runbook: `docs/runbooks/connections.md`.

| Id | What is open or unproven | State |
|---|---|---|
| FL-190 | Nothing has been run against a real Google or Intuit account, a real browser sign-in or a real PostgreSQL: the endpoints, scopes and answer shapes are from the documentation (docs/research/2026-12-13-connections.md) and proven only against fakes written from it | open, named 2026-12-13 |
| FL-191 | Reading is not on a timer: a connection reads only when asked (`pnpm connect sync`, phone Read now, desktop Read now). Busy times and invoices are as fresh as the last read | open, named 2026-12-13 |
| FL-192 | Intuit accepts a `localhost` redirect for development keys only; production keys need an https redirect this computer does not have. `--production` is built and tested against the fake only | open, named 2026-12-13 |
| FL-193 | Intuit does not document PKCE; the code sends `code_challenge` (S256) with the client secret and checks `state` on its own either way. Whether Intuit enforces the challenge is unknown | open, named 2026-12-13 |
| FL-194 | Google has no drafts-only scope: `gmail.compose` also allows sending. Gandalf's Gmail port has no send method and a test asserts no send call is ever made, but the grant itself would allow it. Gmail scopes are restricted: outside "Testing" the app needs Google's verification | open by design, named 2026-12-13 |
| FL-195 | QuickBooks invoices are shown beside Money, not added to its totals or the office ledger (no double counting, no reconciliation). A reminder can be approved only while Gmail "Draft replies" is on; an invoice whose amounts are not exact in minor units is skipped and counted, not rounded | open by design, named 2026-12-13 |
| FL-196 | A Google app in "Testing" loses its refresh token after 7 days; Intuit refresh tokens last 100 days and rotate. Either ends as "Connect again" (state `needs_reconnect`, uses off) and needs `pnpm connect` again; nothing renews it unattended | open, named 2026-12-13 |
| FL-197 | An approved draft is claimed before the Gmail or Calendar call. If the program stops between the claim and the answer, the draft leaves the queue without a result and is not retried; a timeout after Google made the draft or event is recorded as failed although it exists (a duplicate draft is possible on a second approval of a new draft; nothing is ever sent) | open, named 2026-12-13 |
| FL-198 | Connection records past 30 days (decided or expired drafts, whose words are personal data, and invoices not seen) are purged only when some connection reads, not by `pnpm retention:purge`. After every connection is disconnected, its decided drafts stay until a connection reads again (waiting drafts are withdrawn and read data deleted at once) | *Closed in simulation 2026-12-13 (D-161, review F-7):* `pnpm retention:purge --confirm` also deletes them (`purgeExpiredPersonalData`), proven by `tests/integration/connections/services.test.ts` "the retention purge deletes ..." on PGlite |
| FL-199 | The phone server and the desktop page can read and disconnect only when started with the same `CONNECTIONS_*` and client settings as `pnpm connect`; otherwise they switch and narrow only (`503 connections_off`). A phone API older than this section answers 404 and the app shows its error view on More > Connections | open, named 2026-12-13 |
## 2026-12-13: push alerts and hold-to-talk (lane `pushvoice`, D-158), implemented and tested in simulation only

Proof: `pnpm vitest run tests/integration/phone_api/push.test.ts tests/integration/phone_api/voice.test.ts
tests/unit/adapters/push tests/unit/adapters/voice tests/unit/cli/phone_pushvoice.test.ts
tests/unit/owner/push_words_and_clips.test.ts tests/security/push_voice_owner_only.test.ts` (PGlite, a fake
push sender, a fake voice, a fake fetch), and in `mobile/` `npm run typecheck` and `npx jest`
(`src/__tests__/pushvoice.test.tsx`, Jest doubles of expo-notifications and expo-audio). Counts are in
`docs/sessions/2026-12-13-pushvoice.md`. No push was sent to Expo, Apple or Google, no recording was made on
a phone, and no voice provider was called.

| Id | What is open or unproven | State |
|---|---|---|
| FL-200 | No real push has been sent: there is no Expo project, Apple Developer membership, APNs key, Firebase project or FCM key, or Expo access token (all Bobby's, mobile/README.md). The Expo adapter is proven only against a fake fetch, in the shapes of Expo's docs as read 2026-12-13 | open, named 2026-12-13 |
| FL-201 | The time-sensitive entitlement (`ios.entitlements`) and the Android channels are configured but never built: whether iOS shows an urgent alert through Focus needs a signed build with the capability, and the owner allowing time-sensitive alerts | open, named 2026-12-13 |
| FL-202 | The beat reads the assistant's events from where the stream stood when `pnpm phone:api` started: a reminder, brief or answer made while it was down is not pushed (open alerts, approvals and questions are, being read each beat). Events held by the rate limit are kept in memory for 6 hours | open by design, named 2026-12-13 |
| FL-203 | The hear and speak limits (one at a time, 20 and 30 in ten minutes) are kept in the phone API's memory and reset on restart; the push limits are counted from the database | open, named 2026-12-13 |
| FL-204 | The voice box (`PHONE_VOICE=voicebox`) reads WAV only and an Android phone records M4A: Android's recordings are refused there with a plain message. Nothing on the computer converts audio | open, named 2026-12-13 |
| FL-205 | Hold-to-talk never ran on a phone: the iPhone's linear-PCM WAV file, the Android M4A, the 60-second stop, the VoiceOver double-tap mode and the spoken answer fetched with a bearer header (expo-audio `headers`) are proven only with Jest doubles; the server's length reading is proven with built clips, not recorder output | open, named 2026-12-13 |
| FL-206 | A tapped alert opening its screen (also from a cold start through `getLastNotificationResponseAsync`) and the token refresh listener are proven only with Jest doubles | open, named 2026-12-13 |
| FL-207 | Push goes through Expo's servers and then Apple's or Google's: the words are fixed and hold no customer data or money, but the `data` carries the link's ids (approval, alert, task ids) and the badge count | open by design, named 2026-12-13 |
| FL-208 | A push is in addition to the owner alert's own delivery and does not change it: an alert's `status` and acknowledgement are unchanged by a push, and acknowledging still needs a tap in the app (or the computer) | open by design, named 2026-12-13 |
| FL-209 | Migration 0024 sits at journal index 21 (lanes holding 0021 to 0023 run beside this one): on merge, the journal's order and the snapshots' `prevId` chain must be re-checked and `pnpm db:grant-runtime` re-run for both roles. Migration 0024 ran on PGlite only, not on a real PostgreSQL | open, named 2026-12-13 |

## 2026-12-13: review fixes for the five lanes (D-161), implemented and tested in simulation only

Proof (this machine, 2026-12-13): the vitest files named in `docs/sessions/2026-12-13-myco-gaps-review-fixes.md`
on PGlite with fake providers, `pnpm test:pg` against a throwaway PostgreSQL 16 on 127.0.0.1 (33 files, 167
passed, 1 skipped), and `npx jest` in `mobile/`. Nothing ran against Google, Intuit, Expo or a phone.

| Id | What is open or unproven | State |
|---|---|---|
| FL-220 | The public runtime role now holds nothing on `connection_drafts`, `connection_invoices`, `connection_seen`, `owner_routines`, `owner_routine_runs` and `writing_style_...` (statement 9 of the public kind, checker problem `reads_owner_records`). A database granted before this keeps SELECT there until `pnpm db:grant-runtime` is run again for the public role; `pnpm preflight` reports it. `pnpm deliver --approve` on the public role no longer reads the style switch, so an approval given that way teaches no style (it could not write there before either) | open until the grant is re-run on each real database, named 2026-12-13 |
| FL-221 | The lock that serializes refresh, connect and disconnect (`var/connections/<name>.lock`, O_EXCL) is proven with two vault objects in one process and a fake provider, not with two real programs against Google or Intuit. A dead holder is recognised by its process id on this computer only; a lock left on a folder shared with another computer waits for the two-minute stale age. A program that waits 30 s gives up with "busy" (its read fails and is tried at the next read) | open, named 2026-12-13 |
| FL-222 | Gmail and Calendar sharing one Google permission rests on Google's documentation ("Revocation removes all OAuth 2.0 scopes previously granted to a project"), not on a real account. While the other is connected, a disconnect deletes the sign-in here and does not revoke at Google (`shared_grant_kept`), so Google keeps listing Gandalf until the last of the two goes. If the two were connected with different Google accounts, the first one's permission stays at Google (deleted here, never used) until the owner removes it at myaccount.google.com/permissions, which the note says | open, named 2026-12-13 |
| FL-223 | Gmail reads only a chosen label; with none chosen it uses a label named "Gandalf" if one exists, else reads nothing and says how to make one. A connection made before 2026-12-13 stored `INBOX` as its label and keeps reading the whole inbox until `pnpm connect label Gandalf` (or another label) is run; only lane databases can hold such a row | open, named 2026-12-13 |
| FL-224 | An emailed STOP opts out at once only when the sender is exactly one contact's stored address (after trimming, same letter case); anything else is held as an uncertain STOP with a task for the owner. Anyone can still forge a From line with a known customer's exact address: Gmail's SPF, DKIM and DMARC verdicts are not read, so a forged STOP still opts that customer out (the safe direction: fewer messages, never more) | open, named 2026-12-13 |
| FL-225 | Erasing a contact deletes connection drafts whose `to` is their address or whose visit is their appointment, and invoices whose customer address is theirs. An invoice with no customer address, or under a name only, is not found; a QuickBooks invoice still open there comes back at the next read while "read invoices" is on, until it is changed at QuickBooks. Drafts already made in Gmail or events already on the calendar are the owner's, outside Gandalf | open, named 2026-12-13 |
| FL-226 | Calendar visit approvals now rebuild the shown words from the stored target (title, details, place, calendar name, time zone) and refuse any difference. A visit drafted before 2026-12-13 has no calendar name or time zone in its target and is refused as changed; the owner says no to it and adds the visit by hand, since the same visit is drafted again only after the old draft is purged (30 days after it is decided or expires) | open, named 2026-12-13 |
| FL-227 | **Found on a real PostgreSQL 16 (2026-12-13):** the office role (`pnpm admin`, `pnpm clock`) has no DELETE anywhere (the checker refuses DELETE for every runtime role), but the admin's Read now (`purgeOldConnectionRecords`, busy times and invoices replaced), Turn off and Disconnect (`forget`), and the style page's reset and learning (`writing_style_observations` trimmed) delete rows: on a real server each fails with 42501. The phone API runs as the owner role and is not affected; the PGlite tests run as a superuser and did not see it. Needs a decision: DELETE on these few tables for the office role with a checker exemption, or doing these from the owner role only | closed 2026-12-13 (D-162): the office role holds DELETE on exactly these five tables (statement 10, `OFFICE_DELETE_TABLES`); proven on a real PostgreSQL 16 by `tests/postgres/office_delete_role.pgtest.ts`. See FL-230 to FL-234 |
| FL-228 | Answers from Google and Intuit are cut at 2 MB while streaming (at most one network chunk past it is held) and a larger declared length is refused unread; proven with fake responses only | open, named 2026-12-13 |
| FL-229 | Style learning: `stripPersonal` does not catch lower-case names ("hi bob") or a street named without a number; the guarantee rests on the fixed vocabulary in `extractFeatures`, and the reviewer's cases are held as tests. The routine reader asks about "today", "tonight" or "tomorrow" only at either end of the instruction ("send me tomorrow's visits" stays an instruction) | open, named 2026-12-13 |

## 2026-12-13: the office role deletes from five tables (FL-227, D-162), tested in simulation and on a throwaway PostgreSQL 16

Proof (this machine, 2026-12-13): `tests/unit/db/runtime_role.test.ts` and
`tests/integration/db/runtime_role_check.test.ts` (PGlite), and `pnpm test:pg` against a throwaway PostgreSQL
16 on 127.0.0.1 (34 files, 172 passed, 1 skipped), whose `tests/postgres/office_delete_role.pgtest.ts` runs Read
now, Turn off, narrowing, Disconnect, style learning and Reset as the office role with fake providers. Not
run against Bobby's database, Google or Intuit.

| Id | What is open or unproven | State |
|---|---|---|
| FL-230 | A database granted before D-162 keeps the old office grants: Read now, Turn off, Disconnect and the style page still fail there with 42501 until `pnpm db:grant-runtime --runtime <office role> --owner <owner role> --office` is run again (a public role needs the same re-run only to take DELETE back from one that was the office's) | open until the grant is re-run on each real database, named 2026-12-13 |
| FL-231 | The office role may delete any row of the five tables, not only the rows the code chooses: a taken-over admin or clock session could empty the busy times, invoices, drafts, mailbox ids and learned style. All five are copies of what a connection read (back at the next Read now; a cleared `connection_seen` means old Gmail messages may be read and drafted again) or what was learned (relearned from approvals); a waiting draft deleted this way is never sent. Such a delete writes no audit row; the append-only audit tables themselves stay out of reach | open (accepted by D-162), named 2026-12-13 |
| FL-232 | The five were found by an import walk from the office role's commands and a search for `.delete(` and `delete from`; a DELETE added later on an office path to a sixth table passes every PGlite test (they run as a superuser) and fails only on a real server with 42501. `tests/postgres/office_delete_role.pgtest.ts` covers the actions named, not every future one | open, named 2026-12-13 |
| FL-233 | Proven on PostgreSQL 16 only; the checker's PostgreSQL 17 branch (`MAINTAIN`) and PostgreSQL 15 were not run with the tenth statement | open, named 2026-12-13 |
| FL-234 | The phone API runs as the owner role, so its Read now, Disconnect and style reset never needed this grant and are unchanged; were the phone API ever moved to the office role, it would rely on these same five tables | open (note), named 2026-12-13 |

## 2026-12-13: re-review fixes N-1 to N-6 and the mobile config check (D-163), tested in simulation and on a throwaway PostgreSQL 16

Proof (this machine, 2026-12-13): `tests/integration/connections/services.test.ts`,
`tests/integration/connections/cli.test.ts`, `tests/unit/connections/oauth.test.ts`,
`tests/unit/style/personal.test.ts` and `tests/security/ci_workflow.test.ts` on PGlite with fake providers;
`EXPO_OFFLINE=1 npm --prefix mobile run config:check`; `pnpm test:pg` on a throwaway PostgreSQL 16; and a
six-process probe of the file vault (below). Nothing ran against Google, Intuit, Expo or a phone. Commands and
counts: `docs/sessions/2026-12-13-myco-gaps-review-fixes.md`, addendum "Re-review fixes (D-163)".

| Id | What is open or unproven | State |
|---|---|---|
| FL-235 | Two Google disconnects at once now revoke exactly once (one Google-wide lock, `var/connections/google.lock`; a sibling keeps the grant only while `connected` with a readable sign-in). Proven with the in-memory vault and a fake Google, not two real programs against Google. Connect's own clean-up revoke (nothing usable was granted) still skips when the other Google connection is in any state but disconnected and does not take the Google lock: a connect that ends that way while the other is being disconnected can leave an unused permission at Google until the owner removes it at myaccount.google.com/permissions | open, named 2026-12-13 |
| FL-236 | Erasing a contact (amends FL-225): a calendar visit draft of their appointment always goes; replies, reminders and invoices found only by address go only when no other contact that is not erased holds the same address. Otherwise they stay, with the address, and are counted as `connection_drafts_kept` / `connection_invoices_kept`; they go when the last holder of the address is erased, or with the 30-day purge (decided drafts, invoices not seen again). Reply drafts store no contact id, so an address that only this contact holds but that a caller merely stated still matches. Proven on PGlite with fake providers | open, named 2026-12-13 |
| FL-237 | An emailed STOP now matches one contact's stored address in full, letter case aside (amends FL-224's "same letter case"); an address two contacts hold is held for the owner. Gmail's sync makes a contact for any unknown sender before recording the message, so a STOP from a new address opts out that address at once (only that one). Forgery is still FL-224 | open, named 2026-12-13 |
| FL-238 | The vault lock (amends FL-221): a stale lock is removed only under an O_EXCL breaker file named for its exact text, never renamed, so the three-way race of re-review N-2 cannot let two holders in; a release uses the same path. Still single-machine by design: a live holder that runs past the 2-minute stale age is taken over (refresh and revoke requests time out at 20 s); a reused pid on this computer and namespace makes waiters wait for the stale age; a lock or breaker file written on another computer or in another container is judged by age only, and one written before D-163 (no host line) by its pid. A breaker that crashes after removing the lock leaves its file, named for a lock that is gone (it blocks nothing). Proven by unit tests in one process and a probe of six processes on one folder with dead locks planted (3 runs, counter 360/360, never more than one holder, nothing left behind), not by two real Gandalf programs | open, named 2026-12-13 |
| FL-239 | `stripPersonal` learns nothing from text over 8000 characters (returns ""), so a longer owner message teaches no style; current inputs are at most 4000. The spoken-email pattern's "dot" chains are bounded at eight (an email said aloud with more is not caught by it; the vocabulary filter still applies, FL-229). Other patterns are still above linear on adversarial text but bounded by the cap: 62 ms at most measured at 8000 characters on this machine | open, named 2026-12-13 |

## 2026-12-13: final check of the combined lanes (stages/07_review/output/2026-12-13-myco-gaps-final-check.md)

| Id | Limit | State |
|---|---|---|
| FL-240 | Vault lock: three crashed breaker files in a row on one lock leave that connection "busy" until the `.break` files are deleted by hand (final check V-1). Needs three processes killed within a few system calls of each other | open, 2026-12-13 |
| FL-241 | `pnpm connect` does not take the `google` lock: a Gmail disconnect during a Calendar reconnect can revoke the new grant at Google; the connection then shows `needs_reconnect` (V-2) | open, 2026-12-13 |
| FL-242 | A Google disconnect that waits out the 30 s lock answers a generic 500 on the admin page and the phone, not a plain "busy, try again" (V-3) | open, 2026-12-13 |
| FL-243 | Erasing the two holders of one email address at the same moment keeps their connection rows until the 30-day purge (V-4) | open, 2026-12-13 |
| FL-244 | Over the 8000-character cap, an empty style observation is still stored and edit signals count every word as added; no caller reaches the cap today (V-5; corrects FL-239's "learns nothing") | open, 2026-12-13 |
| FL-245 | A spoken email with more than eight "dot" parts keeps its first parts before the stripped address (V-6); only style learning reads the result, through a fixed vocabulary | open, 2026-12-13 |

## 2026-12-13: lane onboard (D-164)

Proof for every line: `npx vitest run tests/unit/onboarding tests/integration/phone_api/onboard.test.ts tests/integration/http/admin_setup.test.ts tests/integration/cli/onboard_website.test.ts tests/integration/evals/practice.test.ts --maxWorkers=1` and `cd mobile && npm test`; session `docs/sessions/2026-12-13-onboard.md`.

| Id | What is open or unproven | State |
|---|---|---|
| FL-250 | The website import has read only fictional pages from a table (`FakeWebsite`) and the guards were tested with a stand-in resolver and transport. The real `node:https` transport (`nodeTransport`: pinned lookup, peer check, byte cap) has not connected to any real website from this container; no real owner's site has been read | open, named 2026-12-13 |
| FL-251 | The website reader uses no proxy: on a computer that reaches the internet only through a proxy, reading fails (`network` or `dns_failed`). A proxy would resolve names itself and the address check would not hold, so this is by design until a pinned-proxy design is reviewed | open, named 2026-12-13 |
| FL-252 | Extraction is English and rule-based: hours in other languages or unusual forms, services shown only as images or in scripts (pages built by JavaScript are read as their HTML only), and policies not under a recognisable heading or sentence are not proposed (they stay unknown). Text quotes can include marketing words; the owner reviews each before it is written | open, named 2026-12-13 |
| FL-253 | A fact from JSON-LD is shown with a quote made from the data (`name: ...`, `openingHours: ...`), not words visible on the page; a site's structured data can differ from what its pages say. The services list's quote is its items joined with "; " | open, named 2026-12-13 |
| FL-254 | Accept writes the file named by `OWNER_BUSINESS_CONFIG` (phone) or `ADMIN_BUSINESS_CONFIG` (desktop). When that is the client's own `config/business/business.yaml` (the default), Accept is refused (`client_file`) and only `pnpm onboard --website ... --client-file` writes it. The receptionist and assistant use accepted facts after their next restart (as for every fact) | open, named 2026-12-13 |
| FL-255 | The model pointer (`ONBOARD_MODEL_READ=on`) is tested with a stand-in pointer only; no real model has been asked. Its prompt carries public page text; a site's text could try to steer it, and the only defence is that a pointer must quote words on the page and pass the fixed rules (it can still choose which true words to point at) | open, named 2026-12-13 |
| FL-256 | The practice call is a scripted text simulation (the same scripted answerer as `pnpm practice`): it shows what the business file makes the receptionist say for one question, not a real voice call, not a model's wording, and it never touches a carrier. A practice run takes several seconds (a child process); the phone waits up to 150 s | open, named 2026-12-13 |
| FL-257 | The checklist's "Phone line" is done only after a non-simulated call in the last 30 days is recorded; it cannot see a line that is set up but has had no call. "Alerts" counts live push tokens, not whether `PHONE_PUSH=expo` is on. The phone shows Setup in More, not on Today | open, named 2026-12-13 |
| FL-258 | One import and one practice call at a time per server process (a second gets `409 busy`); the guard is in memory, so the phone API and the desktop page can each run one at the same time against the same file (the file writer's lock keeps writes whole) | open, named 2026-12-13 |
| FL-259 | `pnpm db:migrate` (migration 0025: `website_imports`, `fact_proposals.source_url`/`import_id`, source `website`) has been applied only to PGlite in tests, not to the owner's PostgreSQL; re-run `pnpm db:grant-runtime` after it so the runtime roles see the new table as read-only | open, named 2026-12-13 |
## 2026-12-13: live calls, missed-call text-back, reply by text (lane livecalls, D-165)

Proof (this machine, 2026-12-13): `tests/integration/livecalls/` (a simulated voice call through the brain's
carrier transport and through the test phone, a web chat through the site, text-back through the follow-up
engine, the phone routes), `tests/integration/http/admin_live.test.ts`, `tests/security/livecalls_boundary.test.ts`,
`tests/unit/livecalls/owner_line.test.ts` on PGlite with a scripted model and fake carrier; mobile
`src/__tests__/livecalls.test.tsx` against the mock computer. Implemented and tested in simulation only: no real
call, text, carrier, phone or browser was used. Commands and counts: `docs/sessions/2026-12-13-livecalls.md`.

| Id | What is open or unproven | State |
|---|---|---|
| FL-260 | The owner's word reaches a voice call only at the call's next turn: when the caller next stops talking, or at the receptionist's silence prompt. While the caller talks, or while a reply is being spoken, it waits; nothing interrupts the receptionist mid-sentence. A line waits at most until the call ends, then shows `not_reached` | open, named 2026-12-13 |
| FL-261 | Who holds a web chat (taken over or not) is kept in the brain's memory for that conversation, rebuilt from nothing after a brain restart: after a restart the receptionist answers again although the owner's view still says he holds it, until he hands it back and takes it over again | open, named 2026-12-13 |
| FL-262 | The live feed is polled (phone every 2 to 4 seconds, the computer's page by its Refresh link, the visitor's chat every 5 seconds while it has a message). No push, no server-sent events; a busy computer sees one `GET /live/:id` per open phone screen every 2 seconds | open, named 2026-12-13 |
| FL-263 | Face ID before the owner's first act into a live call is asked by the phone only; the computer accepts any paired phone's request, as for other phone acts that are not approvals | open, named 2026-12-13 |
| FL-264 | "What they seem to want" is read by code from what the call has stored (leads, read-backs waiting, product requests, callback task, urgent flag); before the receptionist stores anything it says "Not clear yet." even when the caller has said a lot | open, named 2026-12-13 |
| FL-265 | Missed-call text-back sends only within the follow-up engine's switches and delivery settings, all off by default; with `automatic` chosen a text is put in the outbox with no per-send yes. The consent basis for texting a number that called but never spoke (implied by the call itself) is a legal question for counsel before a real line is used (as `docs/decisions/open_questions.md` keeps for texting in general) | open, named 2026-12-13 |
| FL-266 | Changing the default of `missed_call_text_back_sending` to `owner_approves_each` changes what a line that already had function 1 on does: its missed-call texts now wait in Approve. The test drive (`scenario_seed`) sets `automatic` to keep its walk-through | open, named 2026-12-13 |
| FL-267 | A reply by text is drafted only in reply to the contact's last inbound text, to the number on the contact; a contact who texted from another number than the stored one gets the reply at the stored number | open, named 2026-12-13 |
| FL-268 | Migration `0026_live_calls` was made on top of `0024`; lane 0025 is another lane's. Merging both needs the drizzle journal and the 0026 snapshot's `prevId` reconciled (re-run `pnpm db:generate` after both are in, check it makes nothing) | open, named 2026-12-13 |
| FL-269 | The owner's line is checked by the spoken-claims guard with an empty ledger on the computer and again by the brain with the call's ledger. Money, said in digits or in words ("about four hundred dollars"), is refused; a time ("Tuesday at 10") or a phone number ("555-0100") is not a figure to the guard and is said as written. The guard covers what it covers for the receptionist's own lines, no more | open, named 2026-12-13 |
## 2026-12-13: lane quotes, estimates from the phone and accepted by link (D-166), tested in simulation

Proof (this machine, 2026-12-13): `tests/integration/office/quotes.test.ts`,
`tests/integration/http/site/estimate_link.test.ts`, `tests/integration/phone_api/quotes.test.ts`,
`tests/unit/quotes/`, `tests/security/quotes_boundaries.test.ts` on PGlite with the scripted drafter, and the
phone app's jest tests against the mock computer. Nothing ran against Anthropic, a phone, a real site address or
a real customer. Commands and counts: `docs/sessions/2026-12-13-quotes.md`.

| Id | What is open or unproven | State |
|---|---|---|
| FL-270 | Acceptance on the link is a typed name, a tick and the recorded time (plan D5), with the SHA-256 of the version shown and a keyed hash of the address. No e-signature vendor, no identity check, no emailed copy to the customer. Ask counsel before the first real customer accepts this way | open, named 2026-12-13 |
| FL-271 | The public database role holds INSERT and UPDATE on `estimate_answers` (as on other public tables); there is no append-only trigger, because erasure must blank names and questions (R-21). A public role could change an answer row before the owner's side settles it; settling checks the version hash and the estimate's state, not the row's history | open, named 2026-12-13 |
| FL-272 | An answer is applied only when the owner's side next reads estimates or answers (phone lists and detail, `/quotes/answers`, admin pages). An acceptance waits as an unsettled row until then, and the push "A customer answered an estimate." is raised from the open answers when push runs. There is no background settler | open, named 2026-12-13 |
| FL-273 | An acceptance applied by the system marks the estimate accepted but leaves the lead `quoted` (quoted to won is an owner-only step); it records `lead_not_won` in the audit and the owner moves the lead | open, named 2026-12-13 |
| FL-274 | Draft-for-me was run only with the scripted drafter. The Anthropic adapter (`OWNER_ESTIMATE_DRAFTER=anthropic`, `claude-opus-5-5`, JSON schema output) has never called the real API: it needs Bobby's API key in the computer's environment and his word before a real call. The catalogue sent is at most 500 items in use; a larger price book is cut | open, named 2026-12-13 |
| FL-275 | The link needs `website.address` and `SITE_LINK_SECRET` (Bobby sets the secret; no agent creates it). Without both, estimate messages carry no link and the phone preview says links are off. The site was run only under `fastify.inject`, never on a public address or behind a proxy; the address hash takes IPv6 by its /64 | open, named 2026-12-13 |
| FL-276 | The link page shows the estimate's notes and terms (they are customer-facing on the printed estimate too). Anything private the owner writes in notes is shown to the customer; the phone and admin label the field "notes for the customer" | open (note), named 2026-12-13 |
| FL-277 | Own-line prices from the phone go through the office's two-decimal amounts (`officeLedgerDecimal`), so a business whose currency has no or three minor digits (JPY, KWD) is refused an own-line price from the phone (`not_allowed`); price book lines still work. Not reachable today: the configured currency is CAD | open, named 2026-12-13 |
| FL-278 | Templates keep price book codes, not prices: a template line whose item was retired comes back `needs_price` with a note. Templates have no sharing, ordering or folders, and at most 60 lines | open (note), named 2026-12-13 |
| FL-279 | The phone app's quote screens were checked with jest against the mock computer and typecheck only; not on a phone, not in a simulator, and no screenshots were taken. The hold-to-talk button in draft-for-me depends on the computer's voice setting (`/voice`, D-158) | open, named 2026-12-13 |
## 2026-12-13: Google reviews, owner reports and the weekly brief (D-167, lane reviews), tested in simulation only

Proof (this machine, 2026-12-13): PGlite integration tests with a fake Google Business Profile
(`tests/integration/reviews/`, `tests/integration/reports/`, `tests/integration/phone_api/reviews.test.ts`,
`tests/integration/http/admin_reviews.test.ts`, `tests/integration/connections/cli.test.ts`), unit tests
(`tests/unit/reviews/`), and the phone app's jest suite with its mock computer (`mobile/src/__tests__/reviews.test.tsx`).
Nothing ran against Google, a real database, a real phone or a real push service. Commands and counts:
`docs/sessions/2026-12-13-reviews.md`.

| Id | What is open or unproven | State |
|---|---|---|
| FL-280 | Google reviews are built against Google's pages as read on 2026-12-13 (`docs/research/2026-12-13-reviews.md`) and tested only with a fake. No call has reached Google: the account, location and review shapes, the 4096-byte limit, paging, error answers and the reply's moderation state are as documented, not observed. Needs Bobby's Cloud project approved for Business Profile API access (quota above 0), the three APIs enabled, `business.manage` on his consent screen, and his own `pnpm connect google_business` | open until a real read and one approved reply on his profile, named 2026-12-13 |
| FL-281 | Gandalf uses the v4.9 reviews API (`mybusiness.googleapis.com/v4`). Google lists the Business Profile Reviews API (`v1alpha`) as its successor; no turn-off date for v4.9 was announced on 2026-12-13. When Google sets one, `src/adapters/google_business/http.ts` must move (the port stays) | open (watch), named 2026-12-13 |
| FL-282 | `business.manage` is the only scope Google offers for reviews and it also allows changing the Business Profile. Gandalf's adapter has only four calls (accounts, locations, list reviews, put reply), but the stored sign-in itself would allow more to anyone who could unseal it (`var/connections.key` and the grant file) | open (accepted; Google offers no narrower scope), named 2026-12-13 |
| FL-283 | One business (location) is read per connection, up to 200 reviews (4 pages of 50, newest change first) per read; a review not seen in a complete read is deleted here, so with more than 200 reviews the older ones are not kept. Code writes a reply for at most 20 unanswered reviews of the last 90 days per read; older ones get one only when he asks ("Write a reply for me"). Reading is not on a timer: it happens on Read now (phone, desktop, `pnpm connect sync`), as for the other connections (FL-191) | open, named 2026-12-13 |
| FL-284 | A low rating is 1 or 2 stars (fixed in `src/domain/reviews/`). It is pushed once as an open signal when push is on; it stays flagged until he says he has seen it or a reply is posted. A review with no star rating is never flagged. Code's reply words are fixed sentences by rating band, then his writing style when on; they do not answer what the reviewer wrote, so he should read each before saying yes | open (design), named 2026-12-13 |
| FL-285 | A failed post (Google's error or no answer) is recorded as `failed` with its note on the reply and shown as "Not posted"; the phone sees only outcome `refused` from `/approvals`, not Google's reason. A reply Google holds or rejects shows `PENDING` or `REJECTED` only after the next read | open, named 2026-12-13 |
| FL-286 | Reports are counted by SQL from Gandalf's own records only (seeded demo rows left out): calls handled outside Gandalf, leads typed elsewhere, invoices in QuickBooks only and payments not recorded here are not counted. Lead sources: email (imported by the Gmail connection), website form, phone call, other. Response time is the median minutes from a lead that did not come by phone to the first message sent to them; a phone lead is answered on the call and is left out. "Overdue" is as of now, not as of each period's end. Money is summed per currency with no conversion | open (definitions), named 2026-12-13 |
| FL-287 | Weeks start on Monday and months on the 1st in the business time zone; labels are English only ("Week of Mon 7 Jan", "January 2030"). The current period is partial (counted to now). Tested across a DST change and a year end in simulation only; no real month of data has been reported | open, named 2026-12-13 |
| FL-288 | The weekly brief is sent only while the owner's server (`pnpm owner`, its day tick) or the phone API (`pnpm phone:api`, a 60-second tick) is running; weeks missed while both were off send one brief at the next tick, not one per week. It is an owner event of kind `briefing` and pushed as "Your brief is ready." only when push is on (D-158; push itself is simulation-proven only, FL-200 onward). The brief holds counts and money totals, no names and no customer words | open, named 2026-12-13 |
| FL-289 | Migration 0028 was generated after 0024 on this branch; lanes 0025 to 0027 are elsewhere. When merging, the journal must list 0025 to 0028 with strictly increasing `when` (0028's is 1797133261038) and 0028's snapshot `prevId` must be re-chained to 0027's (`drizzle-kit generate` should then say "No schema changes"). 0028 also re-creates the connection name checks with `google_business`; a lane that changed those checks must be merged by hand. `tests/postgres/runtime_role.pgtest.ts` (10 public-no-access tables) and the office-role pgtest were not run on a real PostgreSQL in this lane; its "five tables" wording now means seven | open until merged and `pnpm test:pg` is run, named 2026-12-13 |

## 2026-12-13: the phone in the field (lane field, D-168), tested in simulation only; recorded at integration 2026-12-14

Proof (this machine, 2026-12-14, on the integration branch): `tests/integration/phone_api/field.test.ts`,
`tests/integration/connections/final_check.test.ts`, `tests/unit/connections/vault_sweep.test.ts` on PGlite
(6 files with the role and retention tests, 77 tests passed), and the phone app's
`src/__tests__/field.test.tsx` against the mock computer with an in-memory store. No phone, simulator, real
network loss or real Keychain / Keystore was used. Commands and counts:
`docs/sessions/2026-12-14-round2-integration.md`. FL-240, FL-241 and FL-242 are closed by V-1 to V-3 here
(tests named above).

| Id | What is open or unproven | State |
|---|---|---|
| FL-290 | The sealed store (`mobile/src/offline/native.ts`: expo-file-system files, AES-256-GCM through expo-crypto, the key in secure storage "this device only") ran only as the in-memory store of the tests and the web preview. Not on an iPhone or an Android phone; a phone restore or a lost key means the cache is lost and reads wait for the computer | open, named 2026-12-14 |
| FL-291 | Only six actions can be queued (job note, job photo, task closed that is not urgent, stock taken in, a draft message, an alert acknowledged). Reply by text (D-165), estimate changes (D-166), review replies (D-167) and setup (D-164) need the computer at that moment | open (by design), named 2026-12-14 |
| FL-292 | A queued action whose claim never finished on the computer (it stopped mid-request) comes back `unsure`: the owner has to look and do it again by hand if it is missing; nothing decides for him | open (by design), named 2026-12-14 |
| FL-293 | The queue stops at the first refusal (for example `409 changed`) and sends nothing after it until the owner retries or removes it; a forgotten stopped queue holds every later queued action on that phone | open, named 2026-12-14 |
| FL-294 | Replay keys are kept seven days and deleted only as new ones are claimed; a phone silent for longer than seven days that then sends an old queued action has it judged afresh (done once more if it had been done) | open, named 2026-12-14 |
| FL-295 | Offline is detected from the app's own calls failing (no OS reachability API): the first screen opened after the network drops waits for its call to fail before the cached answer is shown | open, named 2026-12-14 |

## 2026-12-14: round 2 combined (integration, D-169), tested in simulation and on a throwaway PostgreSQL 16

Proof (this machine, 2026-12-14): the full gate on `claude/round2-integration` (lint, typecheck, boundaries, full
vitest, mobile tsc and jest, the Expo config check, `pnpm test:pg` on a throwaway PostgreSQL 16, gitleaks on the
branch's new commits). Commands, exit codes and counts: `docs/sessions/2026-12-14-round2-integration.md`.
FL-268 and FL-289 (journal order and snapshot chain on merge) are closed: `pnpm db:generate` prints
"No schema changes", the runtime role's no-access lists name all five lanes' tables, and `pnpm test:pg` passed.

| Id | What is open or unproven | State |
|---|---|---|
| FL-310 | Google reviews kept here (reviewer, review words, replies) are deleted when "Read reviews" is off, on disconnect, and when a full read no longer finds them, but are not purged by age and are not tied to a contact, so `pnpm contact:delete` does not erase a reviewer | open, named 2026-12-14 |
| FL-311 | Migrations 0026 to 0029 carry other journal times (`when`) than on their lane branches. A database that ran a lane branch's migrations must be made again from `main` plus this branch; none outside tests exists | open (note), named 2026-12-14 |
| FL-312 | The combined branch has had no independent review and no CI run; the round 2 lanes were checkpointed "unfinished; not reviewed" and this integration finished what it found missing (see the session log), not a review | open, named 2026-12-14 |
| FL-313 | Round 2's phone screens were checked with jest against the mock computer and typecheck only, on the lanes' own screens; the redesign running beside this branch (`claude/redesign`, D-170) changes the look and navigation of the same app and has not been combined with it | open, named 2026-12-14 |
## 2026-12-14: mobile redesign, Home conversation and side drawer (D-170), tested in simulation only

Proof (this machine, 2026-12-14): `npm run typecheck` and `npx jest` in `mobile/` (the redesign suite
`src/__tests__/redesign.test.tsx`, the extended accessibility walk and contrast check, and every earlier
suite unchanged in its assertions), and Playwright screenshots of the Expo web preview against the mock
computer (`/mnt/project-files/gandalf-mobile/after-redesign/`). Nothing ran on a phone or against a real
computer. Commands and counts: `docs/sessions/2026-12-14-redesign.md`.

| Id | What is open or unproven | State |
|---|---|---|
| FL-300 | Not seen on a real iPhone or Android phone: the drawer's slide and edge swipe (PanResponder, no gesture library), the stack's own back swipe beside the edge strip, haptics, keyboard avoidance of the composer pill, and Face ID asked from an approval in Home's stream are tested only in Jest and the web preview | open, 2026-12-14 |
| FL-301 | "Recent" chats in the drawer live in memory for the app session only: the computer has no route that lists past conversations and this lane adds no API. Closing the app forgets them; the computer still has each conversation | open (by design until a route exists), 2026-12-14 |
| FL-302 | Switching to New chat or a recent chat while Gandalf is still working stops watching that question on this screen; the computer finishes it, and its answer is not shown in the old chat (an approval it needs still appears in the stream and on Approvals) | open, 2026-12-14 |
| FL-303 | The voice level comes from the recorder's metering (`isMeteringEnabled`, read every 120 ms through `getStatus()`); whether expo-audio reports it on iOS with linear PCM at 16 kHz is not checked on a device. Without it the orb pulses slowly, which is the designed fallback. The full-screen voice state was not screenshotted: the web preview cannot record | open, 2026-12-14 |
| FL-304 | A tap that opens `/ask` (an alert's answer, Today's mic) shows the conversation as its own page on top of Home, a second chat beside Home's; it is listed in Recent but opening it from the drawer loads it into Home | open (accepted), 2026-12-14 |
| FL-305 | Home asks the computer for `/today`, `/approvals` and `/ask/questions` when it opens and on every new event, where Ask asked only for the questions: three reads instead of one on the first screen. Not measured on a slow link | open, 2026-12-14 |
| FL-306 | The suggestion chips send fixed English words (`CHIPS` in `HomeScreen.tsx`); what the assistant does with "Reply to new leads" or "Chase invoices" depends on the computer's tools, and any message it drafts still waits for the owner's OK. Not checked against a real assistant | open, 2026-12-14 |
| FL-307 | "Job note" puts "Add a note to the job for " in the box for the owner to finish and send to the assistant; there is no phone route that adds a note to a job directly, so the note is written only if the assistant's tools do it | open, 2026-12-14 |
| FL-308 | Dark first: with no light or dark setting reported (`useColorScheme()` null) the app is dark. Contrast is checked by numbers for the pairs listed in the accessibility test, not by eye on a device in sunlight | open, 2026-12-14 |
| FL-309 | A route file added by another branch without a `Stack.Screen` inside the pairing guard in `_layout.tsx` now fails `redesign.test.tsx` on purpose (before this lane `/routines`, `/connections` and `/style` were outside the guard; they are now inside it) | open (note for merging), 2026-12-14 |

## 2026-12-14: phone app rendering performance (lane perf, D-172), measured in simulation only

Proved by `npx jest src/__tests__/render_budget.test.tsx src/__tests__/perf.test.tsx` (render budgets and
the pieces behind them) and by `node scripts/scroll-perf.mjs` on the Expo web export (frame times with the
CPU slowed 4x). Numbers: `docs/mobile/performance.md`. Nothing ran on a phone. Commands and counts:
`docs/sessions/2026-12-14-perf.md`.

| Id | What is open or unproven | State |
|---|---|---|
| FL-325 | The frame times are from the Expo web export in headless desktop Chromium with Chrome's CPU throttling at 4x: a proxy for a phone, not a device measurement. React Native on iOS and Android renders through native views, Hermes and its own threads; no frame rate, dropped-frame count or blank-area measure has been taken on a real iPhone or Android phone | open, 2026-12-14 |
| FL-326 | "High fps": headless Chromium draws at 60 Hz, so the measurements cannot show 120 Hz (ProMotion) behaviour, where a frame has 8.3 ms. Whether scrolling holds 120 Hz on an iPhone Pro is not known | open, 2026-12-14 |
| FL-327 | FlashList was not added: after the changes the web proxy dropped no frames at 300 extra rows, so its gain could not be measured here. Lists of thousands of rows on a slow Android phone are untested | open, 2026-12-14 |
| FL-328 | A person's conversation (Thread), Money's unpaid invoices, Approve, Reviews, Routines and Home's chat still draw every item in a `ScrollView`. A poll that finds nothing new no longer renders them and typing no longer renders Thread's or Home's messages, but a very long conversation or list is drawn in full on opening and on a real change | open, 2026-12-14 |
| FL-329 | The render budgets count renders of the shared leaf components (`Txt`, `Row`, `Icon`, `Pill`) as each screen imports them; a component that renders text without them, or a list drawn by a library, would not be counted. In Jest a list draws only its first rows (no layout), so the counts are per screenful | open, 2026-12-14 |
| FL-320 | Palette and motion (D-171) not seen on a real iPhone or Android phone: the press springs, the drawer's spring, the message entrances, the thinking dots and their frame rate, the haptic on Approve, and Reduce Motion are tested only in Jest (`motion.test.tsx`) and the Expo web preview (which has no native driver and no haptics). The colours were seen only in Playwright screenshots, not on an OLED screen or in sunlight | open, 2026-12-14 |
| FL-321 | The app icon, Android adaptive icon background and splash (`scripts/icons.mjs`, `app.json`: pine green with an amber spark, splash `#F5F2EA`) still carry the old amber artwork; changing the app mark is a brand choice for Bobby, not a palette token | open, 2026-12-14 |
| FL-322 | The root `pnpm lint` (biome) does not check `mobile/` at all: `biome.json` includes only `src/**`, `tests/**`, `scripts/**` and root `*.ts`, and mobile code is written to a wider line width than biome's default. Mobile style is held by `tsc` and Jest only | open, 2026-12-14 |
| FL-323 | Until the phone answers whether Reduce Motion is on (asked once at app start), nothing animates; a press in the first moments after launch gets the colour change but no spring. If the platform never answers, the app stays still; the web preview answers `false` | open (by design: fail still), 2026-12-14 |
| FL-324 | Dark mode keeps two soft tints for meaning (`danger` rose, `good` sage) rather than pure greys, so that "urgent" and "done" read at a glance; everything else in dark, the accent included, is grey | open (choice, ask Bobby), 2026-12-14 |

## 2026-12-14 fast-track review of the app-today branch (deferred, not blockers)

Independent review: `stages/07_review/output/2026-12-14-app-today-review.md`. Bobby asked to fast-track and harden later; these are recorded, not fixed.

- **FL-330** A live call ending between the `isLive` check and `ownerTurn` gives the web visitor a 502 "down" message instead of "ended" (`src/http/brain/text_conversations.ts`, `live_calls.ts`).
- **FL-331** A web chat poll counts as activity, so an open chat tab keeps an idle live session alive (rate-limited per IP).
- **FL-332** Any 5xx drops the phone replay claim; a 500 after a partial write could let a queued retry act twice (`src/services/owner/phone_idempotency.ts`). The six replayable actions look transactional.
- **FL-333** A review reply that expires between list and decision is reported as "changed" rather than "expired" (wording only).
- **FL-334** If clearing the offline store throws during unpair, the phone's screen state is not reset (`mobile/src/session/SessionContext.tsx`).
- **FL-335** Unused `deps.calls()` result in `src/http/brain/text_routes.ts`.
- **FL-336** The erased estimate-answer address hash (64 zeros) is not documented as a reserved value.
- **FL-337** The mobile code is outside the root biome config, so `pnpm lint` does not format or lint `mobile/` (see FL-322).

### 2026-12-15 hardening pass (D-173): FL-330 to FL-336 closed in simulation

Each closed item has a test that fails on the old code and passes now (session log
`docs/sessions/2026-12-15-harden.md`).

- **FL-330** closed in simulation: a call ending between the check and the owner's turn answers the web
  visitor `ended: true`. Proof: `tests/integration/livecalls/chat_takeover.test.ts` "FL-330".
- **FL-331** closed in simulation: an owner-request poll that says nothing is not activity; a poll that
  carries the owner's words still is. Proof: the two "FL-331" tests in the same file.
- **FL-332** closed in simulation: an error answer frees the replay key only when nothing was written. A
  route says what it knows: the job photo's "no folder yet" 503 frees it (so Retry works once the folder is
  set up), and stock intake, which writes the proposed item before the photo, keeps it even on a 4xx (so a
  retry never proposes a second item). Otherwise a 4xx frees it and a 5xx keeps it (`in_progress`, then
  `unsure`). Proof: `tests/integration/phone_api/field.test.ts` "FL-332" and "finishKey". Contract updated.
- **FL-333** closed in simulation: expiry is judged before the hash, so an expired reply answers `expired`.
  Withdrawing posts nothing. Proof: `tests/integration/reviews/reviews.test.ts` "FL-333".
- **FL-334** closed in simulation: the sealed store forgets its key even when removing its files fails, so
  nothing left can be opened (it is dropped when read) and the next pairing never sees the old queue or
  reads. Proof: `mobile/src/__tests__/field.test.tsx` "FL-334" (fails on the old code). Unpair also resets
  the screen if the clear throws (`align.test.tsx` "FL-334"); if removing the stored pairing fails, nothing
  changes and the error reaches Settings.
- **FL-335** closed: the `deps.calls()` line is the 503 guard used by the message route too; it now says so.
- **FL-336** closed: the all-zeros hash is documented as the reserved erased value (`retention_office.ts`).
- Palette/perf review items: the drawer's interpolations are memoised; Approve gives a selection tick
  instead of an impact buzz before Face ID; `shareEqual` keys ids by field and type (proof:
  `mobile/src/__tests__/perf.test.tsx`).
- After the idle sweep or the office ends a web chat's call, the visitor's next poll answers `ended: true`
  once (review D2; proof in `chat_takeover.test.ts` "only polls").
- **FL-338** open: a chat the owner has taken over, where neither side writes for 15 minutes, is ended by the
  idle sweep (the lead is kept and the visitor is told). Counting a takeover as activity needs the hold
  state inside the brain's session list; not done yet.
- **FL-337 stays open**: adding `mobile/` to the root biome config reformats 88 files and raises about 20
  lint errors (non-null assertions, raw text, hook factories in tests). That is a separate clean-up PR.

## 2026-12-17: m-1 and REG-GREEN ported from lane/k1-int (branch fix/approvals-card-masking), tested in simulation only

Implemented and tested in simulation (PGlite) only; not run on PostgreSQL, not in staging. Proofs:
`tests/unit/delivery/card_address.test.ts`, `tests/integration/phone_api/approvals_cards.test.ts`,
`tests/integration/http/admin_approvals_cards.test.ts`, `tests/integration/delivery/cli_cards.test.ts`,
`tests/unit/automations/registry_status.test.ts` (each run alone with `npx vitest run <file>`; the full `pnpm check`
gate was not run on this branch). FL numbers below may collide with other open branches; renumber at merge.

- **FL-339** open: the delivery worker does not look for a card number once more before it sends (the lane's
  `card_check.ts`, ruling (e)). A message approved before this branch, or approved by code that does not go
  through `approveOutboundMessage`, `approveShownFollowUp` or the campaign run's yes, is not re-checked.
- **FL-340** open: a waiting message that may hold a card number offers no change-words box (the lane's
  `keptFromBox` was not ported); the owner can only decline it and have it drafted again.
- **FL-341** open: D-116's rule hides, and refuses a yes for, an ordinary international number of 13 to 15 digits
  whose digits happen to form a Luhn-valid card shape (for example some +49 numbers); fail closed by design.

## 2026-12-19: lane `chathold`, a held web chat survives silence and a brain restart (simulation only)

Implemented and tested in simulation (PGlite, scripted model, a second brain on the same database) only; not
run on PostgreSQL, not in staging, no real chat. Proof: `npx vitest run
tests/integration/livecalls/chat_takeover.test.ts` (14 passed; of the 8 "FL-338" and "FL-261" tests, 5 fail on the
old code and 3 guard what must not change). Decisions D-189, D-190.

- **FL-338** closed in simulation: a web chat the owner holds has its own idle limit, `HELD_CHAT_IDLE_MS`
  (4 hours, `src/domain/shared/chat_hold.ts`), in the brain's idle sweep and in the owner's live view alike.
  Fifteen silent minutes no longer end it: the visitor is not told it ended and the owner can still write.
  After 4 hours with nothing from either side it ends and the visitor is told once; once handed back the
  15-minute rule applies again. Proofs: the three "FL-338" tests.
- **FL-261** closed in simulation: who holds a web chat is read from the database (the last take-over or
  hand-back the brain carried out, outcome `said`) and rebuilt at start-up. A held chat is kept open at a
  shutdown and, after a shutdown or a crash, a new session takes up the same call row, held: the
  receptionist says nothing, the owner's lines reach the visitor, and a hand-back gives the chat back.
  A chat nobody holds, one handed back, or a hold silent past the hold limit is not rebuilt (its row is
  closed). Proofs: the five "FL-261" tests.
- **FL-342** open: after a restart the taken-up session has only what was stored: the model's history of
  the chat, the fact ledger and any open read-back are gone (the stored turns are kept). After a hand-back
  the receptionist answers without the earlier conversation in its context.
- **FL-343** open: a held chat is kept at a shutdown only with nothing owed to storage (no running turn,
  spool, transfer, unwritten capture or card withdrawal); otherwise it is ended as before. After a crash
  such a chat is taken up held, and whatever was owed is left to the start-up orphan pass.
- **FL-344** open: only a take-over the brain carried out counts. One the owner asked while the brain was
  down, or not yet carried out, is not a hold; that chat is answered by the receptionist after the restart.
- **FL-345** open: a take-over and a hand-back carried out in the same millisecond have no order of their
  own (random request ids); the brain and the owner's view each pick one. Not reachable by hand in practice.
- **FL-346** open: at most 50 held chats are read at start-up and at most half of the brain's call slots
  are taken up by them; any beyond that are closed, not rebuilt.
- **FL-347** open: the hold limit is a constant (4 hours), not business configuration; and a held chat is
  shown live in the owner's view past the 2-hour maximum age that applies to every other call.
## 2026-12-19: lane phoneroutes (D-177, D-178): Recent chats from the computer, job note from Home, tested in simulation only

Implemented and tested in simulation only: the routes were driven through Fastify's `inject` against the
test database, and the app through jest with the practice computer (`MockGandalf`). Nothing was run on a
phone, against a running `pnpm phone-api`, or with a live model. Proof commands (each run alone; the full
`pnpm check` gate was not run in this lane): `npx vitest run tests/integration/phone_api/conversations.test.ts`
(5 passed), `npx vitest run tests/integration/phone_api/` (19 files, 203 passed),
`cd mobile && npx jest --runInBand src/__tests__/phoneroutes.test.tsx` (11 passed).

- **FL-301** closed in simulation: `GET /ask/conversations` lists the phone's chats (paged, newest activity
  first, a one-line title, the last activity time) and the drawer reads it each time it opens; this
  session's chats stay as the fallback when the computer can't be reached or is older than the route.
  Proof: `tests/integration/phone_api/conversations.test.ts` the two "FL-301" tests (they fail without the
  route: 404), and `mobile/src/__tests__/phoneroutes.test.tsx` the four "FL-301" tests.
- **FL-302** closed in simulation: `GET /ask/conversations/:id` answers a chat's turns, and Home reads the
  chat again when it is opened, so an answer that came while another chat was open is there, and a
  question the computer is still on is watched again. Proof: `conversations.test.ts` "FL-302" and
  `phoneroutes.test.tsx` the two "FL-302" tests. The answer does not appear by itself while another chat
  is on screen: the owner opens the chat (or taps the "Your answer is ready" alert) to see it.
- **FL-307** closed in simulation: Home's "Job note" opens a composer with a job picker and saves the note
  on the job through the existing `POST /jobs/:id/notes` with a replay key (lane field's queued job
  note, FL-291); with no connection it waits on the phone. The assistant is not asked. Proof:
  `phoneroutes.test.tsx` the three "FL-307" tests, and `redesign.test.tsx` "+ offers a stock photo, a job
  photo and a job note" (changed: the box is no longer pre-filled). The limitation's words "there is no
  phone route that adds a note to a job directly" were out of date: the route existed since lane field
  (D-168); only Home did not use it.

New, open:

- **FL-350** open (by design): only chats in which the phone asked something are listed. A chat typed on
  the computer's Assistant page or in the terminal, a spoken one, and a routine's or standing task's run
  are not in Recent and cannot be opened from the phone.
- **FL-351** open: a chat read again from the computer shows each question and answer but not Gandalf's
  folded steps (the route carries none; only the turn being watched gets its steps from `GET /ask/:id`),
  and notes the phone itself wrote into the chat ("Can't reach your computer", what Stop everything did)
  are gone after the reload.
- **FL-352** open: nothing of a chat is kept on the phone, so with no connection after a restart Recent is
  empty and an old chat cannot be read (the offline cache of lane field keeps no chats).
- **FL-353** open: the list has no search, no rename and no delete; a chat's title is always its first
  question. Chats are kept on the computer as long as the tasks they are made of.
- **FL-354** open: the job note composer on Home is typed only (hold-to-talk for a note is on the job's
  own screen), and it lists every job `GET /jobs` answers without a search box.
- **FL-355** open: the list groups all tasks by conversation on each request with no index on
  `conversation_id` (no migration was made); fine for an owner's few thousand tasks, not measured beyond.
- **FL-356** open: the mobile proofs were run against the old code only in part. With the base branch's
  `HomeScreen.tsx` put back (the new `ChatContext.tsx` and `Drawer.tsx` kept, so that the test file loads),
  7 of 11 in `phoneroutes.test.tsx` failed: the three FL-307 tests, the two FL-302 tests and two of the four
  FL-301 tests. The other two FL-301 tests (the session's chats as the fallback, older pages) prove
  `ChatContext.tsx` and `Drawer.tsx`, whose old versions have no list from the computer at all; they were
  not run against them (the test file imports helpers that did not exist). The server proofs were run
  against the old route table and failed (3 of 5).
## 2026-12-19: outbound sending hardened (lane delsafety, D-179, D-180), tested in simulation only

Implemented and tested in simulation (PGlite) only; not run on PostgreSQL, not in staging, nothing sent.
Proofs, each run alone with `npx vitest run <file>` (the full `pnpm check` gate was not run on this branch):
`tests/integration/delivery/last_check.test.ts`, `tests/unit/delivery/draft_check.test.ts`,
`tests/integration/http/admin_approvals_mend.test.ts`, `tests/integration/phone_api/approvals_mend.test.ts`,
`tests/integration/delivery/stalled.test.ts`.

- **FL-339** closed in simulation: the delivery worker looks once more, by the one card rule
  (`card_address.ts`), at exactly what it would hand a provider for a customer (address, subject, words);
  a match is blocked with `may_hold_card`, the owner gets a task that quotes nothing, and a check that
  throws refuses. Proof: `last_check.test.ts` "FL-339: the last look for a card number".
- **FL-340** closed in simulation: a waiting message whose words alone may hold a card number has a
  "Write new words" box on the desk (empty; the old words are never put in it) and `can_change_words` on
  the phone; the new words are checked again (alone and beside the person's name) and then a yes is taken.
  An address or a name that may hold one still offers only Decline, and the service refuses new words for
  it. Proof: `admin_approvals_mend.test.ts` "FL-340 ...", `approvals_mend.test.ts` "FL-340 ...".
- **FL-360** open: the written-draft check (D-179) reads words with fixed patterns. It can miss a request
  phrased another way, and it flags ordinary words (for example "PayPal" named in passing, or a link to a
  supplier's site not in `messaging.allowed_link_domains`). It refuses nothing the owner was shown; it only
  makes him see why, and stops what goes without him.
- **FL-361** open: an automatic follow-up or a campaign that waits for the owner's yes is not shown the
  check's findings on the approvals card; a flagged one is stopped when it would be sent (the owner gets a
  task saying why), after his yes. Only one-by-one messages show them before the yes.
- **FL-362** open: `pnpm deliver --approve` cannot approve a flagged message (it has no way to say the
  reasons were seen); it prints them and says to approve on the desk or the phone.
- **FL-363** open: "Sending stalled" counts only one-by-one messages the owner approved
  (`outbound_messages` with `status = approved`); an approved follow-up or campaign message that does not
  go is not counted. It is in the briefing's words and the phone's `/today`; the computer's owner page
  shows it only through the spoken briefing (its page files belong to open PRs 10/11 and were not touched).
- **FL-364** open: the phone app does not yet read `can_change_words` or `checks` (the findings are in
  the payload it shows, and its Change box already calls the change route); `mobile/` was not touched.
- **FL-341** stays open (unchanged).
## 2026-12-19: lane payments (online invoice payment by link), tested in simulation only

Implemented and tested in simulation (PGlite, a fake payment provider, the Stripe-shaped adapter against
a fetch of the test's own) only. No real provider was called, no account or key exists, nothing ran on
PostgreSQL, in staging or in production. Migration 0031. Proofs (each run alone with
`npx vitest run <file>`; the full `pnpm check` gate was not run in this lane):
`tests/unit/payments/pay_link_amount.test.ts`, `tests/unit/payments/stripe_adapter.test.ts`,
`tests/unit/payments/payments_env.test.ts`, `tests/integration/payments/pay_links.test.ts`,
`tests/integration/payments/owner_tool.test.ts`, `tests/integration/http/carrier/payment_events.test.ts`,
`tests/integration/phone_api/pay_links.test.ts`, `tests/unit/db/runtime_role.test.ts`, and on the phone
`mobile/src/__tests__/pay_link.test.tsx`.

- **FL-370** closed in simulation (competitor gap "Take card payments", P1): the owner makes a pay link
  for an issued invoice from the phone ("Send pay link", Face ID) or through the assistant's
  `invoice_pay_link` (after his yes). The amount is the remaining balance from `src/domain/pricing/`
  (`payLinkAmount`, integer minor units with the currency); the message carrying it waits in Approve.
  Proof: `pay_links.test.ts` "createPayLink", `owner_tool.test.ts`, phone `pay_links.test.ts`.
- **FL-371** open: `src/adapters/payments/stripe_checkout.ts` and `stripe_webhook.ts` are written from the
  provider's public documentation and have never been run against it; the wire format is unconfirmed.
- **FL-372** closed in simulation: the provider's events are taken only with a valid signature over the
  body as received, within 5 minutes, and fail closed (403, no words); off without a signing secret
  (404). Proof: `stripe_adapter.test.ts` "readStripeEvent", `payment_events.test.ts`.
- **FL-373** closed in simulation: an event is kept once by (provider, event id) and applied once
  (`payment_event_outcomes`, invoice locked), exactly like a manual payment (`putPayment`, method
  `card_online`); another amount or currency, or an invoice paid or voided meanwhile, is kept
  `unapplied` and never touches the invoice. The owner is told (Today card, push "A payment came in
  online."). Proof: `pay_links.test.ts` "a provider's event", phone `pay_links.test.ts`.
- **FL-374** open: when the owner declines a pay link's message in Approve, the link shows `none` but the
  provider's page stays open until it lapses (at most 23 hours); nobody has its address, but it is not
  closed at the provider.
- **FL-375** open: `pnpm carrier` (where events arrive) still needs voice or texts on and its Twilio
  settings to start; a business that wants only online payment cannot run it alone.
- **FL-376** open: the computer's admin pages show a `card_online` payment but have no "Send pay link"
  and no link state; the phone and the assistant are the only ways in.
- **FL-377** open: refunds, disputes and chargebacks at the provider are not read (those events are
  ignored); a refunded online payment stays recorded until the owner takes it back by hand.
- **FL-378** open: provider events are applied when the owner's side reads (Today, the invoice, the push
  beat with a paired phone); with nothing open, a payment waits in `payment_provider_events` until then.
- **FL-379** open: the `pay-links` specialist is a desk of its own because `office-billing` already holds
  the most tools one may; the orchestrator must route a pay link request to it.
## 2026-12-19: lane settler (FL-272, FL-273, FL-310 closed; usage screen), tested in simulation only

Implemented and tested in simulation (PGlite, jest) only; not run on PostgreSQL, a real phone, or in
staging. Each file was run alone; the full `pnpm check` gate was not run on this branch. Decisions D-183,
D-184. Proofs:

- **FL-272** closed: answers settle on the owner server's day tick and the phone API's minute tick, once,
  and the push is raised once. `tests/integration/office/quote_settler.test.ts` ("FL-272: ..."),
  `tests/integration/phone_api/settler.test.ts` ("FL-272: settled within a minute, pushed once").
- **FL-273** closed: an accepted estimate whose lead is open offers "Mark lead won"; one tap wins it as
  the owner; nothing is automatic. `tests/integration/office/quote_settler.test.ts` ("FL-273: ..."),
  `tests/integration/phone_api/settler.test.ts` ("FL-273: ..."), `mobile/src/__tests__/settler.test.tsx`
  ("FL-273: Mark lead won on the phone's estimate").
- **FL-310** closed for age only: stored Google reviews are purged by `retention.review_days` in
  `pnpm retention:purge` and after each read. `tests/integration/reviews/retention.test.ts`. The other
  half of FL-310 (reviews are not tied to a contact, so `pnpm contact:delete` does not erase a reviewer)
  stays open as **FL-380**.
- Usage: `GET /usage`, More > Usage and the Today warning at 80% of a call cap.
  `tests/integration/owner/usage.test.ts`, `tests/integration/phone_api/settler.test.ts` ("GET /usage"),
  `mobile/src/__tests__/settler.test.tsx`.

New open limits:

- **FL-380** open: Google reviews kept here are not tied to a contact; `pnpm contact:delete` does not
  erase a reviewer's review (they go by age, on disconnect, or when Google no longer has them).
- **FL-381** open: there is no model spend in money anywhere. The receptionist's per-call tokens are not
  recorded, no model price is configured outside the evals, and the only caps are call counts. The Usage
  screen says "Not measured yet" for spend and receptionist tokens; the 80% warning covers the call caps
  only.
- **FL-382** open: the settler runs only while the owner server or the phone API runs; with both stopped,
  an answer waits (as before) until one starts or the owner reads estimates. "About a minute" holds for
  the phone API's tick; the owner server's tick is 15 seconds but skips while a previous tick is busy.
- **FL-383** open: `retention.review_days` is a placeholder (730) until Q-19 is answered; the purge
  compares Google's own update times, so a review Google re-dates is kept again on the next read.
## 2026-12-19: lane jobsched (job checklists and time tracking), tested in simulation only

Implemented and tested in simulation (PGlite, jest with the practice computer) only; never run on
PostgreSQL, a real phone, a browser walk or staging. Migration 0032. Proof commands (each run alone):
`npx vitest run tests/unit/domain/jobs tests/integration/phone_api/jobsched.test.ts tests/integration/http/admin_jobsched.test.ts`
and `cd mobile && npx jest src/__tests__/jobsched.test.tsx`. The full `pnpm check` gate was not run.

- **FL-390** closed: a job has a checklist of the owner's own lines (add, tick, untick, reorder, remove; at
  most 100 lines of 200 characters, no card number, erased with the job's contact), on the office job page
  and the phone's job screen. Proof: `jobsched.test.ts` "FL-390: ...", `admin_jobsched.test.ts` "FL-390: ...",
  `mobile/src/__tests__/jobsched.test.tsx` "the job screen's checklist".
- **FL-391** closed: the owner saves a job's lines for its job type (`service_id`) and adds them to another
  job of that type; nothing is offered for a type nobody saved (no made-up lists). Proof: "FL-391: ..." in
  both server files; jest "saves a job's lines for its type ...", "a job with no type offers no saved list".
- **FL-393** closed: clock in and out on a job (one clock at a time), a running timer on the phone, the
  job's total; UTC stored, the business's zone shown. Proof: "FL-393: ..."; jest "the job screen's clock".
- **FL-394** closed: the owner corrects or removes an entry (office page or phone, wall times in the
  business's zone); the audit trail keeps the times before and after. Proof: "FL-394: ...", jest "corrects".
- **FL-395** closed: a line added, a tick, clock in and clock out take a replay key and wait in the phone's
  field queue offline, with the time the owner did them; reorder, remove, templates and corrections are
  never queued. Proof: "FL-395: ..."; jest "the job screen offline", "the queue".
- **FL-392** open: there is no crew or staff record, so only the owner is clocked and no crew can be
  assigned to a job or clocked on it. `worker` is on each entry (only `owner` allowed) so that a crew
  member can be added later without rewriting what was recorded.
- **FL-396** open: no dispatch board or crew calendar; scheduling stays as it was (jobs' next dates,
  visits, the calendar domain).
- **FL-397** open: a correction may make two of the owner's entries overlap; the total then counts both.
  Nothing refuses or flags an overlap yet.
- **FL-398** open: the phone's running timer counts on the computer's clock as of the last answer; a clock
  in still waiting in the queue counts on the phone's own clock until it is sent.
- **FL-399** open: no export of time (CSV or payroll), no hours on invoices, and the job list does not show
  which job the clock runs on (only the job pages say it).
## 2026-12-19: lane leadintake (lead-notification emails, lead source, service area, spam screening)

Implemented and tested in simulation (PGlite, fake Gmail, scripted model) only; not run on PostgreSQL, not
in staging, no real email or call. Proofs, each run with `npx vitest run <files>`:
`tests/unit/lead_email/parse.test.ts`, `tests/unit/service_area/check.test.ts`, `tests/unit/spam/screen.test.ts`,
`tests/unit/receptionist/spam_screen.test.ts`, `tests/integration/leadintake/*.test.ts` (93 tests, all pass);
mobile `npx jest src/__tests__/call_spam.test.tsx`. The full `pnpm check` gate was not run on this branch.

- **FL-401** closed: lead-notification emails from HomeStars, Angi, Yelp, Thumbtack, Houzz, Google Local
  Services and a configured website-form sender become a lead for the customer named in the body (name,
  phone, email, address/postal code, job, description, source), parsed by code with no model; a field the
  mail does not label stays unknown; the sender is decided by the From domain or a configured address alone,
  and no reply is drafted to a marketplace (`lead_source.test.ts` "a HomeStars notification", "the same
  words from a sender that is not HomeStars", "the website form counts only from its configured sender").
- **FL-402** closed: a lead records where it came from (`leads.source`, migration 0034) and the source is shown
  in the CRM's leads and contact pages, the phone's leads list and the reports (`lead_source.test.ts`,
  `phone_spam.test.ts` "a lead on the phone says where it came from", `spam_lists.test.ts` "the report").
- **FL-403** closed: from a call's screen on the phone the owner blocks or unblocks the number, or says a
  screened call is not spam; nothing is deleted and an urgent call's number is never blocked from it
  (`phone_spam.test.ts`, mobile `call_spam.test.tsx`).
- **FL-404** closed: a call is screened as spam when it ends (blocked number, robocall/sales phrase in a short
  call that left nothing, or repeated empty calls); its lead and tasks leave the lists and reports, it is
  never texted back, and the emergency lexicon always wins (`spam_screen.test.ts`, `spam_lists.test.ts`).
- **FL-406** closed: the public receptionist's `check_service_area` says inside, outside or unknown from
  `service_area` in config alone; a trip fee is stated only through `src/domain/pricing` and only when
  configured (`service_area_tool.test.ts`, `check.test.ts`).
- **FL-400** open: the notification layouts are written from the general shape such mails take, with invented
  people; none was checked against a real HomeStars, Angi, Yelp, Thumbtack, Houzz or Google mail. A real one
  that labels differently gives unknown fields (never wrong ones). Google Local Services counts only from two
  built-in no-reply addresses, which are assumptions until a real mail is seen.
- **FL-405** open: the spam figures (`repeat_calls` 3 in 24 hours) and the built-in phrase list are
  placeholders; screening happens only after a call ends, so a spam call still uses the line and the model;
  nothing is hung up on. A screened call stays in the call list, marked.
- **FL-407** open: the service area is unknown until the owner configures it (client file untouched); there
  is no geocoding, a configured `radius` decides nothing, and a town is matched only by its name.
- **FL-408** open: an older lead with no stored source is shown as phone when it has a call, even a website
  chat's. The same customer from two marketplaces is one contact with two leads (matched by email or phone),
  and a notification's customer details are not verified.
- **FL-409** open: the computer's inspection UI shows a lead's source but has no block/unblock button and does
  not show a call's spam reason; that is on the phone only.

## 2026-12-19 review fixes (independent review of the combined lanes)

Implemented and tested in simulation (PGlite, fake payment provider, scripted model) only; not run on
PostgreSQL, not in staging, no real payment page, email or call. The full `pnpm check` gate was not run.
Proofs, each `npx vitest run <file>`: `tests/integration/payments/pay_links.test.ts`,
`tests/integration/payments/pay_link_draft_check.test.ts`, `tests/integration/phone_api/pay_links.test.ts`,
`tests/unit/delivery/draft_check.test.ts`, `tests/unit/payments/pay_link_amount.test.ts`,
`tests/unit/spam/screen.test.ts`, `tests/unit/receptionist/spam_screen.test.ts`,
`tests/integration/livecalls/chat_takeover.test.ts`.

- **FL-410** closed: the written-draft check (D-179) flagged every pay-link message (its checkout address as
  `other_link`, its words as `asks_payment`), so the owner could not approve one (`pay_links.test.ts` failed
  2 of 12). A message named by `invoice_pay_links.message_id` now carries its invoice, and its stored address
  is read past only where it stands whole in the words and is on its provider's checkout host
  (`PaymentPort.link_hosts`, `src/adapters/payments/port.ts`); any other link in the same message is
  still flagged, and a page the provider answers on another host is closed and not used
  (`pay_link_draft_check.test.ts`, `draft_check.test.ts` "trusted links").
- **FL-411** closed: a pay link cancelled by a payment recorded by hand, a void, a newer link or a payment
  online had its provider page left open until it lapsed. The cancelled row is the queue: whoever holds the
  provider port (the phone API's minute beat and its payment/void routes, and "Send pay link") closes every
  cancelled page that has not lapsed, once (`closeCancelledPages`; "closing cancelled pages", phone "a void
  closes the open link's page"). With online payment off nothing is called and the page lapses by itself
  (at most 23 hours); a payment made on it meanwhile is kept unapplied. A void or payment recorded on the
  computer waits for the phone API's next beat; with the phone API not running, the page lapses by itself.
- **FL-412** closed: one provider event that throws no longer stops the others; it is logged by its ids and
  error class only and tried again next round ("an event that throws is logged by id").
- **FL-413** closed: a call from a blocked number is spam only when it left nothing; a lead, task or request
  it left stays in the owner's lists. Emergencies stay exempt (`screen.test.ts`, `spam_screen.test.ts` "a
  call from it that left a callback request is not spam").
- **FL-414** closed: an earlier call counts toward `repeat_caller` only if it left no task and no product
  request either (as `left_nothing`), except the review tasks the receptionist makes after screening a call
  (`SCREENED_CALL_TASKS`) ("an earlier call that left a task / product_request does not count").
- **FL-415** closed: a dispute is checked under the invoice's lock when a pay link is made (a dispute set
  while the provider makes the page keeps nothing and closes the page), and a payment that comes in online
  for a disputed invoice is kept unapplied with reason `invoice_disputed` ("a disputed invoice").
- **FL-416** closed: a held web chat closed at a restart because its hold lapsed or the restore cap was
  reached ends as `limit_reached`, not `provider_failure` (chat_takeover "a hold older than the hold limit").
  A reason of its own would need a migration (the end reason is a Postgres enum); not done.
- **FL-417** open: after a restart a restored held chat's repeat-message guard starts empty: the transport's
  `message_id` is not stored with the call's turns, so a message sent again across the restart is kept as a
  second caller turn (no model answers it; the owner holds the chat).
- **FL-418** open: marking an invoice disputed does not cancel its open pay link; the page stays payable
  until it lapses or is replaced, and a payment on it is kept unapplied (FL-415) for the owner.
- **FL-419** open: a marketplace lead-notification email is trusted by its From address alone
  (`src/services/connections/sync.ts`, `parseLeadEmail`): no SPF, DKIM or DMARC alignment is checked, so a
  forged From of HomeStars or a configured sender makes a lead. It never sends anything or replies.

## 2026-12-19: FL-337 / FL-322 closed, the root biome config covers `mobile/`

`biome.json` now includes `mobile/**` (not `node_modules`, `assets`, native folders) with a 160-column
line width for mobile code. `biome check --write` reformatted the app; the few hand fixes are a comma
expression in `JobWork.tsx` and two `biome-ignore` lines with reasons in `mobile/src/api/mock.ts`.
Proof: `npx biome check .` exits 0 (9 warnings); `cd mobile && npx tsc --noEmit` clean; `npx jest`
31 suites, 485 tests passed.

- **FL-337** and **FL-322** closed.
- **FL-420** open (choice): for mobile code `noNonNullAssertion` and `noReactNativeRawText` are off
  (the app draws text through its own `Txt`, which the rule does not know; the 77 `!` are held by
  `tsc --strict`), and `noArrayIndexKey` is a warning (9 static lists). Tests under
  `mobile/src/__tests__/` also allow hook factories, exports and unsafe optional chaining.

- **FL-421** open (choice, 2026-12-19): numbers the owner blocked (`blocked_numbers.phone_e164`) are personal data but are never purged by age and are not erased by `pnpm contact:delete`; expiring a block would let the same caller through again. Bobby to decide a retention period, if any.
