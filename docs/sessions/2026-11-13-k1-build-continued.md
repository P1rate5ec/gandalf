# Session: K1 kernel build, continued (wave 1 from Task 3b, then wave 2)

Date: 2026-11-13. Coordinator session (plans, dispatches, rules, commits; writes no code).
Continues `docs/sessions/2026-11-13-replan-research.md` from its "## Handoff" section.

## Objective

Finish wave 1 of the K1 kernel (Task 3b, Tasks 4 to 7, wave close), then execute wave 2
(`docs/superpowers/plans/2026-11-13-k1-w2-protocol.md`) with its own ledger. Local commits on
`k1/kernel` only. No push, deploy, account, key, real call or login.

## Standing instructions this session (Bobby, in the opening message)

- Three separate opus agents per task (test author, implementer, reviewer); sonnet only for work
  that writes no code; every Agent call names its model.
- The coordinator commits (RED commit freezes the tests, then the implementation), explicit paths.
- Before freezing tests: read the test author's concerns; strengthen any proof that would pass
  without the behaviour it names.
- Reviewers' "minor" findings are read against CLAUDE.md's invariants; anything that could lose a
  lead, delete data wrongly or weaken authority is fixed now.
- Real-PostgreSQL proofs (Tasks 5, 6) are BLOCKED with command output, never skipped or faked.
- Stop only for: irreversible or destructive, security-sensitive, leaves this machine, three failed
  review rounds on one task, or a plan so broken every path is a guess.

## Bearings (confirmed at start)

- Branch `k1/kernel`, HEAD `f8f7200` (docs) on top of `068cc8b` (Task 3). Working tree clean. No
  remote.
- Ledger: `.superpowers/sdd/2026-11-13-k1-w1-uncontested-fixes/progress.md` (git-ignored). Tasks 1,
  2, 3 complete. Next action per the ledger: Task 3b.
