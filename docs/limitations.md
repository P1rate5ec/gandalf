# Status and limitations

Dated 2026-11-12, end of the first build session; the section "Wave 1 of the K1 kernel
(2026-11-13)", the section "2026-11-13, wave 2 (the confirmation protocol)" and the amended
open-findings table were added on 2026-11-13 and describe branch `k1/kernel`. `main` was
fast-forwarded to the wave 2 code (`df69d1f` is an ancestor of `main`) and both branches were
pushed to a private GitHub remote on Bobby's instruction (session log); nothing is deployed. Nothing is listed as working without
the command that proves it. Layers: **implemented**, **tested in simulation**, **working
in staging** (a real call on a test number), **verified in production**. Nothing has
reached the last two layers.

## Verdict at `e125ddd` (2026-11-12, end of the first build session)

Phase 1a (the provider-independent core) is **not accepted yet**. The independent
verifier's round-2 verdict at `e125ddd` is **FAIL on Medium findings** (19 of 22
requirements pass; no Critical or High from the verifier). The security re-review at the
same head reports **0 Critical, 1 High, 4 Medium**. The open findings are listed below
and their failing tests are on branch `wip/round2-remediation`. Phase 1 as a whole also
needs Phase 1b (a real staging call), which is blocked on accounts.

Reports: `stages/06_verify/output/2026-11-12-phase1a-verdict-round2.md`,
`stages/07_review/output/2026-11-12-phase1a-security-review-round2.md`.

## Wave 1 of the K1 kernel (2026-11-13): implemented, not yet independently verified

Branch `k1/kernel`, local only: nothing is pushed, merged to `main`, deployed or run against
a real model, a real call or a real PostgreSQL server. Every test named below runs on PGlite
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
| 3, 3b (O-6) | Calls over 20 from one stored number, or over 500 in total, in the rolling 24 hours before a call get code-spoken lines and no model; a cap check that fails for any reason except a database outage is treated as a capped call | `src/services/spend_caps.ts`, `src/receptionist/call_session.ts`, `src/receptionist/fallback_flow.ts` | `tests/unit/receptionist/w1_spend_caps.test.ts`, `tests/unit/receptionist/w1_spend_caps_entry.test.ts`, `tests/unit/config/w1_spend_cap_config.test.ts` |
| 3c | A database error that is not an outage, during the greeting, ends in the disclosure, an apology and capture to the spool file (reason `greeting_failed`) instead of a dropped call | `src/receptionist/call_session.ts` (`runTurn`, `recover`), `src/receptionist/fallback_flow.ts` | `tests/unit/receptionist/w1_greeting_failure.test.ts`, `tests/integration/http/w1_greeting_failure_http.test.ts` |
| 4 (O-8) | Two surviving-mutant gaps closed by tests only; no code changed | n/a | `tests/unit/receptionist/w1_caller_id_spool.test.ts` (N06), `tests/regression/w1_attribution_window.test.ts` (N11); mutant runs by the reviewer are in the session log |
| 5, 6 | `pnpm test:pg` (real-PostgreSQL runner), `pnpm db:grant-runtime` (grants and privilege checker for a non-owner runtime role), `DATABASE_MIGRATE` | `src/cli/run_pg_tests.ts`, `src/cli/db_grant_runtime.ts`, `src/db/runtime_role.ts`, `src/cli/open_database.ts` | PGlite tests `tests/integration/db/runtime_role_check.test.ts`, `runtime_role_bypass.test.ts`, `runtime_role_predefined_owner.test.ts`, `tests/integration/cli/db_grant_runtime.test.ts` (and `tests/unit/db/runtime_role.test.ts`, `tests/integration/cli/open_database_migrate.test.ts`) test the checker's and the command's logic against PGlite's catalog only; PGlite runs as a superuser that owns everything. Enforcement by PostgreSQL is **not proven**: `pnpm test:pg` BLOCKED, exit 3, 2026-11-13. Decisions D-018 (code beyond "documented"), D-020 (PGlite tests beside the BLOCKED proofs) in `knowledge/decisions.md` |
| 8 (wave close, D-021) | `--confirm` refuses while spool records are not imported; the purge erase re-checks activity inside its transaction and never changes a row newer than the cutoff; `call_data_expired` audit row for the call-data step; with `DATABASE_MIGRATE=off` a database whose tables or columns are behind the code is refused with one line (`pnpm db:migrate` as the owner); the end of a call spools on any error; the policy-activation service is importable only from the owner side and commands. Schema check limits (as written at wave 1; since wave 2 task 3b it also compares enum labels, `src/db/schema_check.ts`): tables and columns only (not enum values, constraints, indexes or triggers); a runtime role that lacks privileges on a table sees it as missing and gets the same message although the cure is re-running `pnpm db:grant-runtime`; with the database down at start the command does not start (as with migration on) and the printed error is the driver's, which names host and port | `src/cli/retention_purge.ts`, `src/services/retention.ts` (`eraseInactiveContact`), `src/services/retention_erase.ts`, `src/services/retention_age.ts`, `src/cli/open_database.ts`, `src/db/schema_check.ts`, `src/receptionist/call_session.ts` (`finish`), `src/services/owner/negotiation_policy.ts`, `scripts/check_import_boundaries.ts` (rule `owner-services-only`) | `tests/integration/cli/w1_purge_spool_gate.test.ts`, `tests/integration/services/w1_purge_activity_race.test.ts`, `tests/integration/cli/w1_schema_gate.test.ts`, `tests/unit/receptionist/w1_finalize_failure.test.ts`, `tests/security/w1_owner_policy_boundary.test.ts`; reviewed by the whole-wave reviewer and approved on scoped re-review; PGlite only, the real-PostgreSQL case is BLOCKED |

