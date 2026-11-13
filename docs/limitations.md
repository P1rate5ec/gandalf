# Status and limitations

Dated 2026-11-12, end of the first build session; the section "Wave 1 of the K1 kernel
(2026-11-13)" and the amended open-findings table were added on 2026-11-13 and describe
branch `k1/kernel`, which has not been merged to `main`. Nothing is listed as working without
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
| 8 (wave close, D-021) | `--confirm` refuses while spool records are not imported; the purge erase re-checks activity inside its transaction and never changes a row newer than the cutoff; `call_data_expired` audit row for the call-data step; with `DATABASE_MIGRATE=off` a database whose tables or columns are behind the code is refused with one line (`pnpm db:migrate` as the owner); the end of a call spools on any error; the policy-activation service is importable only from the owner side and commands. Schema check limits: tables and columns only (not enum values, constraints, indexes or triggers); a runtime role that lacks privileges on a table sees it as missing and gets the same message although the cure is re-running `pnpm db:grant-runtime`; with the database down at start the command does not start (as with migration on) and the printed error is the driver's, which names host and port | `src/cli/retention_purge.ts`, `src/services/retention.ts` (`eraseInactiveContact`), `src/services/retention_erase.ts`, `src/services/retention_age.ts`, `src/cli/open_database.ts`, `src/db/schema_check.ts`, `src/receptionist/call_session.ts` (`finish`), `src/services/owner/negotiation_policy.ts`, `scripts/check_import_boundaries.ts` (rule `owner-services-only`) | `tests/integration/cli/w1_purge_spool_gate.test.ts`, `tests/integration/services/w1_purge_activity_race.test.ts`, `tests/integration/cli/w1_schema_gate.test.ts`, `tests/unit/receptionist/w1_finalize_failure.test.ts`, `tests/security/w1_owner_policy_boundary.test.ts`; reviewed by the whole-wave reviewer and approved on scoped re-review; PGlite only, the real-PostgreSQL case is BLOCKED |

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

- The append-only triggers are not `ENABLE ALWAYS` yet; that is planned for the next migration
  (wave 2, 0004). Until then a session in `session_replication_role = replica` skips them, and
  the checker's refusal of a role that can set that parameter stands in for it.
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
   - Simulated and seeded call rows count toward the caps: the query does not filter on
     `is_simulated` or `is_seeded`.
   - The cap query has no supporting index on `calls(started_at)` or `calls(from_e164, started_at)`
     (`src/db/schema.ts`: only the provider and provider call id unique key).
   - A withheld caller ID is never counted toward the per-number cap; such calls count only
     toward the daily total.
   - The owner-facing call summary labels a capped call "model failure: spend_cap" (and
     "model failure: spend_cap_check_failed"). The wording in `src/receptionist/finalize.ts`
     (`summaryText`) predates the caps. It is a label, not a model failure.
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
   - The replay's task text says "Captured during an outage (greeting_failed)"; "outage" is wrong
     for that reason. Wording only.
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
   - When a driver sends caller input before the greeting and the greeting fails (or the database
     is down), that first input is not kept and is not screened for an emergency
     (`src/receptionist/call_session.ts`, `input`). The HTTP brain always greets first.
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

- Replayed calls that were never stored before the failure are dated at replay time, so a
  replayed backlog counts toward the day's caps and restarts the retention clock
  (`src/services/spool_replay.ts`; `startCall` in `src/services/calls.ts` sets the start to now
  on insert). A call whose row already exists keeps its start (`startCall` resumes it on conflict).
  Owner: wave 2.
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

## Working (tested in simulation on this machine, at `e125ddd`)

| Capability | Proof | Note |
|---|---|---|
| Whole gate: format, lint, types, import boundaries, all tests | `pnpm check` (exit 0, 90 files, 1573 tests, in a fresh clone by the verifier) | About 90 s here under load |
| 49 simulated calls covering the spec's scenarios | `pnpm sim:all` (49 passed) | The model is **scripted**: this proves the server around the model, not a model |
| No double booking, append-only audit, idempotency | `pnpm exec vitest run tests/integration/db` | PGlite only |
| A caller cannot reach owner tools, or another customer's records by stating their phone or email | `tests/security`, `tests/regression/b_contact_takeover.test.ts` | Holds for callers who do not spoof caller ID; see O-2 |
| Negotiation: floor not recoverable by the round-1 probing attack; accept only at or above target; always a proposed agreement for the owner | `tests/regression/negotiation_floor_probe.test.ts`, `tests/security/public_scope.test.ts` | See O-3 for a remaining signal. Negotiation is disabled until an owner-approved policy exists |
| Confirm before commit, only after the read-back was reported spoken | `tests/unit/confirmation`, fixture `confirm_before_read_back_heard` | A transport must call `/spoken`; a dishonest transport defeats it |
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
| Anthropic model client | Contract-tested against a local fake server only | A model key (approval: cost) |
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
| L-01 | Confirm and commit are two transactions | A failed commit spends the confirmation; nothing is half-written |
| L-02 | Live sessions are held in memory in one process | `/end` still closes the call record after a restart |
| L-03 | Whether the caller said "yes" by voice is the model's judgment | Ordering, expiry, single use, read-back-spoken and the keypad path are server-enforced |
| L-04 | The spoken-price guard filters wording; it does not understand meaning | No sale can be concluded by speech: agreements are proposals for the owner |
| L-05 | The emergency screen is a phrase list | Biased to match; the model is also told to raise urgent situations |
| L-06 | Caller ID is the only identity and can be spoofed | Self-service needs a number confirmed from that line; O-2 remains |
| L-07 | Claimed negotiation conditions are trusted | They are written into the proposal the owner approves |
| L-08 | Numbers without a country cannot be normalized until Q-18 is answered | Stored raw, unverified |
| L-09 | Several files exceed the 300 to 400 line review threshold (`inspection.ts`, `calls.ts`, `intake.ts`, `contacts.ts`, `registry.ts`, `spoken_claims_guard.ts`) | Decompose |
| L-10 | Test-first was not always observed (errata E-05) | Revert-and-fail checks per area; verifier mutations: 32 of 32 caught in round 1, 23 of 27 in round 2 |
| L-11 | This session cannot read or write `.env*` files | `src/config/env.ts` is authoritative; `.env.example` likely lags (no `BRAIN_HOST`, `BRAIN_PORT`, `ADMIN_LOGIN_FILE`; may still list `ADMIN_PASSWORD`) |
| L-12 | Legal questions Q-18 to Q-23 are open | Conservative defaults; not legal advice |

## Gates that need Bobby

`[gate]` any vendor account or paid plan; `[gate]` a test phone number; `[gate]` any
change to the client's real number; `[gate]` any deploy; `[gate]` enabling messaging or
negotiation; `[gate]` the first real call; `[gate]` merging `wip/round2-remediation`.