- Loop check (rulebook principle 17): the loop is the one in the plan index's `## Loop` section
  (unit = one task; check = the task's tests then `pnpm check`; stops held by the coordinator).
- Wiki handoff read (generated 2026-11-12). It says the weekly review for 2026-W46 is due.

## Log

- Read the Task 3 code (`call_session.ts` greeting, `fallback_flow.ts`, `spend_caps.ts`) to write
  the Task 3b brief. Findings that shaped it: the fallback machine starts in `awaiting_name`, so a
  call whose greeting stream is abandoned still captures once the mode is set early; the test
  harness's switchable database can be taken down inside a wrapped `checkSpendCaps`, so the
  "outage during the check" proof can use the real query and the real connection error.
- **Task 3b brief** written by the coordinator (it is not in the plan):
  `.superpowers/sdd/2026-11-13-k1-w1-uncontested-fixes/task-3b-brief.md`. Decisions in it: a cap
  check that fails for a reason other than a database outage is a capped call with its own audit
  (`spend_cap_check_failed`, error class only) so the owner can tell a fault from a flood; the
  mode and audit are set before the first greeting sentence; a database outage at the check still
  goes to spool mode.
- **Task 3b test author** (opus): nine proofs, five red as expected. It reported two proofs that
  would pass without the behaviour they name (an outage could be swallowed into a capped call and
  the test would not notice; the per-day flood's callers never speak, so a call left in normal
  mode would pass) and that nothing proved the warning log leaves out the error message. All three
  accepted; three proofs added before the freeze, each shown to fail on a temporary mutation.
  RED commit `8c58e1b` (12 tests: 5 fail, 7 pass; the coordinator re-ran the file).
- **Task 3b implementer** (opus): commit `c567819`. Its gate run: `pnpm check` exit 0 with 1,650
  tests; `pnpm sim:all` 49 passed. Coordinator's ruling after its report: the warning is logged
  before the audit is written, so the operator's signal survives a failed audit write.
- **Task 3b review** (opus, wrote none of it): spec met, approved, tests frozen, guard untouched;
  no path from a capped or failed-check call to a model request; the new catch cannot swallow an
  outage. **Task 3b complete**, commits `f8f7200..c567819`.
- The reviewer traced one remaining path and it matters: any database error that is not an outage
  (a statement timeout, for example) during the greeting turn ends as HTTP 500 before the first
  word. The caller hears nothing, not even the AI disclosure, the session is dropped and nothing
  is captured. This existed before wave 1; Task 3b narrowed one case and moved another (cap
  reached, then its audit write fails) from "greeting heard" to "nothing heard".
- **Decision (coordinator, under Bobby's standing instruction that a minor which can lose a lead
  is fixed now): Task 3c.** A non-outage error during the greeting turn logs `greeting_failed`
  (error class only) and enters the existing spool mode with spool reason `greeting_failed`; the
  caller hears the disclosure, the apology and the name question, and is captured to the spool
  file. Outages and later turns are unchanged. Brief:
  `.superpowers/sdd/2026-11-13-k1-w1-uncontested-fixes/task-3c-brief.md`. Cost if wrong: a
  greeting bug is masked behind a spoken apology; the log line and the spool reason are the signal.
- **Task 4 tests** (opus test author): two files, five tests, all pass on the real code; commit
  `e3f1f62`. Independent review and scratch-clone mutant run dispatched (opus).
- **Task 3c test author** (opus) dispatched.
- **Task 4 review** (opus, wrote none of it): approved. **Task 4 complete**, commits
  `c567819..e3f1f62`. Mutant runs by the reviewer in a scratch clone at `e3f1f62` (the main
  checkout was never mutated), as the plan requires them recorded here:
  - Real code, main checkout:
    `pnpm exec vitest run tests/unit/receptionist/w1_caller_id_spool.test.ts tests/regression/w1_attribution_window.test.ts`
    → `Test Files 2 passed (2)`, `Tests 5 passed (5)`, exit 0.
  - N06 mutant (`this.callerId = params.from_e164 ?? null;` in `session_core.ts`):
    `Tests 2 failed | 1 passed (3)`, exit 1. Both raw-caller-ID cases fail at line 21: the
    fallback asks "Is the number you're calling from the best one to reach you? ..." instead of
    asking for a number. The control passes.
  - N11 mutant (`ATTRIBUTION_WINDOW_TOKENS = 30`): `Tests 1 failed | 1 passed (2)`, exit 1. The
    four-filler-word test fails: `expected { ok: true } to deeply equal { ok: false, violations: [...] }`.
  - Extra mutants by the reviewer: a leak only into the spool record fails both raw cases
    (`expected 'anonymous' to be null`); a window of 4 fails the four-word test; a window of 2
    fails the three-word test. The window is pinned at exactly 3 from both sides.
  - Equivalent part of the N06 mutant, recorded as such: `has_caller_id` in the prompt is read only
    after the greeting has replaced the value.
  - Noted for the K2 transport design: a caller ID that is not strict E.164 is discarded, not
    normalised (identity rule H-1); normalising belongs in the transport adapter.
- **Task 3c test author** (opus): eight session proofs and one HTTP proof. It reported that a flag
  passed only by `greet()` would leave one path rethrowing: `handleInput` runs the greeting itself
  when a call was never greeted. The brief's scope was amended (the fail-soft covers the greeting
  in whichever turn runs it, and that turn's persist step) and a ninth proof added; three other
  proofs strengthened (spool reason, the warning's call id, nothing written to the database after
  the failure). RED commit `9504e7f` (10 tests: 8 fail, 2 pass; the coordinator re-ran both files).
- **Task 3c implementer** (opus): commit `31d1d37`. Its gate run: `pnpm check` exit 0 with 1,665
  tests; `pnpm sim:all` 49 passed. It reports that the call row stays open after a greeting
  failure until `pnpm spool:replay` is run by hand. Review dispatched (opus).
- **Task 3c review** (opus, wrote none of it): approved. The soft path is tied to the turn that ran
  the greeting and cannot hide an error on any other turn; nothing is written to the database
  after the failure; the log carries the error class only; an outage keeps its own reason; the
  disclosure is spoken exactly once on every path. One proof was missing (an input-handling error
  in the same turn that ran the greeting must still propagate); the test author added it with
  mutation evidence (`e1e21d1`) and the reviewer confirmed it. **Task 3c complete**, commits
  `e3f1f62..e1e21d1`.
- Carried to Task 7 (docs): after a greeting failure the stored call row stays open until
  `pnpm spool:replay` is run by hand, and its disclosure timestamp can be empty although the
  disclosure was spoken; later turns that hit a non-outage error still end with an error line
  (the session stays live).
- **Task 5 test author** (opus) dispatched. Coordinator's ruling: the harness file
  `tests/postgres/support.ts` is the implementer's, as the brief assigns it.
- **Task 5** (real-PostgreSQL runner and booking-race proofs). Test author (opus): RED commit
  `b81a3ab`; coordinator's rulings before the freeze: the second connection gets its own id range,
  and both race tests assert different backend process ids so they cannot pass on one connection.
  Implementer (opus): commit `cedb725`; it probed the server through the existing database adapter
  instead of its own driver client because the import-boundary rule bans the driver under
  `src/cli` (accepted: the boundary outranks the brief's detail). Reviewer (opus): approved; it
  read the never-executed race tests and harness line by line against the schema and the pinned
  driver sources and confirmed all fifteen of the test author's unexecuted assumptions by reading.
  Three hardening fixes from the review applied (`ea7881e`): the probe refuses a non-PostgreSQL
  handle, cleanup never skips a step, a clearer refusal for socket-form URLs.
- **Real-PostgreSQL proof status: BLOCKED.** Output recorded by the reviewer (plan Task 5 step 5):

  ```
  psql: not installed
  pg_isready: not installed or no server
  /usr/local/bin/docker        (CLI present; the daemon is not running)
  PG_TEST_ADMIN_URL set:
  > nick-ai-os@0.1.0 test:pg /Users/bobbymeher/Documents/gandalf
  > tsx src/cli/run_pg_tests.ts
  test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.
   ELIFECYCLE  Command failed with exit code 3.
  exit=3
  ```

  F1 and F2 (the two-connection booking race) have never been executed by anyone. Starting Docker
  or installing PostgreSQL is Bobby's call. The gate (`pnpm check`) does not pick these files up
  (`vitest list` shows none under `tests/postgres/`).
- **Task 6 test author** (opus) dispatched.
- **Task 5 complete**, commits `e1e21d1..ea7881e` (scoped re-review of the three fixes: approved).
- **Task 6** (runtime database role). The test author (opus) reported that the plan left the
  privilege checker's refusals (superuser first among them) and the grant command with tests that
  can only run on real PostgreSQL, so nothing about that security logic would have been executed
  on this machine. **Decision (coordinator): the brief was amended before the freeze**: testable
  entry points for the command and for `db:migrate`, five more real-PostgreSQL cases, and
  PGlite-backed tests that run today for the checker, the grant transaction and the command.
  These are in addition to the real-PostgreSQL proofs, which stay BLOCKED; they prove the logic
  against PGlite's catalog, not that PostgreSQL enforces the grants. RED commit `7a41a4e`.
  Implementer (opus): commit `770db5f`; its gate run: `pnpm check` exit 0 with 1,701 tests,
  `pnpm sim:all` 49 passed, `pnpm test:pg` exit 3. It flagged that the checker reports only tables
  the runtime role owns directly (not ownership through a third role, nor ownership of the trigger
  functions). That question went to the reviewer as the centre of the review: is there a role
  setup the checker calls safe that can still change or disable the append-only protection.
- Decisions recorded in `knowledge/decisions.md`: D-018 (code beyond "documented" for the runtime
  role, plan finding W1-B1), D-019 (tasks 3b and 3c: a call is never dropped by a failed check or
  a failed greeting), D-020 (real-PostgreSQL proofs stay BLOCKED; PGlite tests beside them).
- **Task 6 review** (opus, wrote none of it): the code matches the brief and the proof status is
  stated honestly, but **the review did not approve it**. Its finding: the checker the plan
  specified is too narrow. It reproduced on PGlite several role setups that the checker reports as
  safe and under which the runtime role can still remove the append-only triggers and delete every
  audit row (membership in a third role that owns a table; ownership of the trigger function or of
  a column's type), delete rows in replica mode after a grant to PUBLIC, create objects in `public`
  through a membership without inheritance, or steer one of the seven grant statements to a decoy
  schema so the runtime role keeps UPDATE on the real audit tables. All five findings come from the
  plan's own check list, not from the implementer.
- **Decision (coordinator): widen the checker now** (amendment 2 at the end of
  `task-6-brief.md`). Every privilege check sweeps every role the runtime role can act as; new
  refusals for owning any object, excess table privileges, CREATE on the database, the
  replication-role parameter, unsafe default privileges, the REPLICATION attribute, more
  predefined roles, and append-only triggers that are missing or disabled; the fourth grant
  statement names the schema; `pg_`-prefixed names are refused; the document gains a "Not checked"
  list. Reason: a checker that says "safe" for a role that can erase the audit trail is worse than
  none. Cost: a second failing-proof and implementation round on Task 6; two real-PostgreSQL
  expectations that nobody can run here are amended by reasoning. Deferred with a record: making
  the triggers ENABLE ALWAYS (wave 2's migration), and a start-up check that the running session
  really is the runtime role (K2 deployment).
- Task 6 fix round 1 of at most 5: the test author is writing the new failing proofs.
- **Task 6 fix round 1.** Second failing-proof commit `b6e088c` (26 of 57 runnable tests red, one
  per bypass). Implementer commit `8362517`. It first stopped, correctly, because a pinned test
  needed a file the coordinator had left off its list (`src/db/migrate_cli.ts`); authorised.
  Re-review: all ten earlier bypasses are now refused, the new queries are valid on PostgreSQL 15
  and 16, and the documented setup is still accepted on a first run and a re-run. One narrow case
  was still open: an object owned by a predefined PostgreSQL role is invisible to the ownership
  sweep, so the trigger function handed to such a role and a membership in it was still "safe".
- **Task 6 fix round 2.** Coordinator's ruling: fix it, not document it. Third failing-proof
  commit `eb9f21d`; implementer commit `8a7afcd` (it caught a pattern-escape slip of its own on
  the way). Re-review: approved. **Task 6 complete**, commits `93bd36e..8a7afcd`. Implementer's
  gate run at the end: `pnpm check` exit 0 with 1,730 tests; `pnpm sim:all` 49 passed.
- **What is and is not proven for Task 6.** Proven by tests that run here (PGlite): the checker
  refuses each of the role setups above and the command applies nothing when it refuses. Not
  proven: that PostgreSQL enforces the grants. `pnpm test:pg` still exits 3 (BLOCKED); no file
  under `tests/postgres/` has ever been executed.
- Carried forward: make the append-only triggers ENABLE ALWAYS and add the call-cap index in wave
  2's migration; a start-up check of the running session's role belongs to K2 deployment.
- **Task 7** (docs, sonnet writer): draft done on four files; the writer found six places where
  the plan's wording did not match the code and wrote what the code does (listed in the ledger).
  Resumed to make the Task 6 statements final; an independent read against the code follows.
- **Task 7 docs committed** (`88a2611`): the Task 6 statements made final; independent read
  against the code dispatched (opus).
- **Wave 1 close, independent gate run.** A separate agent that wrote none of the code (sonnet; it
  only runs commands) cloned the branch fresh at `88a2611`, installed offline and ran the gate.
  The coordinator read its raw logs. Results:
  - `pnpm check`: exit 0. `Test Files  117 passed (117)`, `Tests  1730 passed (1730)`. No file
    under `tests/postgres/` in the run.
  - `pnpm sim:all`: exit 0. `fixtures: 49 passed, 0 failed`.
  - `pnpm test:pg`: exit 3. `test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.`
  - `git diff --stat a5fce96 HEAD` over the spoken-claims guard, `price_context.ts`,
    `tests/unit/safety`, `vitest.config.ts`, `biome.json` and the import-boundary script: empty.
  - Test count did not fall: 854 listed test cases at the wave's start (`a5fce96`), 995 at the
    head; the implementers' pass counts went from 1,601 after Task 1 to 1,730.
  - The plan's `grep retention_age src` check lists two more lines than it predicted (the plan
    file accepted in Task 2, and a comment). The property it stands for holds: only
    `src/cli/retention_purge.ts` imports the purge.
- **Task 7 review** (opus, independent read of every changed statement against the code): the
  claim levels are honest and both commands reproduce the documented output, but it did not
  approve the first draft: one statement the code contradicts in one case (a later-turn error
  before the turn's first event is HTTP 500, not an error line), the original text of four
  open-findings rows had been overwritten, and the operations runbook, outside the task's files,
  still described `retention:purge --confirm` as blanking transcripts only and suggested a daily
  job. **Decision (coordinator):** the runbook is added to the task and corrected now (a stale
  procedure for a command that erases contacts). Writer's fix commit `6a962f0`; scoped re-read:
  approved. **Task 7 complete**, commits `8a7afcd..6a962f0`.
- **Whole-wave review** (opus; wrote and reviewed none of the tasks; it ran probes on PGlite).
  Clean across tasks: the statements the application runs fit the runtime role's grants; the
  policy cache; the purge runs only by the command and the dry run writes no data; money, adapter,
  logging and UTC invariants; no model or tool path to a policy, a cap or the grant command.
  **It did not close the wave.** Three findings, each reproduced:
  1. The purge erases a returning customer whose only recent call is a spool record not yet
     imported, because `--confirm` does not read the spool first.
  2. A call that arrives while the purge runs loses its new open lead's details and its callback
     number. This had been deferred to the docs in Task 2; the reviewer questioned that ruling.
  3. With `DATABASE_MIGRATE=off`, a database whose schema is behind the code is opened without
     complaint; and the end of a call rethrows a non-outage database error, so the call's details
     held in memory are lost.
  It also triaged every deferred minor in the ledger: fix now for the policy-activation service
  sitting outside the owner boundary; the rest deferred to a named wave or phase, or accepted.
- **Decisions (coordinator):** the Task 2 deferral of the purge race is reversed (the reviewer is
  right: a README instruction is not a control). One wave-close fix task, **Task 8**
  (`.superpowers/sdd/2026-11-13-k1-w1-uncontested-fixes/task-8-brief.md`), in seven parts: the
  purge refuses while spool records are not imported; the erase re-checks activity inside its
  transaction and never touches a row newer than the cutoff; a schema check when migration is
  skipped; the end of a call spools on any error; the activation service moves to `src/owner/`
  behind the import boundary; the call-data erasure gets its own audit row; one definition of the
  blank markers. Same three roles as every task. Test author dispatched (opus).
- **Task 8** (wave-close fixes). Test author (opus): failing proofs for all seven parts, RED
  commit `25caccc` (21 fail, 33 pass; every control shown to fail on a temporary mutation). It
  found five existing tests that the fixes force to change beyond the two parts first named;
  authorised, each change listed. Implementer (opus): six parts green, then stopped, correctly,
  on the seventh: moving the activation service to `src/owner/` broke an existing import rule
  (database packages only under `src/db` and `src/services`). **Decision (coordinator): the rule
  is not loosened.** The service lives at `src/services/owner/negotiation_policy.ts` and the
  boundary script gains one rule (`owner-services-only`); the test author amended that part's
  proofs (`77be7d2`), including one that pins the old rule so nobody loosens it later.
  Implementation commit `6cbc14a`; its gate run: `pnpm check` exit 0 with 1,765 tests,
  `pnpm sim:all` 49 passed, `pnpm test:pg` exit 3.
- **Task 8 re-review** (the whole-wave reviewer): all eight findings addressed; no new Critical or
  Important. Its probes, re-run: the purge now refuses with an unimported spool record and leaves
  the contact intact; a call arriving mid-purge keeps its lead and number and the contact is
  reported as having become active; an empty database is refused with migration off, and a
  correctly granted runtime role is not falsely refused; a database error at the end of a call
  yields one spool record with the caller's words. The boundary script's diff is exactly one added
  rule. `pnpm contact:delete` is unchanged. **Verdict: wave 1 ready to close.** **Task 8
  complete**, commits `e5c0cd8..6cbc14a`.
- Further decisions: with migration off and the database down at start, the brain does not start
  (as with migration on; carrier failover is the path). D-021 recorded. The wave 1 record was
  appended to the supersession block of the Phase 1a spec (`ac3234c`).
- Carried to wave 2: the schema gate must also compare enum labels, because migration 0004
  changes them; the wording and error-class items in the files wave 2 rewrites. Carried to wave 3:
  a contact write can put details back on an erased contact (no `deleted_at IS NULL` condition).
- Running now: the docs pass for Task 8 (sonnet writer) and the final fresh-clone gate (sonnet).
- **Wave 1 close, final gate.** Run by an agent that wrote none of the code (sonnet; commands
  only) on a fresh clone at `ac3234c`, which contains the last code commit of the wave
  (`6cbc14a`); offline install; the coordinator read the raw logs.
  - `pnpm check`: exit 0. `Test Files  123 passed (123)`, `Tests  1765 passed (1765)`,
    `import boundaries: ok`. No file under `tests/postgres/` in the run.
  - `pnpm sim:all`: exit 0. `fixtures: 49 passed, 0 failed`.
  - `pnpm test:pg`: exit 3. `test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.`
  - Since the wave's start (`a5fce96`): the spoken-claims guard, `price_context.ts`,
    `tests/unit/safety`, `vitest.config.ts` and `biome.json` are unchanged; the import-boundary
    script gained exactly one block (the rule `owner-services-only`) and lost nothing.
  - Listed test cases went from 854 at the wave's start to 1,023; the count did not fall.
  - What this run does not show: anything on real PostgreSQL, a real model or a real call. All
    tests ran on PGlite with scripted models.
- The docs pass for Task 8 is committed (`9c8b5b3`) and is being read against the code by the
  independent docs reviewer.
- The last docs corrections (`b3b1946`) were read by the independent docs reviewer: approved.

## Wave 1 closed (2026-11-13)

- **Status:** wave 1 complete on `k1/kernel`, commits `a5fce96..b3b1946`. Local only; nothing
  pushed, deployed or run against a real model, call or PostgreSQL server.
- **What was built:** the pricing-policy check at activation and at use (Task 1); the age-based
  purge (Task 2); call caps per number and per day (Task 3); the capped mode set before the first
  word and a failed cap check treated as capped (3b, added); a greeting failure that still speaks
  and captures (3c, added); test gaps N06 and N11 (Task 4); the real-PostgreSQL runner and
  booking-race proofs (Task 5); the runtime database role with a privilege checker, widened twice
  after review (Task 6); the documents (Task 7); the wave-close fixes: the purge's spool gate and
  in-transaction re-check, the schema gate, end-of-call spooling, the owner boundary for policy
  activation (Task 8, added).
- **Verification:** every task had a test author, an implementer and a reviewer that were three
  different agents; tests were committed red and frozen before each implementation. An
  independent whole-wave review found three more defects, which Task 8 fixed and the same
  reviewer confirmed. Final gate on a fresh clone at `ac3234c` by an agent that wrote no code:
  `pnpm check` exit 0 with 1,765 tests; `pnpm sim:all` 49 passed, 0 failed.
- **Not verified:** everything that needs a real PostgreSQL server. `pnpm test:pg` exits 3
  (BLOCKED). The two-connection booking race, PostgreSQL's enforcement of the runtime role's
  grants, and the purge under real concurrent connections have never been executed.
- **Decisions made on Bobby's behalf this session:** D-018 to D-021 in `knowledge/decisions.md`;
  every ruling is in the build ledger
  (`.superpowers/sdd/2026-11-13-k1-w1-uncontested-fixes/progress.md`, lines containing `Ruling:`).
  The ledger folder is kept, not deleted, until he has read them.
- **Gates that need Bobby (none requested, none taken):** a PostgreSQL 15+ server and a superuser
  login for `pnpm test:pg` (starting Docker or installing PostgreSQL is his call); a model key for
  the truth pass; everything in `docs/limitations.md` "Gates that need Bobby".

## Wave 2 started

- Ledger: `.superpowers/sdd/2026-11-13-k1-w2-protocol/progress.md` (rulings carried over, items
  carried in from wave 1). Baseline: the wave 1 final gate (1,765 tests, 49 scenarios).
- Task 1 (inventory and baseline): test author dispatched (opus, read-only). It must place every
  wave 1 test in the inventory, because the wave 2 plan was written before wave 1.
- **Wave 2, Task 1 (inventory)** done (opus, read-only):
  `.superpowers/sdd/2026-11-13-k1-w2-protocol/task-1-inventory.md`. Every search hit is accounted
  for; wave 1's 47 test files are placed (36 untouched, 4 need a wave 2 change, 7 at risk). The
  plan's file counts were stale and are restated. Coordinator's rule for the wave: at every task
  boundary the sorted list of test names is diffed against the previous one, so a deleted test
  cannot hide behind new ones; only the plan's 15 named cases may go.
- **Wave 2, Task 2 (harm tiers on every tool)**: test author RED commit `2438360` (17 fail; the
  coordinator had it pin "tiers 0, 1 and 4 can never commit" from both sides, which the plan's one
  combined case would not have caught); implementer commit `8a7c21b` (its gate: `pnpm check` exit
  0 with 1,781 tests; `pnpm sim:all` 49 passed). Review dispatched. Task 3's test author runs in
  parallel.
- **Wave 2, Task 2 complete** (`01060b2..8a7c21b`): review approved. Every tool that could commit
  before still can and no other can; the tier is decided only in the registry. Carried to later
  tasks: split `registry.ts` if Task 4 grows it (it is 415 lines); freeze the tier list and the
  stored definitions when the commit path starts deciding from the tier (Task 6).
- **Wave 2, Task 3 complete** (`8a7c21b..ab17d18`): pending-action status `cancelled` renamed
  `declined`, `failed` added, migration 0004. Review approved; its PGlite probe showed stored
  `cancelled` rows become `declined` in place with no row rewritten. PostgreSQL 15 to 17 behaviour
  is from documentation, not observed. The reviewer confirmed what the wave 1 review predicted:
  0004 is the first migration that changes only enum labels, so with migration off the start-up
  schema check would let new code run against an old database.
- **Decision (coordinator): Task 3b now**, carrying in three wave 1 items beside 0004: the schema
  check compares enum labels; migration 0005 makes the append-only triggers fire always and adds
  the call-cap indexes; the runtime-role checker requires that. The remaining carried-in items
  live in files tasks 4 to 13 rewrite and are done as one task after Task 13. Test author RED
  commit `7fa79fa` (13 fail; wave 1's "delete in replica mode succeeds" demonstration is amended
  to "refused", which is the point of the change). Implementer dispatched.
- **Decision (coordinator): tasks run strictly one after another in wave 2.** A red test commit
  leaves the tree red until its implementation, so a parallel task's gate cannot be read.
- Operator note recorded for the docs: 0004 is a one-way enum change (stop the brain, copy the
  database, migrate as the owner, start the new code; an old brain left running fails every
  keypad decline).
- **Wave 2, Task 3b complete** (`ab17d18..787016e`), after two fix rounds from its review. The
  start-up schema check now refuses a database behind only by enum labels (and refuses when it
  cannot read them); migration 0005 makes the append-only triggers fire always, so the
  replica-mode route around them, which worked at 0004, is closed (observed on PGlite); the
  call-cap indexes exist. The reviewer twice found a trigger shape the checker would still have
  called protected (a `WHEN (false)` condition or other events; then a trigger limited to some
  columns). Both need the table's owner, but the checker is the operator's only warning, so both
  were fixed with a proof first. The last change swapped one SQL expression for a form with less
  version risk, since nothing here can run a real PostgreSQL server. Gate after the task
  (implementer's run): `pnpm check` exit 0 with 1,803 tests; `pnpm sim:all` 49 passed.
  PostgreSQL 15 to 17: BLOCKED as before.
- **Wave 2, Task 4** (the server speaks a tool's words; model-supplied fragments are guarded
  before a read-back): test author dispatched (opus). The largest test job of the wave: new test
  files, existing ones converted, about thirty scenario fixtures.
- **Task 4, a plan defect found before any code was written.** The plan says every model-supplied
  fragment in a read-back (a name, an email, an address) must pass the frozen spoken-claims guard
  or the tool refuses and the detail is "left for the team". The test author found, and the
  coordinator confirmed with its own probe, that the guard treats any bare three-digit number as
  a money amount: "500 Main Street" and "100 King St" are blocked, "12 Maple Road" and "1250 Queen
  Street West" are not. As planned, every address with a three-digit street number would have
  been refused and dropped.
- **Decisions (coordinator; FOR BOBBY TO CHECK, they change what the receptionist will read
  back):**
  1. Fragments are checked against an empty fact ledger, not the call's: otherwise a figure the
     caller really said ("you said $500") could ride into a read-back inside an address.
  2. In the fragment check only (not in the frozen guard), a `money` hit that is nothing but
     digits does not block. A street or unit number is not a price. Anything with a currency sign,
     a currency word, a percentage or a commercial phrase still blocks.
  The alternative was to follow the plan (fail closed, most addresses left for the team). Cost of
  the choice if wrong: a bare number inside a model-supplied detail is read back by the server.
  The test author is recording exactly which phrases that lets through.
- **Task 4 tests frozen** (`0924e1f`): four new test files, eleven existing ones converted, 31
  scenarios converted, no test deleted. Recorded for the limitations: the frozen guard finds
  nothing in "12 Maple Road, 500 off", so that phrase would be read back whatever the fragment
  rule is.
- **Task 4 implementation** (opus): it stopped, correctly, on two tests it may not edit. One had a
  bug (the test author's). The other, from an earlier phase, assumed a model could withhold a
  read-back; the server now speaks it, so the test author rewrote it to its intent: a read-back
  the transport never reports as played cannot be committed by keypad 1 (`8eb702c`).
  Implementation commit `42421f5`. The registry's shared types moved to `src/tools/types.ts` to
  keep `registry.ts` under the size limit with the tier check still in it.
- **Gate run by the coordinator on the Task 4 tree:** `pnpm check` exit 0, `Tests  1837 passed
  (1837)` in 129 files; `pnpm sim:all` `fixtures: 49 passed, 0 failed`. Review dispatched (opus)
  with one central question: what can the model make the server say.
- **Task 4 review** (opus, wrote none of it): the speech, history and "left for the team"
  mechanics are correct, the tests were frozen and kept their intent, and the reviewer traced
  every place a tool speaks: the only model-supplied text that can reach the server's own speech
  is the name, email and address in a read-back. **It did not approve**, for two reasons:
  1. **The coordinator's bare-number exception was too wide.** The frozen guard also reports
     price-context numbers as bare digits, so "12 Maple Road, the price is 300" or "..., 300 each"
     passed and would have been read back for the caller to confirm. The street-number case can be
     told apart (the guard parsed no price for it).
  2. **Whole sentences could ride in a name or address** ("Ann Lee. Your deck is booked for
     Friday morning and the installation is included"), because the guard only looks for money,
     percentages and commercial terms. This gap is in the plan and design, not the implementation.
- **Decisions (coordinator; FOR BOBBY TO CHECK):** the exception now applies only to a leading
  number for which the guard parsed no price; and a name or address must have the shape of one
  (word and length caps, allowed characters, periods only after initials or listed
  abbreviations), otherwise it is asked again once and then left for the team. Residue that is
  recorded and will be measured in the real-model run, not filtered further: a short run-on phrase
  with no punctuation inside the word cap, run-together words, and the frozen guard's own misses
  ("500 off", "paid in full", "nothing to pay").
- Carried to later tasks from this review: the line "Someone from the team will follow up with
  you" is spoken on a failed commit with no owner task behind it (Task 6 must make that promise
  true); valid details in a refused call must not be lost if the caller hangs up (Task 13).
- Task 4 fix round 1 of at most 5: test author writing the failing proofs.
- **Task 4 fix round 1** (`d501185`): re-review confirmed both findings closed (every price
  phrase and both whole-sentence probes are refused; look-alike punctuation, zero-width
  characters and emoji too). It also found the fix now refuses ordinary details: a house number
  with a letter or a range ("100A King St", "100-102 King St"), an email starting with three
  digits, and any name or address the model ends with a period. A field refused twice is dropped
  and left for the team, so a false refusal loses an ordinary detail.
- **Decisions (coordinator; FOR BOBBY TO CHECK), fix round 2:** compare the exemption with the
  leading digit run; tidy a name or address once (surrounding quotes, one trailing period or
  comma, apostrophe form) and use that same string to screen, read back and store; accept `&`, a
  few more abbreviations and six-word names.
- **Decision (coordinator; FOR BOBBY TO CHECK): no further filtering of read-back fragments in
  K1.** The reviewer listed more disguises that still get through (hyphenated or dotted terms
  such as "no-charge", accented and look-alike letters, "1/2 off", a leading number followed by a
  price word the frozen guard misses). Each new filter costs false refusals and another round;
  the approved design says what remains is measured with a real model, not filtered, and names
  "another round of wording filters" as a failure; the same tricks evade the frozen guard on the
  model's own speech; and a read-back confirms only the caller's own contact details. The residue
  will be listed in `docs/limitations.md`, checked in the real-model run, and a few cases are
  pinned in the suite as "known residue" so they stay visible.
- **Wave 2, Task 4 complete** (`4a19b17..d5b3436`), approved after two fix rounds. The server
  speaks a tool's words itself and tells the model what the caller heard; every committable tool
  speaks its own outcome; a name, email or address is checked before it can be read back.
  Implementer's gate on the final tree: `pnpm check` exit 0 with 1,920 tests; `pnpm sim:all` 49
  passed. The second re-review confirmed every false refusal it had listed is now read back and
  every price phrase and whole-sentence probe is still refused, and accepted the ruling to stop
  filtering here. The residue is listed in the ledger for the limitations document and the
  real-model run.
- **Wave 2, Task 5** (hold each model sentence until what follows it is known; a sentence right
  before a tool call is never spoken): test author dispatched (opus).
- **Wave 2, Task 5 complete** (`f6f6fa7..9f698c3`). The server holds each model sentence until
  what follows it is known; a sentence right before a tool call is never spoken or stored and is
  audited by count only. The implementer stopped, correctly, on one test whose assertion matched a
  word in an unrelated tool description; the test author fixed its own test. Gate run by the
  coordinator: `pnpm check` exit 0, `Tests  1951 passed (1951)`; `pnpm sim:all`
  `fixtures: 50 passed, 0 failed`. Review approved: the reviewer fuzzed the sentence-holding logic
  with 200,000 random inputs (no lost, doubled or leaked sentence) and probed every way a model
  stream can end. Three failure-path tests it asked for were added with mutation evidence.
  Recorded for the limitations: only the sentence right before the tool call is dropped; an
  earlier premature sentence in the same reply is still spoken (the design measures this with a
  real model).
- **Wave 2, Task 6** (confirm and commit in one transaction): test author dispatched (opus). Its
  brief carries four requirements from earlier reviews: a spoken "someone will follow up" must
  have an owner task written in the same transaction; the registry is frozen once built; the
  `failed` write is guarded; details are not lost when their commit fails.
- **Task 6** (confirm and commit in one transaction). Tests frozen at `3214553` (46 new cases;
  the true two-session race is a real-PostgreSQL test that cannot run here). Implementer commit
  `9b60539`; its gate: `pnpm check` exit 0 with 2,000 tests, `pnpm sim:all` 50 passed.
- **Task 6 review** (opus): the transaction itself is sound. Every statement inside it uses the
  transaction's own handle, no exit leaves an action confirmed without a result, the stored,
  read-back payload is exactly what is committed, and a commit that swallows a failed statement
  cannot report success. **Not approved**, for two findings:
  1. The new end-of-call rule that keeps the details of a failed save also kept them when a later
     save on the same call had succeeded (a stale email stored as unverified, and an owner task
     saying the caller never confirmed, which was false).
  2. Two refusals inside the commit path (a tool that may not commit; a stored payload that no
     longer validates) closed the action as failed without a spoken line or an owner task. After
     the next tasks the model would have been told the caller had heard it did not go through.
- **Decisions (coordinator), fix round 1:** the end-of-call rule looks at the newest save action
  in a deterministic order and stores only when that one was still pending or failed, with
  truthful wording; the two refusals speak the fixed "did not go through" line, which now always
  has an owner task behind it; the bound call id cannot be overridden by a request object. Three
  test gaps the reviewer named are closed in the same round. Test author writing the proofs.
- **Wave 2, Task 6 complete** (`6e0e02f..7bb3848`), approved after one fix round. Confirm and
  commit run in one transaction; a spoken "someone will follow up" always has an owner task
  written in the same transaction; the registry is frozen once built. Implementer's gate on the
  final tree: `pnpm check` exit 0 with 2,008 tests; `pnpm sim:all` 50 passed. The two-session race
  proof on real PostgreSQL has never run (BLOCKED). The fix round also closed a way for an
  in-process caller to redirect a commit to another call's action through the request object.
  Carried to Task 13: a save that failed and was then declined by the caller must not have its
  details stored.
- **Wave 2, Task 7** (the reply check's pieces: the fixed lists of plain answers, the narrow
  judge with a scripted stand-in, configuration and wiring): test author dispatched (opus).
- **Task 7 tests frozen** (`ce5db13`, 725 new cases). The test author asked what the fixed word
  lists miss. **Decisions (coordinator; FOR BOBBY TO CHECK, they decide when a spoken "yes"
  commits), on the principle that a wrongly judged "agreed" commits something while a wrongly
  doubted one costs one re-ask:** a question mark anywhere makes a reply neither a plain answer
  nor a clean agreement; the list of words that mark a possible correction grew (among them "no",
  "wrong", "mean", "other", "change", "make"), with more number words and a new list of day and
  time words, so "Yes, no, make it Thursday", "Yes, Thursday" and "Yes, apartment thirty" are
  re-asked instead of resting on the judge model alone; the judge makes one request with no
  retries, and a response that did not end normally counts as a failure, which sends the caller
  to the keypad. Cost if wrong: more re-asks than needed on harmless replies such as "no problem,
  go ahead". Known and accepted: "a.m." and "p.m." are not recognised as time words.
- Task 7 implementer dispatched (opus).
- **Task 7 implementation** (`b63b769`): implementer's gate `pnpm check` exit 0 with 2,733 tests,
  `pnpm sim:all` 50 passed.
- **Task 7 review** (opus): the code matches the brief and the rulings exactly; the judge adapter
  never rejects, sends only the read-back and the one reply, makes one request and keeps the key
  out of values and errors; no path commits on an unclear or failed judgement. **Not approved**,
  for one reason, and it is the coordinator's own ruling: the lists of words that mark a possible
  correction can never be complete. The reviewer's probe showed dozens of plausible replies a
  judge model could label "agreed" that slipped through ("Yes, the twelfth", "Yes, in April",
  "Yeah, next week works", "Yes, if that's the earliest", "I think so", a spelled-out name, and
  replies that normalise to nothing).
- **Decision (coordinator; FOR BOBBY TO CHECK): the rule is turned round into an allow-list.** A
  judged "agreed" stands only when the reply has no question mark, is not empty, has at most
  twelve words and every word is on a short fixed list of agreement words ("yes", "okay", "sure",
  "that's", "right", "fine", "sounds", "good", "go", "ahead", "book", "it", "please", "thanks" and
  the like). Anything else, including any reply that names a day, a time, a number, a person or a
  condition, is asked again by code, and a plain "yes" then commits. Cost: more re-asks; "uh huh"
  is asked again on purpose (it is one recognised letter from "uh-uh"). The earlier ruling that
  extended the correction-word lists is withdrawn.
- Also decided in this round: a failed judgement now says what kind of failure it was (timeout,
  aborted, provider error, bad answer; never text), so a judge that fails on every call is
  visible instead of looking like an ordinary keypad fallback (the pinned interface in the plan
  index was amended); the API key must not appear when the judge or the existing model client is
  printed for debugging.
- **Adjustments to the allow-list after the test author's check (coordinator; FOR BOBBY TO CHECK):**
  "oh" and "a" leave the list of agreement words ("yes oh" can be a spoken zero; "a" can be a
  recognised letter); "to" and "for" count only directly before "me", "us" or "you" (a speech
  recogniser can write them for "two" and "four"). The list is 72 words. Replies that now get
  asked again on purpose include "Yes, please send the hold request.", "Oh." and "Yes, for John.".
  A scripted judge that hangs now resolves as a failed judgement instead of rejecting.
- **Task 7 fix round 1, tests frozen** (`0435b52`): 135 tests fail before the fix; 38 mutations
  each caught against the author's reference. Implementer resumed.
- **Task 7 fix round 1** (`b8985fc`): the allow-list, the failure kinds and the adapter hardening.
  Re-review: all earlier findings fixed; one new Important in the coordinator's word list
  ("Pretty much" is a doubt; "Thanks, I'm good" is a refusal; both still passed).
- **Decision (coordinator; FOR BOBBY TO CHECK), fix round 2:** six more words leave the list
  ("pretty", "im", and the fillers "uh", "um", "er", "well"), leaving 63. Three positional rules:
  "correct" directly before that/this/it/me/us/you, "is" directly before that/this/it, and "do"
  directly before "you" are asked again ("Please correct that", "Is that right" with the question
  mark lost). "I" counts only directly before "agree" or "agreed", so "Yes, I agree" commits.
  Cost: some true agreements are asked once more ("I'm happy with that", "That is it", "Correct,
  you got it", "Yes, I do"); a plain "yes" then commits. Known residue that no word rule can
  catch (sarcasm, a misheard digit that lands on a list word, "Thank you" said as a closing) goes
  to `docs/limitations.md` in the wave's docs pass and is measured in the truth pass.
- **Task 7 complete** (`8daff02..ff63ded`): tests re-frozen `73d9825`, fix `ff63ded`, re-review
  approved with no open finding. Implementer's gate at `ff63ded`: `pnpm check` exit 0 with 2,976
  tests in 149 files; `pnpm sim:all` 50 passed. The session does not call the reply check yet
  (tasks 10 and 11 wire it).
- Task 8 (`/spoken` reports checked against the emitted turn, one lock per call) started. Its
  brief carries a note that two parts of the plan text (lock order; a refused embedded report
  never blocks the input) were never plan-reviewed, so all three roles check them.
- **Task 8 tests** (`88382e9`): 37 new proofs. Before they were frozen the test author checked the
  two plan parts that never had a plan review and found a real hole: a report carried inside the
  next input that failed for a reason other than a refusal would lose the caller's input and could
  leave the call refusing every later input. **Decisions (coordinator; FOR BOBBY TO CHECK):** such
  a report is dropped like a refused one (code "error"), the input still runs and the lock is
  always released; and a report is applied whole or not at all, so a report that failed part-way
  can be sent again and is then applied in full.
- **Task 8 implementation** (`a6a9cb0`): implementer's gate `pnpm check` exit 0 with 3,013 tests
  in 155 files, `pnpm sim:all` 50 passed.
- **Task 8 review** (opus, first reviewer of the unreviewed plan parts): no deadlock, no leaked
  lock on any exit, no lost input, no transport text stored. Not approved for two items. (1) A
  later, shorter report does not take back a read-back that was already marked heard: this is
  task 9's planned work, so it is parked there with the reviewer's proof added to task 9's brief.
  (2) The audit row for a dropped report was written to the database even during an outage, which
  could mean up to ten seconds of silence per input: fixed now (tests `325af5b`).
- One wording error in the wave 2 plan corrected (an accepted report adds no line, not a refused
  one).
- **Task 8 complete** (`a1b8bab..4790ab4`): fix `4790ab4`, re-review approved. Implementer's gate
  at `4790ab4`: `pnpm check` exit 0 with 3,020 tests in 157 files; `pnpm sim:all` 50 passed. One
  item parked by ruling to task 9 (a shorter later report must take back a read-back already
  marked heard); the reviewer agreed parking is safe because task 9 is next and nothing leaves the
  branch in between.
- Task 9 (one pending action per call; a proposal ends the turn; the awaited read-back) started.
- **Task 9 tests** (`e541147`): 48 new proofs, 15 fixtures rewritten. The new rule "a proposal ends
  the turn" also turned 13 cases red that tasks 6 and 8 had written after the inventory; ruled
  into this task's rewrite list (only the model step that no longer runs is removed). The rule
  that a report's writes are one database transaction stays; two task 8 cases were re-timed.
- **Task 9 implementation** (`b825aee`): implementer's gate `pnpm check` exit 0 with 3,068 tests
  in 161 files, `pnpm sim:all` 50 passed. With an independent reviewer now.
- Task 10 (the reply check commits; the model's `confirm_action` tool is deleted) started: test
  author working. Its brief carries the consequences of the agreement allow-list: four fixture
  replies in the plan ("Yes, cancel it." and the like) name the action and would now be asked
  again, so they are replaced with replies the list accepts.
- **Task 9 review** (opus): the mechanics hold (one pending action per call, the turn ends on the
  read-back, a read-back is awaited only when reported played to the end of its content, a
  report's writes are one transaction, a withdrawn hearing refuses on every commit path). Not
  approved for two items. (1) A tool name invented by the model, called after a proposal, was
  written raw into the audit table, which is append-only; the reviewer's probe stored a made-up
  name and phone there. Fixed now: only a registered tool's name is recorded, otherwise only the
  length. (2) Plan-mandated: caller details still pending when a cancel or reschedule proposal
  replaces them are not kept at call end until task 13, which the plan already assigns; parked
  there by ruling, with the reviewer's condition that no wave gate or real call happens before
  task 13.
- **Decisions in the fix round (coordinator; FOR BOBBY TO CHECK):** a proposal result that is no
  longer the call's open action (a replayed tool call) is not read out; a prompt whose text does
  not start with the stored read-back can never be awaited; a proposal made in the same response
  as "end the call" is still read out, because refusing it would drop the caller's details.
- **Task 9 complete** (`e541147`, `b825aee`, `e4967ba`, `fa6fb2e`): re-review approved. Gate on
  the committed tree (run by the implementer on a scratch copy, because the next task's tests were
  already being written in the checkout): `pnpm check` exit 0 with 3,077 tests; `pnpm sim:all` 50
  passed.
- **Task 10 tests** (`3aeb1fe`): proofs for agreement by the reply check, four new scenarios (54),
  and the 14 test cases the plan names for deletion (each replaced). 18 test names changed in
  total; every one is accounted for in the ledger (14 named deletions, 7 cases moved to split
  files, 4 renames). Tests written by tasks 6, 8 and 9 that used the deleted `confirm_action`
  tool were adapted by ruling, each change listed. Four fixture replies were replaced because the
  agreement allow-list would ask them again ("Yes, cancel it." became "Yes, please do it.").
  Before the freeze every "this did not happen" proof was given a positive check that its path
  really ran, since nothing can be mutated before the reply check exists.
- Known and accepted for the local branch: between tasks 10 and 11 an unclear or failed reply is
  not yet re-asked and not yet sent to the keypad.
- Task 10 implementer dispatched.
- **Task 10 implementation** (`51caa2c`, format-only fixture fix `ead6242`): the coordinator ran
  the gate at `ead6242`: `pnpm check` exit 0 with 3,098 tests in 167 files; `pnpm sim:all` 54
  passed.
- **Task 10 security review** (opus): the model has no path to a commit (the commit function has
  exactly two callers: the reply-check flow and the keypad); no caller reply text reaches an
  audit, a log, a task or a line given to the model; every failed, slow or unclear check ends in
  "keep". Not approved for one missing proof: nothing pinned that a "yes" on a later turn cannot
  commit a read-back that is still pending (the code was right; removing the check left every
  test green). Proofs added (`82eb827`), each failing under the mutation. The reviewer's second
  item is the known interim state before task 11 (an unclear reply is not yet re-asked).
- Task 11 (re-ask, keypad after a second unclear reply or a judge failure, repetition by code, a
  read-back that lapses) started.
- **Task 10 complete** (`3aeb1fe`, `51caa2c`, `ead6242`, `82eb827`): re-review approved; the
  mutation that removed the "awaited" check now fails three tests.
- **Task 11 tests** (`2ccba90`): six new scenarios (60) and 61 new proofs. **Decision
  (coordinator; FOR BOBBY TO CHECK):** the plan said that at the model-call cap any speech after
  the one keypad prompt closes the call. That would hang up on a caller who heard the prompt and
  said "Yes.". Changed: a plain spoken "yes" or "no" to a keypad prompt that was reported heard is
  honoured (no model call is needed for a plain answer), the outcome is spoken, and the call then
  closes politely for the limit; everything else closes for the limit as planned.
- Accepted and recorded until task 13: details whose read-back lapsed during the call are not
  kept at call end; after the keypad prompt each further unclear reply gets the keypad prompt
  again, bounded by the per-call limits.
- Task 11 implementer dispatched. Briefs for tasks 12 and 13 extended with every item earlier
  reviews parked there; the carried-in wave 1 items are written up as task 13b.
- **Task 11 complete** (`2ccba90`, `d0e92d3`): implementer's gate `pnpm check` exit 0 with 3,164
  tests in 174 files, `pnpm sim:all` 60 passed. Security review (opus) approved: no code prompt
  can be spoken outside normal mode, twice in a turn, or for an action that is closed; a failure
  never reaches the model or the caller as agreement; the cap cannot loop and does not hang up on
  a caller who said yes. The reviewer judged the cap decision right.
- **Known gap until task 13 (the reviewer measured it):** if a read-back of corrected details
  lapses during a call that has any other record, the owner is told nothing about the lost
  correction. Before task 11 such details were kept unverified. Task 13 closes it; its brief now
  carries the reviewer's case. Task 13 must land before the wave gate (task 14).
- **Decision (coordinator; FOR BOBBY TO CHECK):** the line that tells the model "nothing was
  saved" is reworded in task 13 so it cannot be read as denying something saved earlier in the
  call ("…they saved or booked nothing new. Anything confirmed earlier in this call stands…").
- Task 12 (keypad 1 and 2 act only on the awaited, heard read-back) started.
- **Task 12 tests** (`32d3917`, corrections `c74ce3c`): the test author found that the old keypad
  path committed a read-back that had been heard at some point but was no longer the awaited one
  (after the model spoke; at the model-call cap when the keypad prompt was cut). The new gate
  closes both and both are pinned. The implementer stopped, correctly, on two tests that
  contradicted the task's own proofs; the test author corrected them.
- **Task 12 implementation** (`e868521`): the keypad goes through the same gate as speech; the old
  keypad path and the model-facing confirmation guidance are deleted. The coordinator ran the gate
  at `e868521`: `pnpm check` exit 0 with 3,184 tests in 178 files; `pnpm sim:all` 62 passed. In
  security review.
- Task 13 ("nothing is left hanging") started. It carries every lead-loss item earlier reviews
  parked to it; its brief lists them one by one and the test author must show a proof for each.
- **Task 12 security review** (opus): approved. `confirmAndCommit` has exactly two callers (the
  reply flow and the keypad flow), both behind the same gate; the two holes the test author found
  are closed and proven. **Decision (coordinator; FOR BOBBY TO CHECK):** one of its minor findings
  is fixed now because it touches commit authority: a keypad entry that was over-long, or had
  other characters that were cleaned away ("a1"), could be read as "1" and commit. The rule
  becomes: only an entry that is exactly 1 or 2, optionally followed by #, acts; everything else
  is "other digits" and the read-back is repeated. Also, keypad "2" can no longer write a
  "declined" through the commit function; declining goes through one function only. Proofs frozen
  (`04ab6ae`, 47 red); implementer on the fix.
- **Task 13 tests, first pass:** the test author found a hole in a part of the plan that never
  had a plan review: details whose read-back lapsed were stored at once, and stayed stored when
  the same details were read back again and the caller said no. **Decision (coordinator; FOR
  BOBBY TO CHECK):** caller details are never stored in the middle of a call. When the system
  closes a details read-back mid-call, the owner's review task is raised at once (it says nothing
  is stored yet and the call record has the details), and whether to store them is decided once,
  when the call ends, by the caller's latest answer. Cost: if the process dies after a lapse and
  the call is never ended, the details are in the call record and the task, not on a contact.
- Recorded for later: a second brain process on the same database would close the first one's
  pending read-backs at start-up (one brain per database is the stated assumption); a card number
  typed across several keypad entries is not detected (wave 4).
- **Task 12 complete** (`32d3917`, `c74ce3c`, `e868521`, `04ab6ae`, `f21d96c`): re-review
  approved; the reviewer's 82 probes found no keypad entry other than exactly 1 or 2 (plus #)
  that commits or declines, in normal mode or at the model-call cap. Implementer's gate on the
  committed tree at `f21d96c`: `pnpm check` exit 0 with 3,265 tests; `pnpm sim:all` 62 passed.
- **Incident, no effect found:** a test author ran the formatter with `--write` on the whole
  repository once by mistake. Checked: no tracked file outside `tests/` differs from the commit,
  and the formatter reports nothing to fix in `src/`. Later dispatches say formatter commands
  must name their files.
- **Task 13 tests frozen** (`291da7f`): 57 proofs red, three new scenarios (65). Implementer
  dispatched.
- **Task 13 implementation** (`e12aae2`, one earlier test corrected in `e6ef9a0`): the coordinator
  ran the gate at `e12aae2`: `pnpm check` exit 0 with 3,326 tests in 190 files; `pnpm sim:all` 65
  passed. In security review, with an item-by-item check of everything earlier reviews parked
  here.
- Task 13b (the carried-in wave 1 items: truthful labels, the first input kept on a greeting
  failure, replayed and simulated calls in the caps) started: test author working.
- **Task 13 security review** (opus): the core holds (no end path commits; every pending action is
  closed on every end path; details stored once; rejected details never stored; the "never stored
  mid-call" decision judged sound). Not approved; four gaps, all ruled fixed now:
  1. A request replaced by another tool's proposal was lost when a later request was confirmed
     (the plan settled only the latest request of the call). Now each tool's latest request is
     looked at and one follow-up task names every unfinished one.
  2. Closing an action and raising its task were two steps; a crash between them left nothing for
     the owner and nothing for the restart to find. Now one transaction: either all of it happens
     or the action stays pending and is retried at the next start-up.
  3. An unconfirmed correction could overwrite a caller-confirmed phone extension or raw number
     (the one phone field with no "verified" marker). Now it is not written over existing data,
     and the task says some details were not stored.
  4. If two brain processes ever ran on one database, each periodic sweep would close the other's
     read-backs. Now the periodic sweep leaves alone any call with recent activity. One brain per
     database remains the stated assumption.
- **Task 13b tests, first pass:** the test author stopped on the simulated-calls part because a
  real call could claim to be the simulator and escape both call caps. **Decision (coordinator;
  FOR BOBBY TO CHECK):** that part is re-specified on an existing flag that no caller or transport
  can set. It also found that an emergency on a call captured during a database outage would be
  replayed as an ordinary callback: added to the task (the captured record carries an "urgent"
  mark and replay raises the urgent task).
- **Task 13 fix round 1** (`76c6bd4` tests, `00a329a` fix): re-review confirmed three of the four
  fixes with its probes re-run. Still open: the protection of a confirmed phone number did not
  hold for a returning caller (the code looked the contact up one way, the saving code another),
  so an unconfirmed correction still replaced a confirmed number while the owner's task said
  everything was stored. The test author's probe also confirmed an older problem this task had
  made easier to reach: storing an unconfirmed number could take that number away from another
  contact who had confirmed it.
- **Decision (coordinator; FOR BOBBY TO CHECK), fix round 2:** when a contact already has a
  confirmed number (or any raw number), no unconfirmed phone value is stored for them; and an
  unconfirmed number is never taken from another contact. Only a confirmed save can move a
  number. The unconfirmed value stays in the call record and the owner's review task says some
  details were not stored. Proofs frozen (`823a62c`, 7 red); implementer on the fix.
- **Task 13 complete** (`291da7f` … `567e25a`): approved after two fix rounds. The reviewer re-ran
  ten probes: a confirmed number is not overwritten for a same-call or a returning caller, and an
  unconfirmed number is not taken from another contact, while a confirmed save still moves a
  number as before. Implementer's gate on the committed tree at `567e25a`: `pnpm check` exit 0
  with 3,362 tests in 197 files; `pnpm sim:all` 65 passed. The real-PostgreSQL store-once proof
  was written and is BLOCKED (not run; no PostgreSQL here), like the other PostgreSQL proofs.
- Every lead-loss item that tasks 4 to 12 parked to task 13 is closed with a proof. What remains
  is recorded for `docs/limitations.md` (a call that is never ended after a mid-call close; a
  second brain process at start-up; a failure that repeats on every sweep).
- Task 13b: its proofs (63 tests, parts A to L) are being re-checked against the tree after task
  13 before they are frozen.
- **Task 13b tests frozen** (`34c1472`): 63 proofs for parts A to L. **Decisions (coordinator; FOR
  BOBBY TO CHECK):** simulated and seeded calls are kept out of the call caps by an existing flag
  that no caller or transport can set (not by the provider name, which a real call could fake);
  an emergency on a call captured during an outage is replayed as urgent; the emergency check
  runs before the database is touched in a turn; a caller who keys exactly the emergency number
  (9-1-1) into the call gets the emergency response.
- **Task 13b implementation** (`4f426e5`): the coordinator ran the gate there: `pnpm check` exit 0
  with 3,426 tests in 210 files; `pnpm sim:all` 65 passed. The implementer found two more paths
  where a caller's words were dropped before the emergency check (the turn after an outage seen
  by a "what was heard" report; an input arriving when a per-call limit is reached). Ruled fixed
  now: no caller input is ever dropped unscreened. In security review; the test author is writing
  the proofs for that rule.
- **Task 13b security review** (opus): parts A to L are implemented as briefed and the reordering
  that puts the emergency check first changes nothing when the database is up. Not approved;
  three items, all ruled fixed in the same fix round as "no caller input is dropped unscreened":
  1. With one id per captured call, the replay kept the first record written for a call, so a
     later record that held the emergency turn was dropped and the emergency was replayed as an
     ordinary callback. Now the fullest (last valid) record wins, and a call already imported is
     marked urgent when a later record says so.
  2. Caller words arriving while a transfer is pending, or just after the brain hung up, were
     dropped without the emergency check. Now screened like every other input.
  3. Older than this task: a card number spoken in two halves, the first on the exact turn the
     database went down, was kept whole in the captured record and, after replay, in the stored
     transcript. Now both halves are redacted everywhere.
- Also ruled in this round: a live call can never attach to a simulated or seeded call row; a
  replayed call ends at the time it was captured; a one- or two-digit entry in the emergency
  word list can never turn the "press 1" key into an emergency.
- **Task 13b fix round 1** (`c31ec3f` tests, `524c1f4` fix): the coordinator ran the gate at
  `524c1f4`: `pnpm check` exit 0 with 3,475 tests in 223 files; `pnpm sim:all` 65 passed. Back
  with the security reviewer for a scoped re-check.
- **Bobby's instruction (in chat): "push to github and merge now as usage is at 98%".**
  - Merged locally: `main` fast-forwarded from `e78e372` to `7c5a689`, the last commit whose gate
    the coordinator ran green (`pnpm check` exit 0 with 3,475 tests; `pnpm sim:all` 65 passed).
  - Not merged, on purpose: the newest commit on `k1/kernel` (`39785a4`) is a set of frozen
    proofs for task 13b's second fix round, 12 of them failing until the fix lands; the fix is
    half-written and uncommitted in the working tree.
  - Not pushed: this clone has no remote (by design until now). Waiting for Bobby to name the
    GitHub repository.
  - Wave 2 is NOT closed: the fresh-clone gate (task 14), the whole-wave review and the docs pass
    have not run. Nothing on `main` is verified beyond simulation.
- **Task 13b fix round 2** (`df69d1f`): the coordinator ran the gate there: `pnpm check` exit 0
  with 3,490 tests in 226 files; `pnpm sim:all` 65 passed. It has NOT had its scoped re-review.
- **Pushed on Bobby's word** (he named the repository "gandalf": his existing private repository,
  whose `main` was at `e78e372`): `main` fast-forwarded to `df69d1f` and pushed; `k1/kernel` pushed
  at the same commit. No force push. A remote named `origin` now exists in this clone.
- **State at the end of this session:** wave 2 tasks 1 to 13 are complete and reviewed; task 13b
  is implemented, gate-green and one re-review short of complete; the wave is not closed (no
  fresh-clone gate, no whole-wave review, no docs pass). Everything is "tested in simulation"
  only. The real-PostgreSQL proofs remain blocked and unexecuted.
- **Plan revision proposed after two outside reviews (Devin, Grok).** Bobby asked for their
  advice to be taken into the plan. Each claim was checked against the tree first (table in
  `docs/superpowers/plans/2026-11-13-k1-proof-first-revision.md`): true that there is no CI, no
  real model, no real PostgreSQL run and no real call; true that the status documents are stale;
  two of Devin's "known gaps" are already fixed in code. The revision changes the order (close
  wave 2, fix the documents, then a proof track before wave 3), freezes the wording lists and
  proposes a lighter loop for work outside authority, money, personal data and safety. Recorded
  as D-032, PROPOSED. Nothing in it is acted on until Bobby says yes; nothing was pushed.
- **Bobby approved the revised order and the lighter process ("Yes, both").** D-032 updated.
  Still open with him: a throwaway database password in a CI file, negotiation timing, PR 2.
  Started: the whole-wave triage review and the docs pass, alongside the re-review already
  running.
- **Task 13b complete** (`34c1472` … `df69d1f`): the last fix round is re-reviewed and approved.
  The reviewer could not build any sequence that deletes an unread captured record, imports a
  call twice or loses an urgent mark. Four small follow-ups are listed in the ledger; none loses
  a lead or an urgent mark. All of wave 2's tasks are now complete; the close is in progress.
- **Session end (usage limit).** A resume prompt with the current state, the approved plan and
  the open questions is in `docs/sessions/RESUME-PROMPT.md`. Three background agents (docs pass,
  whole-wave triage review, fresh-clone gate) were still running; their results are not recorded
  here. Commits after `35252fc` are local only.
- **Fresh-clone gate (independent runner, `df69d1f`):** `pnpm check` exit 0 with 3,490 tests in
  226 files; `pnpm sim:all` exit 0, 65 passed; `pnpm test:pg` exit 3, BLOCKED ("PG_TEST_ADMIN_URL
  is not set; no PostgreSQL server was given"), so the real-PostgreSQL proofs remain unexecuted.
  The guard files are unchanged. The coordinator checked the raw logs.
- **Docs pass done** (one writer; eight documentation files): the status documents now describe
  `main` (stale statements superseded, wave 2 limitations added, runbook lines for the two
  migrations and for replay), and the wave 2 rulings are in `knowledge/decisions.md` as D-033 to
  D-043, each marked for Bobby to check. The coordinator's check of this pass was a spot check
  only. Still running: the whole-wave triage review.
- **Whole-wave triage review done** (opus, read-only): wave 2 is fit to build on; no path commits
  without the caller agreeing to a read-back reported heard. Two fixes are required before any
  real caller and are not done yet: the owner's "a request did not go through" task can be
  overwritten by a later callback task (so the spoken promise of a follow-up loses its record),
  and a tool name invented by the model can be written verbatim into the audit log. Both are in
  the ledger and the resume prompt as the next work. Session ended here on the usage limit.