### Real-PostgreSQL proofs (tasks 5 and 6): BLOCKED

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
  (`tests/postgres/runtime_role_trigger_shape.pgtest.ts`) has never run.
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
   - The caps are soft under concurrency: calls that start at the same moment can each pass the
     check (`src/services/spend_caps.ts`, `checkSpendCaps`).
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
   - A withheld caller ID is never counted toward the per-number cap; such calls count only
     toward the daily total.
   - *Superseded 2026-11-13, wave 2 task 13b (kept as written):* the owner-facing summary labelled
     a capped call "model failure: spend_cap". *Current:* the label is "call limit reached" or
     "call limit could not be checked" (`src/receptionist/finalize.ts`, `CAP_LABELS` and
     `capLabel`).
   - A caller ID that is not strict E.164 is stored as null (`src/services/caller_id.ts`), so
     that call counts only toward the daily total (`src/services/spend_caps.ts`).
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
     call and can leave one extra callback task (Task 8 review).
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

Branch `k1/kernel`, code last changed at `df69d1f`. Everything here is at most **tested in
simulation**: an in-process database (PGlite) and a scripted model. Source: the build ledger
`.superpowers/sdd/2026-11-13-k1-w2-protocol/progress.md` and the session log; each entry below was
re-read against the code named in it. Wave 2 replaced the model's "confirm" tool with code: the
server speaks the read-back, a reply check or the keypad decides, and one action is pending at a
time. All of wave 2's tasks are complete and task 13b's last fix round was re-reviewed and approved
(session log, "Task 13b complete"). The whole-wave triage review and the wave verdict were still
running or unrecorded when this section was written, so wave 2 is not recorded as closed.

**What was and was not run.**
- The coordinator ran the gate at `df69d1f` (session log, "Task 13b fix round 2"): `pnpm check`
  exit 0, 3,490 tests in 226 files; `pnpm sim:all` exit 0, 65 passed (65 files under
  `tests/e2e/fixtures/*.yaml`). An independent runner on a fresh clone at `df69d1f` reported the same
  two results and `pnpm test:pg` exit 3 (session log, "Fresh-clone gate"). Simulation only: no real
  language model, no real call, no real PostgreSQL server, no deployment.
- The real-PostgreSQL proofs are BLOCKED and have never been executed. `pnpm test:pg` was run again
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
(line 145; the installed SDK's types do not list it). It has never been sent to the real model; if the
model rejects it, every judgement fails and every non-plain reply goes to the keypad, and the
`reply_checked` audit's `failure_kind` (`timeout`, `aborted`, `provider_error`, `bad_answer`) would be
the signal. A judge request counts toward `limits.max_model_calls_per_call`. At that cap a plain
"yes" or "no" to a prompt that was reported heard is still honoured (the plain lists need no model
call); a non-plain reply at the cap fails closed to the keypad (`via: cap_reached`,
`src/receptionist/reply_check.ts` line 112).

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
- An unverified phone value is never written over a contact that already has a verified number or any
  raw number, nor when it would take a number away from another contact; the value stays in the call
  record and the review task says some details were not stored, and the phone duplicate hint is not
  raised in that case (`settle_details.ts`, `keepsPhone` and the `planPhone` check).
- An unverified stated number can still be replaced by a newer unverified one (ruling V).

**Task 13b (carried in from wave 1; `src/receptionist/caller_input.ts`, `src/receptionist/finalize.ts`,
`src/services/spool_replay.ts`, `src/adapters/spool/file_spool.ts`).** Closed, each with a test in
simulation: the capped-call label; "outage" wording; the first input kept and screened after a failed
greeting; simulated rows out of the caps; error class names in logs. New behaviour: every spool
attempt for a call carries one `spool_id` and the last valid record per id wins; a record may carry
`urgent` and `simulated` flags; replay raises the urgent task, dates a call at its record, closes
unfinished actions and refuses a real record that meets a simulated row; the emergency check runs
before any database access in a turn; a keyed all-digit emergency number of three or more digits
(for example 911, with or without "#") triggers the emergency path. Gaps still open:
- Replay appends spooled turns only when the call has none stored; words kept during an outage are
  not merged into a call that already has stored turns, so an emergency turn captured after the
  greeting can be in the spool file and not in the stored transcript (`importRecord`; K2).
- `src/services/calls.ts` and `src/db/schema.ts` are 422 lines each, over the review threshold.
- The whole-wave review's deferred list (lexicon loader and one- or two-digit entries, concurrent
  replays, a stalled database delaying the script, the fallback capture taking a redaction marker as
  a name, a limit reached with the database down) is not re-verified here; it is in the ledger.

**Carried, still open.** Wave 3 (contact identity): `writeCallerDetails` updates a contact with no
`deleted_at IS NULL` condition, and `phoneRaw` has no verified marker. Wave 4: the digit-run rule (card
numbers across keypad entries, and a card typed straight after "911"), the reply check must see the
caller's words before masking (for example "Yes, 4521" masked to symbols reads as a plain "yes"),
bracket look-alikes in the judge's input beyond the six listed. Wave 5 (the truth pass): measure the
agreement rule's re-asks, "mm-hmm", the judge's `temperature` setting, the fragment residue and
`reply_judge_calls`. K2: the spool rewrite race across processes, more than one brain process, the
orphan pass ending abandoned calls, activation hardening and the policy drift task before negotiation
goes live (D-017). Negotiation is not live. Plan T-10 (wave 1) counts reply-check requests toward
`max_model_calls_per_call`; wave 6 restates it to name both request kinds.

## Working (tested in simulation on this machine, at `e125ddd`)

| Capability | Proof | Note |
|---|---|---|
| Whole gate: format, lint, types, import boundaries, all tests | `pnpm check` (exit 0, 90 files, 1573 tests, in a fresh clone by the verifier) | About 90 s here under load |
| Simulated calls covering the spec's scenarios | `pnpm sim:all` (49 passed at `e125ddd`; 65 passed at `df69d1f`, wave 2) | The model is **scripted**: this proves the server around the model, not a model |
| No double booking, append-only audit, idempotency | `pnpm exec vitest run tests/integration/db` | PGlite only |
| A caller cannot reach owner tools, or another customer's records by stating their phone or email | `tests/security`, `tests/regression/b_contact_takeover.test.ts` | Holds for callers who do not spoof caller ID; see O-2 |
| Negotiation: floor not recoverable by the round-1 probing attack; accept only at or above target; always a proposed agreement for the owner | `tests/regression/negotiation_floor_probe.test.ts`, `tests/security/public_scope.test.ts` | See O-3 for a remaining signal. Negotiation is disabled until an owner-approved policy exists |
| Confirm before commit, only after the read-back was reported spoken | `tests/unit/confirmation`, fixtures `confirm_before_read_back_heard`, `heard_read_back_keypad` (wave 2: code speaks the read-back; the reply check or the keypad commits) | A transport must report `/spoken`; a dishonest transport defeats it |
| Brain HTTP API: token auth, exact route list, streaming | `pnpm exec vitest run tests/integration/http` | In-process, plus one localhost socket test |
| Inspection UI: auth on every route, read-only, escaped output | same command | In-process only. See "Inspection login" |
| Model failure → fallback → callback task; database down → spool → replay once | fixtures `llm_outage`, `db_outage`; `tests/integration/cli` | — |
| Secret scan over history, dependency audit | `pnpm secrets` (exit 0), `pnpm audit --prod` (no known vulnerabilities) | Secret scan is not part of `pnpm check` |

## Open findings (not fixed on `main`)

Rows O-3, O-6, O-7 and O-8 were amended on 2026-11-13 to say what wave 1 implemented on
`k1/kernel`. "Not yet independently verified" means exactly that: see the wave 1 section for what
was reviewed. O-1, O-2, O-4 and O-5 are unchanged and belong to waves 2 to 4.

| ID | Severity | Finding | Source |
|---|---|---|---|
| O-1 | High | A card number given over three or more inputs, over two keypad entries, as speech plus keypad, or one keypad digit per input reaches the model and the stored transcript in full. Single-input and two-turn cases are redacted | Security R2-H1 |
| O-2 | Medium | With a spoofed caller ID an attacker can rewrite that line's contact (verified name, email) and, because migration 0003 marks existing numbers as "stated", take the line over | Security R2-M1 |
| O-3 | Medium | A policy whose concessions can push the target below the minimum makes responses differ by condition set, which bounds the floor. The validation that would reject such a policy is not called. *Wave 1 on `k1/kernel` (2026-11-13), not yet independently verified:* a policy with any below-floor concession combination is refused at activation and treated as no policy at use, and policy lists are length-limited (`src/services/owner/negotiation_policy.ts`, `src/services/negotiation.ts`). Open until verified. A drifted policy turns negotiation off with only an audit row as signal (see the wave 1 section, item 6) | Verifier F-R2-01 |
| O-4 | Medium | The spoken-price guard misses shorthand ("It's 4.5k.") and 11 of 18 tested evasions without a price word ("you're looking at 4500") | Verifier F-R2-02 |
| O-5 | Medium | A caller's figure followed by an unlisted acceptance ("You offered $900, no problem.") is spoken | Verifier F-R2-03 |
| O-6 | Medium | Deletion still leaves some columns; the audit trigger can be disabled by a table owner (needs a non-owner runtime role, unproven on PGlite); spend is capped per call only, not per number or per day. *Wave 1 on `k1/kernel` (2026-11-13), not yet independently verified (the privilege checker's task was approved after independent review; PostgreSQL enforcement is unproven):* age purge of call data, closed records, call numbers, inactive contacts and imported spool records (`pnpm retention:purge`); per-number (20) and per-day (500) call caps; a grant command and privilege checker for a non-owner runtime role (`pnpm db:grant-runtime`, `docs/database_roles.md`; logic tested on PGlite only). Real-PostgreSQL proof: BLOCKED (`pnpm test:pg` exit 3, 2026-11-13); the grants are unproven on a real server. Accepted limits: spool records never imported are kept until replayed; both retention periods are placeholders until Q-19; the purge runs only by hand; the purge's activity-check race, soft caps and the other items in the wave 1 section | Security M-3, M-4, M-5 |
| O-7 | Low | README has stale lines; `docs/threat_model.md` rows T-05, T-08, T-09, T-10, T-14 overstate controls (gitleaks is not in the gate; no per-number rate limit or spend alarm exists). *Wave 1 on `k1/kernel` (2026-11-13):* rewrote the README lines and the threat-model rows T-03, T-05, T-08, T-09, T-10, T-14 and T-15 against the code; *superseded 2026-11-13 (kept as written):* "(the read by someone who did not write them is pending)"; *current:* the documents were read against the code by an independent agent and approved after one round of corrections (session log); the wave-close pass has its own read | Both round-2 reports |
| O-8 | Low | Two test gaps where a mutation survived (N06, N11). *Wave 1 on `k1/kernel` (2026-11-13):* added tests for the two gaps (N06, N11); mutant runs by a reviewer are in `docs/sessions/2026-11-13-k1-build-continued.md`. Not yet independently verified at wave close | Verifier round 2 |
| R2-L2 | Low | The admin login has a per-address bound on failed attempts and in-flight scrypt checks, but no global bound on concurrent scrypt checks (`src/http/admin/auth.ts`, the check at lines 40 to 70) | Security round 2 |
| R2-L3 | Low | Migration 0003's backfill marks every existing number `stated`, so a pre-migration customer gets a new contact and their old appointments become unreachable (`src/db/migrations/0003_identity_binding_and_read_back_spoken.sql`, the `UPDATE "contacts"` statement). It matters for any import | Security round 2 |
| R2-L6 | Low | The login-file trust check is mode-only: no uid, parent-directory or no-follow check (`src/http/admin/login_store.ts`, `readLoginFile`, the `0o077` mode test at line 198) | Security round 2 |

The agreed fixes are written as spec supersessions (last block of the spec) and were
about to start when the session ended (2026-11-12). Update 2026-11-13: wave 1 of them is
implemented on `k1/kernel` as described above.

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
| Anthropic model client and reply judge (`src/adapters/reply_judge/anthropic.ts`) | Contract-tested against a local fake server only; the judge's `temperature` setting has never been sent to a real model | A model key (approval: cost) |
| `pnpm chat`, `pnpm eval:live`, `pnpm brain` | Wiring tested with a scripted model; refuse to start without a provider | A model key |
| Real PostgreSQL | Code path exists; **no test has run on it**; concurrency proven only on single-connection PGlite. Superseded 2026-11-13 by the following: `pnpm test:pg` (2026-11-13): `test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.`, exit 3 | A PostgreSQL 15+ instance (a superuser login in `PG_TEST_ADMIN_URL`) and a test run |
| Messaging (SMS, email, payment links) | Outbox only; nothing can be sent | Provider, consent wording (Q-21), approval |

## Not built

| Item | Phase |
|---|---|
| Telephony, speech recognition, speech synthesis, any voice transport adapter. The seam is the brain HTTP API; no adapter code exists | 1b |
| Measured voice latency, interruption quality, recognition accuracy. The only timings are brain-only with a scripted model | 1b |
| Call transfer and voicemail on a real carrier (the session only emits the actions) | 1b |
| Live evaluation of a real model on the fixtures | 1b |
| Owner-only voice endpoint | 2 |
| Full CRM, import/export, roles; website | 3, 4 |
| Deployment, environments, backups, monitoring, alerting, scheduled retention purge | 1b onward |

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
| L-09 | Several files exceed the 300 to 400 line review threshold (`inspection.ts`, `calls.ts`, `intake.ts`, `contacts.ts`, `registry.ts`, `spoken_claims_guard.ts`) | Decompose |
| L-10 | Test-first was not always observed (errata E-05) | Revert-and-fail checks per area; verifier mutations: 32 of 32 caught in round 1, 23 of 27 in round 2 |
| L-11 | This session cannot read or write `.env*` files | `src/config/env.ts` is authoritative; `.env.example` likely lags (no `BRAIN_HOST`, `BRAIN_PORT`, `ADMIN_LOGIN_FILE`; may still list `ADMIN_PASSWORD`). Open item for Bobby: `.env.example` needs the two names `REPLY_JUDGE_MODEL` and `REPLY_JUDGE_TIMEOUT_MS` added (they are documented in the README) |
| L-12 | Legal questions Q-18 to Q-23 are open | Conservative defaults; not legal advice |

## Gates that need Bobby

`[gate]` any vendor account or paid plan; `[gate]` a test phone number; `[gate]` any
change to the client's real number; `[gate]` any deploy; `[gate]` enabling messaging or
negotiation; `[gate]` the first real call; `[gate]` merging `wip/round2-remediation`.
