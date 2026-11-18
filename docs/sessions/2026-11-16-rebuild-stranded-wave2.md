# Session 2026-11-16 (evening): rebuild the stranded wave 2 work on this computer

Coordinator: Claude Code (main loop, fable). Branch `k1/kernel`, starting at `8431cce` (clean, equal
to `origin/k1/kernel`). First computer (no `task/*` branches; PostgreSQL 17 under `var/pg17`).

## Bobby's instruction (typed in the session)

"resume and make the resonable decisions for your questions and just dont stop until youre done
and refined" and "do not ask me for further questions just take resonable measures to complete
the goal".

Read as: continue from `docs/sessions/RESUME-PROMPT.md`; where the record says "ask Bobby" for a
choice an agent may make, the coordinator decides, records the decision with its reason and marks
it for him to check. It is **not** read as lifting any hard gate: no deploy, no merge to `main`,
no force push, no vendor or paid account, no API key, no real call or message, no login creation,
no `.env*` file, no deletion of his data (CLAUDE.md invariants 8 and 12; D-047).

## Bearings (confirmed at start)

| Check | Command | Result |
|---|---|---|
| Git state | `git status --short`, `git rev-parse HEAD`, `git ls-remote --heads origin` | clean; `8431cce`; `origin/k1/kernel` is the same commit |
| The four task branches | `git ls-remote --heads origin` | still absent (`task/outage`, `task/model_edge`, `task/hanging`, `task/caps_boundaries` are not on the remote) |
| Last recorded gate | `tail -1 docs/status/gate_runs.jsonl` | `859df65`, passed, complete: 302 files, 5,511 tests, 65 fixtures, 46 PostgreSQL proofs |
| Kill switch | `ls ~/.claude/PAUSE` | absent |
| Shared handoff | `~/Documents/wiki/agent_os/handoff.md` | generated 2026-11-12; nothing newer for this project; weekly review W46 due (told on 2026-11-15) |

## Decision at the start: the limit on the absent branches is brought forward (D-053)

The council's limit was 2026-11-18 (D-050): until then, new files only. Today nearly everything
left waits for the files those branches change. Bobby's instruction above hands the open question
to the coordinator. Ruling: rebuild here now, test first, in the council's order. Recorded as
D-053 with what happens if the branches arrive later.

## Loop check (rulebook principle 17)

Each lane is a bounded loop with an executable check (the lane's tests, then `pnpm ci:local`),
checkable units (one finding, one test), a cheap rollback (a worktree branch that is merged only
when approved) and stops enforced by the coordinator: at most two fix rounds for two-role lanes;
three rounds for three-role lanes; what is left becomes a listed follow-up. No agent judges its
own output: reviews are by an agent that wrote none of the code.

## Lanes (each in its own git worktree under the git-ignored `var/wt/`, local branches only)

| Lane | Branch | Scope | Roles (all opus) |
|---|---|---|---|
| A model edge | `rebuild/model-edge` | CORE-1, CORE-2, F2-R2, thinking and effort, `max_tokens`, stop reasons, strict tools, the judge | implementer writes tests first; one reviewer |
| B database edge | `rebuild/db-edge` | CORE-9 / SEC-1 with D-031's rulings | implementer writes tests first; one reviewer |
| C boundaries, then caps | `rebuild/boundaries` | SEC-8 and the boundary rules for `src/evals` and `src/domain/automations`; then SEC-2, SEC-3 and D-030's runtime control | checker: two roles; caps and runtime control: three roles |
| D call path | `rebuild/callpath` | task 13c (R13B-1 to R13B-9, D-024) with F1; then task 15 (W2-1 to W2-4, D-027) | three roles: test author, implementer, security reviewer |

Safety rules in every brief (from the two incidents of 2026-11-16): work only inside the lane's
worktree; scratch work is real copies outside any checkout, never symlinks; destructive commands
use absolute paths and a guarded `cd`; no `rm -rf` on a relative path; no git state change by an
agent; no `.env*` file opened; no credential read, created or typed; no network call to a model
provider.

## Log

- **Baseline gate before any change** (`pnpm ci:local` at `5b5e3d2`, the docs commit that opened
  this log and D-053; PostgreSQL cluster started first): exit 0. Gate 302 files, 5,511 tests, 65
  fixtures; secret scan 224 commits, no leaks; audit passed; 9 files, 46 PostgreSQL proofs. Not
  recorded in `gate_runs.jsonl` (run without `--record`).
- Four worktrees created under `var/wt/` (git-ignored), dependencies installed offline from the
  store (exit 0 each); lint, typecheck, the boundary check and the model contract tests ran
  clean inside one of them, so a lane can verify itself without touching the main tree.
- The provider's current API reference was loaded before the model-edge brief was written (the
  `claude-api` skill), as the resume prompt requires. What it changes against the code: no
  sampling parameter on any model; thinking cannot be switched off on the current Opus and
  Sonnet and counts toward `max_tokens`; forced tool choice and assistant prefill are refused;
  thinking blocks are tied to the conversation, so a kernel that rewrites history needs a
  deliberate arrangement; a refusal is a stop reason with a category.
- Dispatched in parallel, all opus, one per lane: A implementer (requirements ME-1 to ME-12),
  B implementer (DB-1 to DB-11), C implementer (BC-1 to BC-10), D test author (OP-1 to OP-11,
  which folds finding F1 into task 13c because both change the same four writers).
- **Lane D, failing proofs frozen** (`f60202d` on `rebuild/callpath`): 53 tests for task 13c and
  F1 (52 embedded, one on real PostgreSQL); 38 fail for the reason each names, 15 are labelled
  regression pins. Coordinator's check before the commit: 13 new files under `tests/` only, no
  change under `src/`, no `.only` or `.skip`. The author's record, with every ambiguity it
  resolved, is `stages/04_failing_proof/output/2026-11-16-w2-13r-outage-proofs.md`. All thirteen
  resolutions are accepted (FOR BOBBY TO CHECK); the HTTP half of "input after the end" is carried
  to task 15. A different agent (opus) is implementing; it may not touch any test.
- **Lane E added** (`rebuild/caps`, its own worktree): call caps and the run-time control for the
  two worlds (SEC-2, SEC-3, D-030), three roles. It was first planned to follow the boundary
  checker in lane C; a separate worktree lets its test author start now.
- **Lane A implemented** (`486a911` on `rebuild/model-edge`; not reviewed yet): ME-1 to ME-12,
  161 new tests in six files, three existing assertions rewritten (each pinned a field D-025 or
  the new `max_tokens` rule supersedes). The implementer's record, with eleven decisions, what
  rests on the reference alone, and seven things it found outside its scope:
  `stages/05_implement/output/2026-11-16-model-edge.md`. Coordinator's check before the commit:
  the removed test lines are only the superseded ones; no `.only` or `.skip`.
  Ruling handed to the reviewer: a stop reason is clean only if the request could legitimately
  produce it, so `stop_sequence` counts for the reply judge only if the judge sends stop
  sequences. `src/adapters/llm/anthropic.ts` is 861 lines; the review is asked where to split it.
  An independent reviewer (opus) is working in its own copy.
- **Lane C implemented** (`6431231` on `rebuild/boundaries`; not reviewed yet): BC-1 to BC-10.
  The checker is now an entry point plus eleven files under `scripts/import_boundaries/`; 207 new
  tests; one existing assertion rewritten (the output format, which D-030 changes); the real tree
  is clean in about 1.4 s. The implementer kept a lexer because TypeScript 7 ships no stable
  parsing API. One named exception loosens a rule (`src/adapters/eval_models/*` imports
  `src/evals/ports.ts`); the reviewer is asked whether it is acceptable. `README.md` still
  describes the old check. An independent reviewer (opus) has a deliberately narrow brief: the
  static analysis only, with inert text fixtures.
- **Lane B implemented** (`a75008e` on `rebuild/db-edge`; not reviewed yet): DB-1 to DB-11, 99
  tests and 13 proofs on real PostgreSQL (the lane's `pnpm test:pg`: 10 files, 59 proofs); no
  existing test changed. Defaults chosen for a live call: connect 2 s, statement 3 s, read
  deadline 4 s, idle in transaction 5 s, maintenance 300 s. The implementer reported three things
  it left undone or outside its scope, all handed to the reviewer as explicit questions:
  `src/cli/open_database.ts` does not pass the limits or the logger (the client reads the
  environment itself); `/readyz` does not consult the new health; drizzle's own error message
  carries the SQL text and its parameters for every failed query, so any log line that prints
  such a message can leak customer data.
- **Lane A reviewed: APPROVED WITH FIXES** (`stages/07_review/output/2026-11-16-model-edge-review.md`).
  The request shape matches the reference for the three current models; nothing Critical or
  High; five Medium (the judge treating a stop reason it cannot produce as clean; a duplicated
  tool block delivered twice; a thinking-only answer leaving the caller in silence; the model
  being sent, as its own, words the caller never heard; spend estimates that are not an upper
  bound when fallbacks run) and six Low. Coordinator's rulings are in the record; the one that
  is a design choice: the history's rule stands, so a message whose spoken text differs from
  what the model wrote is sent back as spoken and its reasoning is dropped from there on.
  Fix round 1 (of at most two) sent to the same implementer, tests first, adopting the
  reviewer's probes inverted.
- **Lane E, proofs written, not frozen yet:** 84 tests for the call caps and the run-time control
  (71 failing, 13 pins); 13 deliberately wrong versions each caught; a reference implementation
  outside the repository passes all of them. The author found a real fail-open on the way: a
  configuration handed in without the schema drops the daily caps silently (the comparison is
  against `undefined`).
  **Ruling, a correction of the coordinator's own brief:** the brief asked that the run-time
  control refuse a registry holding any tool that is not in the public list. That is stricter
  than D-030, and the author showed it breaks 15 existing tests in six files that hand the call
  session a public-scoped registry with test tools. Withdrawn: the control checks that the
  registry is genuine (not an imitation, a subclass or a swapped prototype), that its scope is a
  known, unchangeable `public`, and that every tool in it declares scope `public`; the import
  check keeps owner code out of every public root. A production flag that lets tests through
  would have been the hole the control exists to close.
  Also ruled: a failed cap check raises no owner task; a simulated call never alerts the owner;
  the one existing assertion that lists every limit is updated by the test author for the new
  key; "exactly one alert task" gets a proof on real PostgreSQL. Sent back to the author.
- **Lane D implemented** (`6f02b37` on `rebuild/callpath`; not reviewed yet): all 53 frozen
  tests pass (the 38 that were red, the 15 pins, the PostgreSQL proof among them). Coordinator's
  check: `git diff f60202d 6f02b37 -- tests` is empty; every changed or new file is under
  `src/` (14 modified, 10 new); no migration. Design in one line: a spool record is "applied" by
  the digest of its content, not by its id; a rewrite takes a lock that is broken only for a
  provably dead holder and keeps the old file linked across the rename; each record is applied
  in one transaction under an advisory lock. The implementer's own list of eleven weaknesses
  went to the security reviewer (opus, its own copy, real PostgreSQL) as places to start.
- **Task 15 (the end of a call), proofs being written** in the same lane on top of `6f02b37` by a
  new test author (EC-1 to EC-9: D-027, W2-1 to W2-4, and the HTTP half of "input after the end"
  carried from task 13c). Ruling given for the HTTP half: an ended call stays reachable for late
  input for a bounded grace period by the injected clock; after it late input is refused with a
  clear status and a countable logged event.
- **Lane E, proofs frozen** (`4512b43` on `rebuild/caps`): 85 tests (70 failing, 15 pins; one on
  real PostgreSQL), and one existing assertion extended for the new limit. Record:
  `stages/04_failing_proof/output/2026-11-16-w2-r3-caps-and-scope-proofs.md`. A different agent
  (opus) is implementing; it is told to keep its edits in `call_session.ts` and the brain app
  to a call into its own new file, because two other lanes change those files.
- **Lane C reviewed: NOT APPROVED** (`stages/07_review/output/2026-11-16-boundary-check-review.md`).
  Everything from SEC-8 and all but one item of the earlier review are closed and 49 of 60
  mutations are caught, but the hand-written lexer still guesses wrong in four places whether a
  `/` starts a regular expression, and where it does an import disappears: two planted files
  passed biome, `tsc` and the boundary check while importing owner code from the receptionist.
  **Ruling on the reader (a change of design, not a patch):** this is the third hand-written
  reader to fail on the same class. From now the imports of a file are read by the parser that
  runs the code (esbuild, the version `tsx` uses, declared as a development dependency; already
  in the lockfile and the store, nothing downloaded), the lexer stays as a second independent
  reader, and the rules apply to the union of the two. Eleven smaller findings are ruled in the
  record (an allow-list of packages per layer instead of a deny-list; invariant 1 stated as "no
  file's import closure holds both worlds"; development dependencies not importable from
  `src/`). Fix round 1 (of at most two) sent to the same implementer.
- **Lane C, the fix round stopped at its first step and was re-ruled.** Declaring esbuild as a
  development dependency failed offline (`pnpm install --offline`: no matching version for
  `vite@8.3.8`; esbuild is a peer of vite, so declaring it makes pnpm resolve vite's peers again
  and this computer's cached registry metadata is older than the lockfile). The implementer
  stopped as briefed, restored `package.json`, and showed the lockfile byte-identical. Ruling:
  the checker loads esbuild from `tsx`'s own dependency tree without declaring it, checks its
  version against what the lockfile pins for `tsx`, and fails closed if it cannot. That is the
  parser that runs the code by construction, and it needs no change to `package.json` or the
  lockfile and no network. The round continues.
- **Lane B reviewed: APPROVED WITH FIXES** (`stages/07_review/output/2026-11-16-db-edge-review.md`).
  The reviewer could not hang, crash or corrupt the turn path (fake servers and real PostgreSQL;
  29 mutations). Two Medium: a failed query's parameters reach stderr in full through the
  commands that re-throw (a customer's phone number in a duplicate-key error, for example); a
  COMMIT whose reply is lost is reported as an outage although it committed. Rulings in the
  record: driver errors are cleaned at the client's boundary and every command prints an error
  through one helper (class and code only); a lock timeout below the statement timeout, with
  lock and statement timeouts staying on the outage path for the caller but no longer marking
  the database unhealthy; a batch profile for the offline commands; the lost-reply case gets a
  limitations row and its replay proof goes to the call-path lane. Fix round 1 (of at most two)
  sent to the same implementer.
- **Sweep list for after the merges** (small items found outside every lane's scope):
  `src/tools/registry.ts` still coerces a tool name with `String(name)` (F2-R2);
  `src/receptionist/fallback_flow.ts` does not put the unusable-response reason into the audit
  row; `src/receptionist/confirmation_flow.ts:150-161` can leave the history ending with an
  assistant message (MR-14); the model timeouts in `src/config/env.ts` are parsed with coercion
  (RE-2, D-031); booking does not answer lock contention by re-checking slots; the simulator's
  database template hands out raw embedded handles; `README.md` describes the old boundary
  check; five scratch databases named `dbedge_*` left on the local test cluster.
- **Lane E implemented** (`2184627` on `rebuild/caps`; not reviewed yet): all 85 frozen tests
  pass, the PostgreSQL race proof among them; `git diff 4512b43 2184627 -- tests` is empty; no
  migration. Edits in the two shared files are six lines in `call_session.ts` and eight in the
  brain app. The implementer confirmed the advisory lock is load-bearing (without it the
  PostgreSQL proof wrote five tasks where one is required) and listed seven weaknesses, which
  went to the security reviewer (opus) as places to start, with one explicit task: prove the
  alert path with the runtime database role's privileges, not the owner role's.
- **Lane A, fix round 1 done** (`3a83231` on `rebuild/model-edge`; in scoped re-review by the
  same reviewer): every finding MR-1 to MR-13 has a test that failed first (48 new tests failing
  before the fixes); the adapter is split into four files of 77 to 347 lines; six existing
  assertions rewritten as superseded by the rulings. Decisions for Bobby to check: the reasoning
  allowance by effort (4,096 at low; 16,000 at medium and high; 64,000 above, which the reply
  check refuses); five current models in the capability table with their fallback chains; three
  fallback-target prices added to `evals/model_prices.yaml` from the reference so a fallback
  attempt is never priced at zero. The implementer's lane-local run: lint, typecheck and
  boundaries exit 0; 151 files, 1,596 tests.
- **Lane D security review: NOT APPROVED** (`stages/07_review/output/2026-11-16-w2-13r-outage-review.md`).
  Most of D-024 holds, also on real PostgreSQL (five concurrent replays: one import per record,
  each turn once), and the tests were not touched. Four High: card digits kept as the callback
  phone after the fallback's bounded close (OR-1); the model's read-back of half a split card
  kept in the transcript and the spool (OR-2); an urgent record stranded for good in a held file
  when a crashed rewrite's lock cannot be proven dead, which is always so for a command running
  as pid 1 in a container (OR-3); a failed spool write at the end of a call losing the whole
  call through HTTP (OR-4). One Medium that undoes an erasure (OR-5).
  Rulings are in the record. Round 2 (three roles): the first test author pins OR-1 to OR-7,
  four surviving mutations, and the lost-commit-reply case from the database review (OP-12 to
  OP-19); OR-4 goes to the end-of-call proofs (EC-8) with the ruling that the capture outlives
  `end()` until a write lands. The lock is made safe in the cautious direction: a holder is
  broken only when it is provably dead (same host, same pid-namespace identity, process gone).
- **Task 15 (the end of a call), first draft of the proofs:** 40 tests in nine files (19 failing,
  21 pins and self-checks of a small checker that compares an owner task's text with the stored
  rows). The author chose for the grace period `limits.late_input_grace_ms`, default 60 s by the
  injected clock: inside it late input is answered 202 and kept; after it 410 with a logged,
  countable event; an unknown call id stays 404. It listed five existing assertions that
  contradict the rulings. Coordinator's rulings, sent back before the freeze: three of them are
  superseded and are edited by the test author (late input after `/end` is no longer 404; an
  input waiting behind a report at `/end` is kept, not dropped; a review task that a later
  confirmation made untrue is corrected); one stands, so words from a turn that returns after
  the end are stored with a kind other than speech, not as "interrupted"; a booking slot's time
  may appear in an owner task, caller names and purposes may not; the same lost-slot rule is
  pinned for a moved appointment; OR-4 is added to EC-8.
- **Lane E security review: NOT APPROVED** (`stages/07_review/output/2026-11-16-w2-r3-caps-and-scope-review.md`).
  A counting race older than this change, which D-030 now makes a broken promise: a call counts
  only rows that started no later than itself, so two calls whose rows land out of order both
  miss each other. On real PostgreSQL as the runtime role, 30 concurrent greetings with a limit
  of 3 gave 4 or 5 model-path calls in 3 of 40 rounds. A clock stepping back does the same. One
  Medium: every capped call waited, with no bound, on the alert's advisory lock before its
  greeting. Rulings: count every stored row of the bucket in the window whatever its start time
  (a burst may then be capped slightly early, which fails closed); the alert takes its lock
  without waiting and never delays the greeting; one rule decides a row's bucket. Registered,
  not fixed: three ways to make a genuine registry behave as another one, each needing code
  already running in the brain's process. The runtime role's right to take the lock is now
  proven. Round 2 proofs (CAP-7 to CAP-11) are with the test author.
- **Lane A re-reviewed: APPROVED WITH FIXES, everything earlier CLOSED** (appended to the lane's
  review record). One new Low (the spend meter charges a fallback-served response by the chain's
  list, not by the model that actually served it) and one Info settled in code (an effort that
  needs 64,000 reasoning tokens inside an 8-second deadline is refused at configuration load).
  Fix round 2, the last for this lane, sent; the coordinator checks it by running its tests.
- **Task 15, proofs frozen** (`0bfd918` on `rebuild/callpath`): 47 tests (25 failing, 22 pins),
  four existing assertions superseded and edited by the test author. Record with the grace-period
  rule and the choices for a capture that outlives a failed spool write:
  `stages/04_failing_proof/output/2026-11-16-w2-15r-end-of-call-proofs.md`. The implementation
  waits for the outage path's round 2 proofs, because both change the end of the call and the
  spool write; one implementer will take both sets.
- **Lane C, fix round 1 done** (`918da1d` on `rebuild/boundaries`; in scoped re-review by the same
  reviewer): imports are read by `tsx`'s own esbuild (version checked against the lockfile; seven
  fail-closed cases; `package.json` and the lockfile unchanged) with the lexer as a second
  reader; 28 rules in the table, six of them new; an allow-list of packages per layer derived
  from the real tree; 97 new tests, 500 in `tests/security`; fourteen existing assertions
  rewritten for the new rules and output; the real tree clean in about 1 s (0.8 s before).
  To watch at the merge: the allow-list was derived from this lane's base, and the other lanes
  add files and imports, so `pnpm boundaries` on the merged tree decides.
- **Lane D, round 2 proofs frozen** (`7c814b5`): 34 tests (16 failing, 17 pins, one Linux-only),
  appended to the lane's proofs record. One implementer (the one who built the outage path) now
  takes both frozen sets together: OP-12 to OP-19 and EC-1 to EC-9.
- **Lane B, fix round 1 done** (`efde6a8` on `rebuild/db-edge`; in scoped re-review by the same
  reviewer): driver errors are rebuilt at the client's boundary with a fixed message and five
  safe fields; on a failed query drizzle's parameter array is overwritten in place before
  drizzle builds its own error, so no value is left in it (the SQL text stays; it is
  parameterised); every command prints a failure as one line (class and code) and exits 1;
  `DATABASE_LOCK_TIMEOUT_MS` (default 1 s) below the statement timeout; a batch profile for the
  offline commands; the client split into eight files. Lane-local evidence: 115 integration
  files with 1,284 tests, 65 fixtures, 11 PostgreSQL files with 63 proofs, lint, typecheck and
  boundaries exit 0. Questions put to the reviewer: whether the in-place redaction can corrupt a
  transaction that continues after a caught error; whether a 1 s lock wait sends callers to the
  fallback on a healthy but busy system; whether a truly stuck database can now report healthy.
- **Lane A: APPROVED after two fix rounds** (`5115e20` on `rebuild/model-edge`). Round 2 fixed
  MR2-1 and settled the effort-against-timeout item. There is no third review (two-role lane);
  the coordinator checked it: in the lane, `pnpm lint`, `pnpm typecheck` and `pnpm boundaries`
  exit 0; the contract, evals and config suites and the lane's receptionist tests pass (44
  files, 785 tests); and the reviewer's own probe for MR2-1, copied in, run and removed again,
  now fails where it used to pass (the defect is gone). Five of the lane's own round-1
  assertions were updated for the round-2 rules (a served model is now named). Layer claimed:
  implemented and tested against a local fake of the provider. Never run against the real API.
- **The gate refused the first merge.** Lane A was merged into `k1/kernel` locally (`a1c1743`) and
  `pnpm ci:local --record` on that clean tree exited 1: secret scan (238 commits, no leaks),
  audit and the 46 PostgreSQL proofs passed; `pnpm check` failed with 4 tests in one file
  (`tests/e2e/fixtures.test.ts`: `declined_then_hangup`, `heard_read_back_keypad`,
  `model_spoke_after_read_back`, `voice_yes_then_keypad_one`), 5,792 others passing. The failed
  line is kept in `docs/status/gate_runs.jsonl`. **Nothing was pushed.**
  Cause on the coordinator's side: the lane's list of final commands, and the reviewer's, did
  not include `tests/e2e` or `pnpm sim:all`, so "approved" was claimed for a lane that had never
  run the conversation fixtures. Corrected: every lane's final commands now include both, and a
  lane is not called approved before the full gate has run on it. The earlier entry "Lane A:
  APPROVED" is withdrawn until this is fixed.
  Likely cause in the code, to be verified by the implementer: the new rule that an empty model
  reply is unusable (MR-3) retries a round in which saying nothing is legitimate because code
  has already spoken in the turn. Sent back with the fixtures frozen: no fixture or existing
  test may be edited to fit.
- **Lane E, round 2 proofs frozen** on `rebuild/caps` (26 tests, 11 of them on real PostgreSQL as
  the runtime role; appended to the lane's proofs record). The skewed-start rounds exceed a limit
  of 3 in 30 of 30 rounds against today's code (5 to 16 model-path calls). Round 2 sent to the
  implementer.
- **Lane C re-reviewed: NOT APPROVED** (appended to the lane's review record). Everything from
  round 0 is CLOSED and no fixture found an import that neither reader saw. Two High remain, both
  about constructs that load code without an import statement, which only the lexer reads: a
  narrow misreading (`of++ /`) hides them, and when the lexer refuses a file the fallback catches
  only call and dot forms. One Medium: the one-world rule is silent on import cycles.
  **Second ruling on the reader:** the same remedy as for imports. Inside the public closure,
  code-loading words are also looked for in esbuild's own printed output of each file (types and
  comments gone) by plain patterns that need no lexing, and the findings are the union with the
  lexer's. Ruled as intended: owner files may import public code (invariant 1 forbids the other
  direction); a type-only import from a development dependency is allowed. Fix round 2, the last
  for this lane, sent; a final scoped check follows.
- **Lane A, the fixture regression fixed** (`513e11e`, merged as `f73cf15`). Root cause, found by
  running each fixture: the new empty-reply rule ignored that code may already have handled the
  caller's input before the model ran, so the empty round was retried, which used one more model
  step than the conversation has. Rule now: an empty model round is unusable only when the model
  is the only responder to the caller's own words and nothing has been said in the turn. No
  fixture, runner or earlier test was edited. Lane evidence: `tests/e2e` 66 tests, `pnpm sim:all`
  65 fixtures, lint, typecheck, boundaries exit 0, and the whole `pnpm check` exit 0 (320 files,
  5,802 tests).
  **Ruling, with a registered limit.** In two of the four fixtures the whole turn ends with
  nothing said to the caller (a "No." to a read-back that code closes as declined; a key press
  when nothing is awaited). That is what the code did before this lane and what the frozen
  fixtures script, so it is accepted here. It is not good enough for a live call (a real model
  that returns only reasoning after a decline would leave the caller in silence), so it is
  registered as a limit and put on the sweep list: after code has handled an input, if neither
  code nor the model says anything, code says a fixed line. That changes two fixtures and so
  needs a test author's proofs first.
- **Recorded run, clean tree at `9f44e06` (lane A merged with its fixture fix): exit 0, passed,
  complete.** Gate 320 files, 5,802 tests, 65 fixtures; secret scan 242 commits, no leaks; audit
  passed; 9 files, 46 PostgreSQL proofs. Lane A is APPROVED on that evidence (review: approved
  with fixes, every finding closed; the gate green on the merged tree). Layer claimed: tested in
  simulation against a local fake of the provider; never run against the real API.
- **Pushed.** `k1/kernel` fast-forwarded on the remote from `8431cce` to `3d6b666` (the model edge,
  the records, the gate lines) under the standing word of D-047, after the recorded green run.
  `pnpm eval:callers --live --dry-run` still prints BLOCKED and exits 1 (no provider or model is
  configured); a real run needs a key only Bobby can create.
- **Lane E, round 2 implemented** (`73718af` on `rebuild/caps`; in scoped security re-review):
  all 111 frozen tests of both rounds pass, `pnpm test:pg` three times (12 files, 58 proofs each),
  no test changed. The count has no upper bound on start time; the stored caller ID decides the
  bucket; the alert takes its lock without waiting and is awaited at the end of the call with a
  bound. Question put to the reviewer because another lane requires `/end` to stay prompt: can a
  stuck alert delay the end of a call.
- **Lane C, fix round 2: the new scan found 13 hits in the real tree, reported, not loosened.**
  The implementer did the work of the second ruling (the scan of esbuild's printed output, the
  lexer fix, the one-world rule on strongly connected components, 169 new tests, 15 of 15 new
  mutations caught) and stopped at the real tree as briefed. Coordinator's rulings on the hits:
  1. Ten are `error.constructor.name` (the class name of an error for a log line): a narrow
     exemption for exactly `.constructor.name`; every other `constructor` in the same expression
     is still a finding.
  2. Two are an option named `require` (`loadEnv(env, { require: [...] })`): no exemption, because
     `{ require: load } = module` is the very form the rule exists for and text cannot tell them
     apart. The option is renamed in `src/` by a separate task on the kernel branch (sweep list).
  3. Two are the command's own name in message text (`eval:live:`): no text exemption. Checked
     before ruling: a nested conditional prints as `a?b?eval:live:z` and passes the function
     itself, and `const{eval:live}=globalThis` binds it. Instead a table of named exceptions
     (file, word, reason) under which the printed scan is skipped for that word in that file only
     if the lexer read the file with certainty; pinned exactly by a test; a stale entry fails the
     check; never for a file of the receptionist, the public tools or the brain app.
  The implementer also runs the checker read-only against the kernel branch as merged, because
  the allow-list was derived before the model edge landed.
- **Lane D, round 2 and task 15 implemented** (`6c023cb` on `rebuild/callpath`; not reviewed yet):
  both frozen sets and round 1 pass except four tests that the newer rulings contradict; no test
  file was touched (`git diff 7c814b5 --stat -- tests` empty); 27 files changed and 11 new under
  `src/`; no migration; lint, typecheck, boundaries and 65 fixtures pass in the lane; 47
  PostgreSQL proofs. Design points: spool records carry an attempt number and a newer attempt
  supersedes older ones; replay reads held tails read-only; an erased call receives nothing; the
  lock records a pid-namespace identity; late input and capture retries ride the brain's
  existing tick with no timers, with at most 500 ended sessions kept.
  **Rulings on the four contradicted tests** (edited by the lane's test author, not the
  implementer): an existing test that an ended call's proposed row is never touched is
  superseded by EC-4; a held-out regression test that input after `/end` is refused with a 4xx
  is superseded by EC-8 (202, kept, no turn runs); two of the author's own round 1 tests propose
  on a call the replay had already closed, which EC-3 now refuses: no carve-out in production
  code; the tests are rebuilt on a sequence that can really happen.
- **Lane D, the three superseded tests edited** by the test author (`d03d8bf`); with them the
  author's run passes: 29 `w2_*` files (131 tests, one Linux-only skipped), the services,
  regression and HTTP suites (90 files, 865 tests), 47 PostgreSQL proofs. One order of the
  callback-task proof was dropped with a comment naming the ruling: "the replay writer first,
  then the follow-up" cannot happen, because replay ends the call it imports and a follow-up is
  only written on a live call. The lane's whole gate is being run by the coordinator, and the
  security reviewer has both parts (round 2 of the outage path; the end of a call, which it has
  not seen before).
- **Lane C, fix round 2 committed** (`03604d5`): with the three rulings applied, the lane's own
  tree and the kernel branch as merged both show exactly the two known `require` lines and
  nothing else (no allow-list edit was needed for the model edge's imports). Nine more
  mutations of the new logic all caught. The final scoped check is with the reviewer.
- **Lane B re-reviewed: APPROVED WITH FIXES, nothing above Low** (appended to its review record).
  The reviewer's own scanner found no planted value in fifteen kinds of failed query; the
  in-place redaction is safe on every path found; the lock timeout stays 1 s. Fix round 2, the
  last, sent after the lane was brought up to date with the kernel branch (`ff57ec9`, an
  automatic merge). It also takes two items because it already edits the same files: the option
  named `require` is renamed `required` (the boundary check's ruling 2), and the model timeouts
  get the strict parser (RE-2). `lockCall` moves to `for no key update` with a PostgreSQL proof.
  The separate sweep worktree made for the rename was removed unused.
- **Lane E re-reviewed: NOT APPROVED** (appended to its review record). CR-1 to CR-4 are closed
  (300 concurrent rounds on real PostgreSQL never over the limit). New High: the alert armed an
  idle-in-transaction limit, and a connection the server ends raises an error nobody listens for,
  which exits the brain. The reviewer showed the same crash for any transaction whose backend is
  killed, older than this lane; the database-edge lane closes that class. Rulings: the alert sets
  no limits of its own and is rebuilt on the bounded client; `end()` no longer waits on the alert
  (alerts in flight are drained with a bound when the app closes), which keeps `/end` prompt as
  task 15 requires; a forward clock jump over-capping callers is registered with a runbook step,
  not fixed. The lane waits for lane B to merge.
- **Lane D, the coordinator's own run of the whole gate inside the lane** (at `d03d8bf`, before
  the kernel branch is merged in): `pnpm check` exit 0 (331 files, 5,642 tests, 1 skipped: the
  Linux-only lock proof); `pnpm test:pg` 10 files, 47 proofs. This is the lane's tree on the old
  base, not the merged tree; the security re-review is still running.
- **Lane C, final scoped check: NOT APPROVED on two narrow High findings** (appended to its
  record); everything from round 2 is closed and the named exceptions hold. BR3-1: in a CommonJS
  file `require` can be reached as `arguments[1]`. BR3-2: `binding` counted only in a file that
  names `process`. **Ruling for BR3-1, at the root:** under `src/` the only source extension
  allowed is `.ts` (the kernel branch has 261 `.ts`, 7 `.json`, 6 `.sql` files there), so
  CommonJS and JSX files are refused outright and their special cases stop mattering. This was
  the third review of the lane; there is no fourth. A last small round fixes the table, and the
  coordinator runs the reviewer's two fixtures against it. The reviewer's precise statement of
  what a static check cannot see goes into `docs/limitations.md`.
- **Lane B, fix round 2 done and merged locally** (`f506713`, merge `9df62d4`). Every item has a
  test that failed first; three existing assertions updated (the renamed option; a programming
  error's frames; the call-row lock's spelling). In the lane, on top of the kernel branch with
  the model edge: `pnpm check` exit 0 (337 files, 5,964 tests), `pnpm sim:all` 65 fixtures,
  `tests/e2e` 66 tests, `pnpm test:pg` 12 files and 65 proofs, lint, typecheck, boundaries 0.
  Decisions for Bobby to check: ranges for the model and evaluation timeouts (defaults
  unchanged); an identifier kept on a cleaned error only if it is an ordinary SQL identifier of
  at most 63 characters; a programming error prints up to 12 location-only frames. Not proven:
  the real brain and admin servers were not started (that needs a key and the login file, which
  only Bobby creates). No third review (two-role lane); the recorded gate on the merged tree
  decides.
- **Recorded run, clean tree at `fc5c202` (lanes A and B merged): exit 0, passed, complete.** Gate
  337 files, 5,964 tests, 65 fixtures; secret scan 250 commits, no leaks; audit passed; 12 files,
  65 PostgreSQL proofs. Lane B is APPROVED on that evidence (review: approved with fixes, every
  finding ruled "fix" closed; the gate green on the merged tree). CORE-9 / SEC-1 are closed in
  the code: tested in simulation and on a local PostgreSQL 17 server; never on a deployed one.
- **Pushed.** `k1/kernel` fast-forwarded on the remote to `36ef825` (lanes A and B, the records,
  the gate lines) after the recorded green run.
- **Lane E brought up to date** with the kernel branch (`07edfa1`, an automatic merge) and its
  round 3 proofs requested from the test author: the alert on the bounded client with no limits
  of its own and no crash when the server ends its connection (CAP-12); `end()` never waiting on
  an alert, with alerts in flight drained at app close (CAP-13); pins for the two accepted
  limits (CAP-14). The author may re-point its own frozen tests at the drain where they waited
  on `end()`.
- **Lane C, last round done** (`7302731` on `rebuild/boundaries`): BR3-1 to BR3-6 and the three
  test gaps, 60 new tests, 17 more mutations all caught; 755 tests in `tests/security` pass in
  the lane with one expected failure (the real-tree test, on the two `require` lines of the
  lane's old base). Run read-only against the kernel branch as pushed (`36ef825`) the checker
  shows something else: the `require` lines are gone (lane B renamed the option), and two new
  lines from lane B's merged code are refused: `src/db/classify.ts:101` calls a value's
  constructor to rebuild a cleaned error, and `src/db/errors.ts:106` reads
  `.constructor?.name`. The first is exactly what the rule forbids; the second is not the exact
  exempt text. Ruling: both are rewritten in `src/` (no new exemption), by lane B's implementer,
  who checks the result with the new checker run read-only against its worktree. The new checker
  thus found a real instance of the pattern it exists for in code written the same day.
- **Lane B follow-up for the boundary check** (`f9c3690`, merged locally as `0732f92`, not pushed
  yet): the cleaned driver error is now built from classes each client names itself, with only
  the built-in Error running, and the class name is read behind a guard; the file no longer
  contains the word `constructor`. The new checker, run read-only against that worktree: two
  violations before, `import boundaries: ok` after. 21 new tests. Its whole `pnpm check` failed
  twice under a load average of about 60, in model-contract and evaluation tests only (one
  wall-clock assertion in the first run; five 90 s timeouts and another wall-clock assertion in
  the second); those files pass when re-run alone (77 of 77). **No clean whole-gate pass exists
  at this tip yet**; the recorded run waits for a quieter machine.
- **Coordinator's own run of the reviewer's last two bypass fixtures** against the final checker
  (`7302731`), in a scratch project: the CommonJS `arguments[1]` file is refused by the layout
  rule; the re-exported `process` and `.binding` in a second file is refused by the word scan.
- **The boundary lane brought up to date** with the kernel branch (an automatic merge); on that
  merged tree the new checker prints `import boundaries: ok`, lint and typecheck exit 0, and
  `tests/security` passes 755 of 756: the one failure is a wall-clock assertion ("a 3000-file
  chain is checked in a few seconds") at a load average above 80.
- **Load-proofing, two small tasks:** a test that can fail from machine load alone is a defect.
  The boundary lane's implementer replaces its wall-clock assertion with a deterministic count
  of work; the model-edge implementer replaces three in the model contract tests with ordering
  by explicit gates and looks at why three evaluation tests reach the 90 s limit under load.
- **Lane D security re-review: NOT APPROVED on one finding** (appended to its review record).
  Task 15 has no High: on real PostgreSQL no proposal stayed pending, nothing committed after
  the end (330 races), nothing was spoken after `/end`. Round 1's findings are closed. ER-2 (High
  by the rule that any loss of a caller's words is High): once the comparison budget is spent the
  cheap rule masks every run of four digits in other rows (phone numbers, addresses, amounts)
  and can delete a confirmed raw phone. Two Medium: `/end` and the keeper of ended calls wait
  without limit on a spool append that never settles; an erased contact still gets a "follow up
  with the caller" task. Rulings are in the record. Round 3 follows, on the kernel branch as
  merged: the merge of the kernel branch into the lane left two files in conflict
  (`src/cli/brain_server.ts`, `src/receptionist/dialogue_loop.ts`), being resolved by an opus
  agent that edits only those two files and changes no git state.
- **Lane C merged locally** (`13fa887`, not pushed yet). Its last test fix (`1060719`): the
  3,000-file test now counts the checker's work on chains of 1,500 and 3,000 files (each file
  read once, each import resolved once, the step ratio between 1.9 and 2.1) instead of reading
  the clock; with the original quadratic defect put back the ratio is 3.98 and the test fails.
  In the lane on the merged base: lint, typecheck 0, `import boundaries: ok`, `tests/security`
  14 files and 756 tests. On the kernel branch after the merge `pnpm boundaries` prints
  `import boundaries: ok`. SEC-8 is closed in the code by a check that went through three
  reviews; what a static check cannot see is stated precisely for `docs/limitations.md`.
  The recorded gate for this tip waits for the model contract tests' timing fix and a quieter
  machine.
- **Recorded run, clean tree at `b6a8556` (lanes A, B, C and B's follow-up merged): exit 1,
  FAILED.** Secret scan (258 commits, no leaks), audit and the 65 PostgreSQL proofs passed.
  `pnpm check`: 6,552 of 6,557 tests passed; the 5 failures are all timeouts in two evaluation
  test files (`eval_callers_cli.test.ts`: the whole scenario set at 90.1 s against a 90 s limit;
  `misbehaving_receptionists.test.ts`: four tests at about 120.2 s against a 120 s limit) while
  other lanes' agents loaded the machine. No assertion failed. These are exactly the tests the
  load-proofing task already rewrote in the model-edge worktree (one test per scenario; an
  explicit hang guard for the one command run of 78 conversations); that fix is not merged yet.
  The failed line is kept in `docs/status/gate_runs.jsonl`; nothing was pushed.
- **Load-proofing merged locally** (`31d9702`, test files only): no wall-clock assertion is left in
  the model contract and evaluation-provider tests (a held response behind a gate the test
  opens; the call must settle while the gate is closed); two heavy evaluation test files run one
  test per scenario; the one command run of 78 scenario conversations has an explicit hang guard
  of 600 s (a per-test timeout is a guard against hanging, not an assertion). Registered for
  later: a fresh embedded database per scenario run costs about 340 ms; speeding up that boot.
  The lane's focused suite: 116 files, 1,634 tests, exit 0 at a load average of 43 to 50. A
  recorded gate is running on this tip.
- **Lane D brought up to date with the kernel branch** (`f185d21`, then `cd387e9`). The two
  conflicts were resolved by an opus agent that edited only those two files and changed no git
  state: the hard-link check stays before the database opens; the ended-call checks sit inside
  the model edge's new round loop, and `closeTurn()` still runs in its `finally`. One addition
  beyond a plain union, found by reading both lanes together: a call that ends while the first
  model attempt is in flight could have been retried after the end; a guard now prevents it
  (nothing pins it yet: it is in round 3's proofs as EC-15). After the resolution, in the lane:
  lint, typecheck 0; unit receptionist 532; CLI and HTTP 266; e2e 66; 65 fixtures; services and
  regression 711. The new boundary check on the lane's merged tree: `import boundaries: ok`.
- **Lane D round 3 proofs requested** from the two test authors in parallel: the outage author
  (ER-2, ER-3, ER-8 and three guard mutations: OP-20 to OP-23) and the end-of-call author (ER-1,
  ER-4 to ER-7, the merge's guard and six surviving mutations: EC-10 to EC-16).
- **Recorded run, clean tree at `31d9702` (lanes A, B and C, B's follow-up, load-proofing): exit
  0, passed, complete.** Gate 343 files, 6,785 tests, 65 fixtures; secret scan 261 commits, no
  leaks; audit passed; 12 files, 65 PostgreSQL proofs. Lane C is APPROVED on that evidence: three
  reviews, every finding closed or registered with its precise limit, the reviewer's last two
  bypasses refused in the coordinator's own run, and the gate green with the new check in it.
  SEC-8 is closed in the code (a static check; its limit is stated in the review record).
  While the gate ran, the coordinator's pending lines for this log were set aside in the
  scratchpad and restored afterwards, because the recorder needs a clean tree.
- **Lane E, round 3 proofs frozen** (`a82709f` on `rebuild/caps`): 15 new tests (9 failing, 6
  pins), and the author's own earlier tests re-pointed from `end()` at the drain. The seam:
  `createOwnerAlerts` in `src/receptionist/owner_alerts.ts` with `drain`, `close` and
  `in_flight`. **A defect found in lane B's merged client by these proofs:** a connection the
  client has marked lost goes back into the pool, because drizzle's transaction releases it
  without an error, so the next unrelated query fails once. Lane B's implementer is fixing it in
  `src/db/` with a proof on real PostgreSQL; the caps implementer builds round 3 meanwhile and
  one caps proof stays red until that fix is merged.
- **Lane D, the outage author's round 3 proofs frozen** (`8fa44cd`): 22 tests (13 failing, 9
  pins): OP-20 to OP-23. It also found that a seven-digit tail of a phone number is enough to
  withdraw the whole number today (pinned as OP-23e), and adjusted its own OP-17 so the budget
  event is required exactly when the budget was spent. The end-of-call author's round is still
  being written.
- **Pushed.** `k1/kernel` fast-forwarded on the remote to `153a650` (lanes A, B, C, B's follow-up,
  load-proofing, the records and gate lines) after the recorded green run at `31d9702`.
- **Lane E, round 3 implemented** (on `rebuild/caps`, on top of `a82709f`; no test changed): the
  alert arms nothing of its own; `end()` is the call's own finish again; a per-process tracker
  (`createOwnerAlerts`) drains alerts in flight with a bound when the brain app closes, and an
  abandoned alert issues no further statement. In the lane: 131 of 131 embedded caps tests; the
  required suites 180 files and 2,001 tests; lint, typecheck 0; `import boundaries: ok`; 65
  fixtures. `pnpm test:pg` four runs: 81 of 82 each, the one failure being CAP-12 (b), which
  fails exactly as predicted on lane B's pool defect (the next query gets the connection the
  server ended: `connection_lost`, server code 25P03). In one of the four runs a test worker
  also exited on a signal while another lane's whole gate ran on the machine; it did not recur.
  The lane waits for lane B's pool fix, then a final scoped security check.
- **Lane B's pool fix merged locally** (`412a2e3`, merge `1f15b82`; not pushed yet). Cause, from
  reading the pool's own release logic: a fatal error that reaches an active statement before
  the socket's end leaves the client "queryable", and both drizzle's transaction and the
  client's own query path release it without an error, so the pool kept it. The defect hit plain
  statements too, not only transactions. Fix: a connection the client has marked lost is always
  released for removal (the driver's documented `release(destroy)`), whatever the caller passed.
  Proofs on real PostgreSQL (a pool of 2, five rounds per case, then a full pool): after an
  idle-in-transaction end during a stall, a backend terminated in a transaction, and one
  terminated in a plain statement, the next four queries succeed on other backends and health
  recovers. In the lane: lint, typecheck 0; `import boundaries: ok`; 65 fixtures; `pnpm check`
  exit 0 (344 files, 6,793 tests); `pnpm test:pg` 13 files and 70 proofs on the second run.
- **A third incident, cross-lane: a signal from outside killed a test worker twice.** The first
  `pnpm test:pg` of this fix, and one of the caps lane's four runs, each lost a vitest worker to
  SIGUSR2 while another lane's processes were being stopped on the same machine. Nothing in the
  repository's sources, tests or the test runner sends that signal (searched). Most likely an
  agent stopped its own slow batch by name or pattern and hit other lanes' workers. New rule in
  every brief from here: never stop processes by name or pattern; stop only child processes
  whose pid you hold. No result was accepted from an affected run; each was re-run.
- **Lane E brought up to date** (`b61773a`, an automatic merge) with the pool fix; the
  coordinator is running the lane's boundary check, PostgreSQL proofs and whole gate, and the
  security reviewer has the final scoped check of round 3.
- **Lane E, the coordinator's own run of the whole gate inside the lane** (`b61773a`: round 3 on
  top of the kernel branch with the pool fix): `import boundaries: ok`; `pnpm test:pg` 17 files,
  87 proofs, all passing, CAP-12 (b) among them (it was red only on the pool defect);
  `pnpm check` exit 0 (353 files, 6,901 tests); 65 fixtures. The final scoped security check is
  still running.
- **Lane D, the end-of-call author's round 2 proofs frozen** (`f44b924`): 32 tests (16 failing,
  16 pins), appended to the end-of-call proofs record. The coordinator ran the PostgreSQL proofs
  the author could not (14 files, 68 proofs, all passing: the two new races are pins today,
  backed by deterministic proofs that fail).
  **The signal incident explained by the agent that caused it:** this author sent SIGUSR2 to
  processes matching the test runner's worker name to read a stuck worker's stack, and hit
  other lanes' workers. It reported it unprompted. The rule against stopping or signalling
  processes by name is in every brief since.
- **Lane D round 3 sent to the implementer:** both frozen sets (OP-20 to OP-23; EC-10 to EC-16)
  on the kernel branch as merged.
- **Lane E final scoped security check: APPROVED WITH FIXES** (appended to its review record).
  CR2-1, OUT-1 and CR2-3 are closed on the bounded client; the one must-fix was documents
  (stale descriptions of the caps); two Low items registered (an alert abandoned during its last
  statement is still committed; seven test gaps). Merged locally as `4f230ff`.
- **Recorded run, clean tree at `4f230ff` (lanes A, B, C, E and the pool fix): exit 0, passed,
  complete.** Gate 353 files, 6,901 tests, 65 fixtures; secret scan 269 commits, no leaks; audit
  passed; 17 files, 87 PostgreSQL proofs. Lane E is APPROVED on that evidence. SEC-2 and SEC-3
  are closed in the code, and D-030's run-time control is in place.
- **Documents pass (one sonnet writer, spot-checked), merged as `c066722`:** `docs/limitations.md`
  (six rows updated, a dated section with what each of the four reviews registered, the sweep
  list, stale passages marked superseded), `docs/runbooks/operations.md` (a tripped cap, a clock
  jump, database limits, a refused boundary check), `README.md`, and decisions D-054 to D-058.
  The coordinator read the decision entries against the review records and corrected three
  evidence sentences to cite the recorded run at `4f230ff`. The call path's rows were left as
  they were. For Bobby: `.env.example` does not list the variable names the code now reads (the
  README names them); no agent opens that file.
- **Pushed.** `k1/kernel` fast-forwarded on the remote to `a46d07e` (four lanes, the pool fix, the
  documents pass, the gate lines).
- **`docs/sessions/RESUME-PROMPT.md` rewritten** for the state on 2026-11-17, so the next session
  starts from files and not from this conversation: what is merged, what is open (the call
  path), the process rules learnt here, what waits for Bobby.

## Status block (written 2026-11-17, while the call path's round 3 is being implemented)

- Status: `working`.
- Changed and pushed: lanes A (model edge), B (database edge), C (import-boundary check), E (call
  caps and the run-time control), load-proofing, the documents pass. Last recorded gate:
  `4f230ff`, exit 0, complete (353 files, 6,901 tests, 65 fixtures, 87 PostgreSQL proofs).
- Not done: lane D (task 13c with F1, and task 15). Wave 2 is still OPEN.
- Verification commands: `pnpm ci:local --record` (exit codes and counts in
  `docs/status/gate_runs.jsonl`; two failed lines today are kept there with their causes).
- Single next step: take the call path's round 3 implementation through the lane's whole gate
  and its final security check, merge it, record the gate, close wave 2.
- **Caps sweep:** proofs frozen (`ef5c0c1` on `rebuild/caps`: 17 tests; the one that fails today is
  an alert abandoned during its audit insert still being committed; 16 pins, each shown to fail
  under its mutation, close the reviewer's seven test gaps). The one-line fix is with the caps
  implementer.
- **Lane D, round 3 implemented** (`7848081` on `rebuild/callpath`; no test changed; no migration):
  all five families of frozen files pass together (40 files, 185 tests, one Linux-only skipped;
  29 failed before). In the lane: unit suites 87 files and 627 tests; integration 117 files and
  1,133; e2e, regression and security 27 files and 904; lint, typecheck 0;
  `import boundaries: ok`; 65 fixtures; `pnpm test:pg` 14 files and 68 proofs. The implementer
  also found and closed a hole its own change opened (card digits captured as the phone by an
  earlier attempt that is no longer superseded).
  **Ruling on the weakness it raised:** a confirmed number is never withdrawn even when its
  digits were later judged part of a card. The ruling stands: a false "card" reading must not
  delete a callback number the caller confirmed; the read-back of digits recognised as a card is
  withdrawn before any confirmation (OP-12), so the residual needs a caller to confirm a card as
  their phone number. Registered as a known limit against invariant 6.
- **Merging the kernel branch into lane D again** (the caps lane is on it now) left two files in
  conflict, `src/receptionist/call_session.ts` and `src/receptionist/types.ts`; the same resolver
  agent has them, with the instruction to read the automatically merged files where both lanes
  meet and report, not edit, anything wrong there.
- **Caps sweep fixed and merged** (`587123f`): three lines in `src/services/spend_cap_alerts.ts`; an
  alert abandoned during its last statement rolls back. CR3-1 and CR3-2 are closed. Registered
  remainder: abandonment between the last check and the driver's own commit still commits (the
  one correct alert).
- **Recorded run, clean tree at `587123f`: exit 0, passed, complete.** Gate 356 files, 6,918
  tests, 65 fixtures; secret scan 276 commits, no leaks; audit passed; 17 files, 87 PostgreSQL
  proofs.
- **Pushed.** `k1/kernel` fast-forwarded on the remote to `a826459` (the caps sweep and its
  recorded gate line).
- **Lane D brought up to date with the kernel branch a second time** (`b28994f`, then `b4e45e7`
  for the caps sweep). Four files were in conflict, not two; the resolver resolved all four as
  the union of both lanes and, as briefed, reported instead of editing two automatically merged
  files that were wrong: the call path's new `writes(name)` in `src/tools/registry.ts` read a
  field the caps lane had made private (it would have thrown whenever a model round returned
  tool calls after the end: 10 unit tests failed on it), and `owner_alerts` had landed on the old
  copy of a type the call path had moved (the type check failed). Both fixed by ruling, one line
  each. After that, in the lane: lint, typecheck 0; `import boundaries: ok`; unit 90 files and
  666 tests; security and integration 57 files and 1,158; e2e 66; 65 fixtures. Lesson for the
  merge of long-lived lanes: a clean automatic merge is not a correct one; the type check and
  the unit suites are what found these.
- The coordinator is running the lane's whole gate on this base; the security reviewer has the
  final scoped check of round 3, including the interaction of the two lanes that no test covers
  (a capped call whose alert is in flight when its capture must be retried).
- **Lane D, the coordinator's own run of the whole gate inside the lane** (`b4e45e7`: round 3 on
  the kernel branch with everything else merged): `import boundaries: ok`; `pnpm check` exit 0
  (396 files, 7,103 tests, 1 skipped: the Linux-only lock proof); 65 fixtures; `pnpm test:pg` 19
  files, 90 proofs. The final scoped security check is still running; the lane is merged only
  after it reports.
- **Lane D final scoped security check: NOT APPROVED on one new High** (appended to its review
  record). ER-1 to ER-8 are closed and the merge of the lanes is correct by reading. FR-1: on a
  call resumed in a second session, replay matched that session's turns against the first
  session's stored rows by "one is a redaction of the other": an ordinary phone turn was
  rewritten as a card and its number withdrawn, and a real phone turn was dropped. FR-3: a
  confirmed raw number could be withdrawn after a later unverified save.
  **Ruling, a change of design at the root.** Three of the four reviews of the outage path
  found a defect in the same place: replay inferring from text which stored row a spooled turn
  belongs to. The inference is removed: a turn the session knows is stored carries that row's
  identity into the spool record, and replay applies it to exactly that row; a turn without an
  identity is new and is stored unless an identical turn is already there. The comparison
  budget, the cheap rule and the skeleton all go. Registered: a card split between two sessions
  when the second started with the database down cannot be recognised. Round 4: the outage
  author rewrites its own OP-17 and OP-20 for the rule and pins FR-1 and FR-3; the end-of-call
  author pins the surviving mutations in its area; then the implementer; then a last check
  limited to FR-1 to FR-3.
- **Lane D round 4, end-of-call pins frozen** (`2544f8e`): 10 tests, all passing, each failing
  under its mutation (the 10 s ceiling; a late-landing append in both directions; database before
  spool; a busy entry skipped).
- **Lane D round 4, the outage author's first draft** (37 tests, 20 failing, 17 pins; all pass
  against a sketch of the ruling; nine wrong implementations caught). It found two things, and
  the ruling was sharpened (recorded in the review record): no session loads stored turns on
  resume; and an identity only for turns "known stored" leaves two gaps (a replay in the middle
  of a call; a commit whose reply was lost). Ruling: every turn gets its id when the session
  creates it, the live write uses it as the row's id, and the record carries it for every turn.
  Also added as a failing proof: the fallback took "it's [card number removed]" as the caller's
  name, and replay saved it as the contact's name. Sent back for a short revision before the
  freeze.
- **Lane D round 4, the outage author's proofs frozen** (`97e0391`): 47 tests (35 failing, 12
  pins), appended to the outage proofs record; four existing assertions on record turns updated
  to expect the turn's id. A harness defect in the end-of-call author's PostgreSQL race file
  (both tests reused the same id ranges and provider call ids) was fixed by its author
  (`60e2a82`); with it `pnpm test:pg` in the lane passes 19 files and 90 proofs, the first real
  run of those two races. No migration is expected for the id rule: the application already
  supplies turn ids on insert. Round 4 is with the implementer.
- **Lane D, round 4 implemented** (`bcf336b` on `rebuild/callpath`; no test changed; no migration):
  every turn gets its id when the session creates it, the live write and the spool record carry
  it, and replay matches by id alone. Removed: the redaction-pair pass, the skeleton, the
  comparison budget and its audit, the cheap rule (the merge file went from 236 lines to 165).
  A number ever confirmed for the contact is never withdrawn; a name holding the redaction mark
  is rejected. In the lane: every frozen family 63 files and 357 tests (one Linux-only skipped);
  the twelve suites 253 files and 2,817 tests; lint, typecheck 0; `import boundaries: ok`; 65
  fixtures; `pnpm test:pg` 19 files and 90 proofs. Stated by the implementer as not proven: a
  live write and a replay racing on one turn id on real PostgreSQL. The coordinator is running
  the lane's whole gate, and the security reviewer has the last check, limited to FR-1 to FR-3
  and the id rule, with that race as an explicit task.
- **Lane D, the coordinator's own run of the whole gate inside the lane after round 4** (on the
  kernel branch with every other lane merged): `import boundaries: ok`; `pnpm check` exit 0 (407
  files, 7,150 tests, 1 skipped: the Linux-only lock proof); 65 fixtures; `pnpm test:pg` 19
  files, 90 proofs. The last security check is still running.
- **Lane D, last scoped check of round 4: NOT APPROVED on two findings; the id rule holds**
  (appended to the review record). FR-1 to FR-3 are closed; 300 rounds per variant of a live
  write racing a replay on one turn id on real PostgreSQL lost and doubled nothing. GR-1 (new,
  from an over-wide fix): once any number of a contact was confirmed, an unverified number that
  turns out to be card digits is never withdrawn. GR-2 (older): an unparseable captured phone is
  copied into a task body and stays there. Ruling: captured digits live in exactly two places,
  the transcript turn and the contact's phone fields; a confirmed phone is never overwritten or
  withdrawn; an unverified one proven to be card digits always is.
  **The loop's stop.** By the rulebook a loop goes to a human after three failed verification
  rounds; this lane has failed four. Continued under Bobby's instruction not to stop or ask,
  with the reasons written into the review record for him to overrule: no round repeated a
  failure, and the lane is better than the kernel branch on every finding. Round 5 is the last;
  after its check the lane is merged whatever is found, anything still open is written into
  `docs/limitations.md` as open, and wave 2 is called closed only if nothing High is left.
- **Lane D round 5 (the last), proofs frozen** (`55ad0ff`): 51 tests (25 failing, 26 pins),
  appended to the outage proofs record. The author showed the defect is wider than the review:
  in the shipped configuration a second ordinary number given after a confirmed one overwrites
  the confirmed raw number today. **Ruling: a migration.** Nothing records whether a raw phone
  was confirmed, so an additive migration `0006` adds a nullable
  `contacts.phone_raw_verified_at` (the first migration of this rebuild; three roles, as for
  every migration). The existing schema gate test was updated by the test author to expect the
  column. Registered, not fixed: KL-4. Round 5 is with the implementer.
- **Lane D, round 5 implemented** (`476fdfc` on `rebuild/callpath`; no test changed): migration
  `0006` (one statement adding a nullable `contacts.phone_raw_verified_at`; nothing rewritten; no
  grant change, the runtime role's grants are per table); a confirmed phone never overwritten or
  withdrawn, an unverified one proven to be card digits always withdrawn; an unreadable phone,
  name or email described in the callback task and never copied; card redaction on every
  captured field at import. One refinement asked for and made before the commit: the need line
  in the task keeps ordinary numbers and hides only number sequences of seven or more digits
  (the first version hid every digit, so "2 bathrooms" lost its number). In the lane: every
  frozen family 69 files and 408 tests; the suites; lint, typecheck 0; `import boundaries: ok`;
  65 fixtures; `pnpm test:pg` 19 files and 90 proofs. Stated consequence of the migration: a raw
  number confirmed before `0006` counts as unconfirmed (no backfill is possible; no deployment
  exists). The coordinator is running the lane's whole gate and the security reviewer has the
  last check, limited to GR-1 to GR-3 and the migration.
- **Lane D, the coordinator's own run of the whole gate inside the lane after round 5:**
  `import boundaries: ok`; `pnpm check` exit 0 (413 files, 7,201 tests, 1 skipped: the
  Linux-only lock proof); 65 fixtures; `pnpm test:pg` 19 files, 90 proofs. The last check is
  still running.
- **Lane D, the last check of round 5: APPROVED WITH FIXES** (appended to the review record).
  GR-1 to GR-3 are closed; migration `0006` was applied on real PostgreSQL to a database at 0005
  with rows and to an empty one. Four findings, none on the outage path: HR-1 (High by the rule,
  older than this lane: the line-owner move in `src/services/contacts.ts` can drop a confirmed
  number from a contact), HR-2 to HR-4 (Low). Ruling: one three-role task for all four straight
  after the merge; **wave 2 is not called closed while HR-1 is open.**
- **Pins for round 5 code no test covered** (`3cb8684`, 49 tests, all passing, each shown to
  fail under its mutation): the long-number rule of the need line, the raw-phone marker's three
  writers and the erasure, an unreadable field's value never in the task. Written after the
  code because the coordinator asked for the need-line refinement after the proofs were frozen:
  a refinement without a proof is the coordinator's slip, recorded here.
- **Lane D merged into `k1/kernel`** as `b8ac220` (the lane brought up to date first; both
  trees clean; `import boundaries: ok` on the merged tree). Not yet gated on the merged tree and
  not pushed when this line was written.
- **The recorded gate on the merged tree passed** (`docs/status/gate_runs.jsonl`, commit
  `051762b`, complete): 417 files, 7,250 tests passed and 1 skipped (the Linux-only lock proof),
  65 fixtures, 290 commits scanned with no leaks, audit passed, 19 files and 90 PostgreSQL
  proofs. Tested in simulation on this computer only.
- **The call path's documents pass** (one sonnet writer in the documents lane, spot-checked by
  the coordinator; merged): `docs/limitations.md` (the old rows closed or restated, a dated
  section for the call path with HR-1 to HR-4 marked open, the registered limits, the operator's
  notes), `docs/runbooks/operations.md` (section 5 rewritten, a new section on the end of a call,
  migration `0006`), `README.md` (also the stale sentences the four earlier lanes had left),
  `CONTEXT.md`, decisions D-059 to D-063. The writer found that the late-input grace is an
  optional limit of the brain app, not a business setting, and that the brain command does not
  pass it; the documents say so.
- **Pushed:** `k1/kernel` fast-forwarded on the remote from `47ed858` to `2f74f33` (D-047).
- **Open, in progress:** the task for HR-1 to HR-4 (three roles) in the lane `rebuild/hr1`
  (`var/wt/hr1`); the test author has the rulings (HR-1 in five cases: the move never drops a
  confirmed number, and with two confirmed numbers and one free place the move does not happen).
- **Three lanes started after the push** (each in its own worktree under `var/wt/`):
  - `rebuild/hr1`, three roles: HR-1 to HR-4, plus HR-5 added by the coordinator (the need
    line's long-number rule treats punctuation and the word "and" as joiners; the pins of
    today's limit will need a supersession ruling).
  - `rebuild/sweep-a`, three roles (it changes what a caller hears and two fixtures): a tool
    name that is not a string never throws in the registry (F2-R2); the unusable-response
    reason in the fallback's audit row; the history never ends with an assistant message
    because of `replyNotChecked` (MR-14); a turn that code handled never ends with nothing said
    (one fixed line; the empty-reply rule for model-only turns stays).
  - `rebuild/sweep-b`, two roles: an exclusive start-up lock on the brain's spool directory;
    the owner alert's check after its audit insert and the missing pins (CR3-1, CR3-2); the
    checker's files over 400 lines split with no change of behaviour.
  Left on the list on purpose: booking re-checking slots on lock contention (a feature in the
  booking path, not a sweep item); offline commands committing in small chunks; the simulator's
  template handles and boot time; the invalid-clock `RangeError` in `finalize.ts` (the system
  clock cannot return an invalid date; registered).
- **HR lane, proofs frozen** (`64caa3f` on `rebuild/hr1`; record
  `stages/04_failing_proof/output/2026-11-17-w2-hr1-line-owner-move-proofs.md`): 117 tests, 81
  failing today, 36 pins. Rulings made on the author's questions: with two confirmed numbers and
  one free place the move does not happen and a contact's own confirmed raw number is kept (the
  calling line stays on the call row); two saves at once must both succeed (today one fails on
  the uniqueness rule); the refusal's fixed message and its cap of ten names stay, with a new
  total for "and N more"; number words are the fallback parser's own; an unreadable name in the
  live fallback is handled as today; a "(" or "+" before a long number is inside the mark.
  **Seven earlier pins superseded by ruling** (edited by the test author, each title marked):
  the OP-36 pin for case 4; four "kept" pins and the "two marks" pin of the long-number rule;
  the KL-5 known-limit test (now closed). Accepted and to be registered: the rule now also
  hides amounts of a million or more written with commas, year ranges, and a unit number next
  to a street number (fails closed; the transcript keeps the words). A different implementer
  has the lane.
- **Sweep A, proofs frozen** (`bfb018d` on `rebuild/sweep-a`; record
  `stages/04_failing_proof/output/2026-11-17-sweep-a-proofs.md`): 138 tests, 108 failing today.
  The author found the unusable-response reason is in the log line but not in the audit row;
  that MR-14's hole opens only when another path closes the action between the apology and the
  keypad prompt; and, outside the four items, the same coercion of a tool name in the dialogue
  loop and the raw value kept in the history (added as SA-5). **Two fixtures superseded by
  ruling** (`declined_then_hangup`, `voice_yes_then_keypad_one`: the fixed line "Okay. What
  else can I help you with?" is now expected). A different implementer has the lane.
- **Hand-over to a new session (Bobby's word, 2026-11-17: "start a new session and continue",
  after "keep going until everything is merged and pushed").** State at the hand-over: `k1/kernel`
  pushed through the call path and its documents; three lanes open (`rebuild/hr1`,
  `rebuild/sweep-a`, `rebuild/sweep-b`), each with an implementer of this session still
  running or just finished and its work uncommitted in its worktree; the PostgreSQL test
  cluster left running for them. `docs/sessions/RESUME-PROMPT.md` is rewritten with the exact
  steps per lane. From here this session only forwards the three implementers' final reports to
  the new session and makes no git change. Not done by this session: the reviews, merges, gate
  and push of the three lanes; the closing documents pass; closing wave 2; the wiki log entry
  and sync; stopping the cluster.

## Status at the hand-over (2026-11-17)

- Status: `working` (handed over; wave 2 open on HR-1).
- Last recorded green gate: `051762b` (417 files, 7,250 tests, 65 fixtures, 90 PostgreSQL
  proofs). Remote `k1/kernel` holds everything up to this log entry's commit.
- Next: `docs/sessions/RESUME-PROMPT.md`, "Where things stand".

## Continued in a new session (2026-11-17, from the hand-over)

- **Started from the written records** (the resume prompt, this log from "Three lanes started
  after the push", decisions D-053 to D-063, the two frozen proofs records), not from chat. The
  coordinator of this session writes no code; every code, test and review agent runs on opus,
  documents and plain gate runs on sonnet.
- **State found at 12:13 local time:** main tree clean at `84da166`; the three lanes' work
  uncommitted in their worktrees, each with a report file under `stages/05_implement/output/`;
  the implementers of `hr1` and `sweep-a` still running their last commands (a `pnpm check` and a
  vitest run were alive in those worktrees) and the `sweep-b` report still without its final
  commands. The PostgreSQL test cluster is running. Nothing in a lane's worktree is touched before
  that lane's final report has been forwarded; until then the reports were only read.
- **Read ahead, to be ruled once each lane is in hand** (what the implementers decided that no
  test or ruling covers): `hr1`: the new optional spool field `phone_withdrawn`; the second of
  two concurrent saves joining the first save's contact; case 5 under the unverified store keeping
  the number as raw; a run of leading "(" or "+" inside the mark; the missing list sorted before
  its cap; `\p{Nd}` for the name cut, and an old flaw noted in the digit-word look-up (a word such
  as "constructor" reads an inherited property); the withdrawn line only on open callback tasks.
  `sweep-a`: a tool-call id that is not a string becomes the empty string; the fixed line only
  after the model was asked; arguments and provider content still trusted. `sweep-b`: four
  refusal lines instead of one; a start marker that is new; a symlink refusal that is new; `pnpm
  chat` shares the spool directory and takes no lock; a container's crashed lock is never taken
  over and needs the operator.
- **A fourth lane exists and is not this session's** (told by the previous coordinator session,
  2026-11-17): `rebuild/ui` in `var/wt/ui`, the inspection UI's redesign, coordinated by that
  session. This session does not touch that worktree or branch. It is merged into `k1/kernel`
  only after this session reports its three lanes merged, gated and pushed ("main tree free"),
  so two coordinators never change the main tree at once. Consequence for the end of this
  session: the PostgreSQL test cluster is left RUNNING (the UI lane's gate needs it; the other
  session stops it).
- **Sweep A in hand (its implementer's report forwarded).** `git diff bfb018d -- tests` printed
  nothing (0 bytes). Committed by the coordinator in the worktree with explicit paths as
  `a28bddc` (13 files under `src/` and the implementer's record). The whole gate is being run by
  the coordinator inside the worktree (`pnpm check`, `pnpm sim:all`, `pnpm boundaries`,
  `pnpm test:pg`); the lane is not approved before it ends. A security reviewer (opus, wrote
  none of it) reviews `bfb018d..a28bddc` on a real copy under the scratchpad, never in the
  worktree, with a mutation sweep and the implementer's five unruled decisions to judge; these
  are provisionally accepted by the coordinator until the review says otherwise: a tool-call id
  that is not a string becomes the empty string; SA-3 reuses the existing closed-confirmation
  event and is guarded in one place; the unusable reason only for an invalid response; the fixed
  line only after the model was asked; raw arguments kept in the history.
- **The HR lane in hand (its implementer's report forwarded).** `git diff 64caa3f -- tests`
  printed nothing (0 bytes). Committed by the coordinator in the worktree with explicit paths as
  `8f6f510` (17 files: `src/` and the implementer's record; no migration). The whole gate is
  being run by the coordinator inside the worktree (the implementer never ran a whole
  `pnpm check`). A security reviewer (opus, wrote none of it) reviews `64caa3f..8f6f510` on a
  real copy under the scratchpad, using the test cluster only through the project's own harness.
  Asked for by name: every state of the two contacts beyond the five tested; the lock order and
  what a lock timeout or a deadlock abort leaves behind; the seven unruled decisions
  (provisionally accepted: the spool field `phone_withdrawn`; the second concurrent save joining
  the first save's contact; case 5 keeping the number as raw under the unverified store; a run of
  leading "(" or "+"; digits of any script for the name cut; the withdrawn sentence on open
  tasks only, with clipping near the cap; the missing list sorted before its cap); what a caller
  saying "constructor" does to the digit-word look-up; and the long-number scan measured alone
  for linear time, with the length bound at every caller (the previous coordinator's flag: 0.75,
  1.8 and 4.2 s at 1, 2 and 4 MB looked worse than linear).
- **Sweep B in hand (its implementer's report forwarded; all three lanes are now this
  session's).** Committed by the coordinator in the worktree as two commits with explicit paths:
  `bdcf57f` (the tests, written first by the implementer) and `fae7227` (the code and the
  record). One reviewer (opus, wrote none of it) reviews `750058d..fae7227` on a real copy:
  the lock attacked with real child processes, each stated weakness rated, "no change of
  behaviour" of the checker's split proven mechanically and the checker shown still to refuse a
  forbidden import in four forms. Its gate waits until one of the two running gates has ended:
  the machine's load average was 117 at 12:29 with two gates and three agents' test runs, and the
  implementer saw two load-only timeouts at 136.
- **Rulings on sweep B (FOR BOBBY TO CHECK, to be written as a decision at the documents pass):**
  1. The 900 s bound on the two-brains process test is accepted: three real child processes in
     turn, a hang guard, no assertion on time.
  2. **A hang guard below the project's default is a defect waiting for load (D-058).** EC-18a
     (`w2_15r3_late_landing`, in the call path's frozen family) failed at its own 30 s guard under
     load and passes alone. Four test files carry a guard below the 90 s default (three at 30 s,
     one at 15 s). Ruled: a test author (opus, tests only, in the sweep-B lane) raises each to
     300 s, the CLI tests' own value, only where the constant is purely a hang guard; where it is
     an assertion or feeds the code under test, it is reported and not changed. This supersedes a
     guard constant in already-frozen tests, no assertion.
  3. `pnpm chat` writes the same spool directory without the lock: provisionally, it must take
     the same lock (a fix in this lane, test first); the reviewer is asked to confirm or object
     and to look for any other writer that takes no lock.
  4. Provisionally accepted until the review: four refusal lines instead of one; the cleaned
     host; the new start marker; the new symlink refusal; a refusal after three contested rounds.
- **Recorded gates run one at a time with nothing else running** (the previous coordinator's
  warning, taken): no recorded gate starts while a lane's gate, a review or a fix agent runs.
- **Hang guards raised (sweep B lane, `f9b9688`, by a test author; the diff read by the
  coordinator: three constants and a comment above each).** `w2_15r3_late_landing`,
  `w2_15r2_end_bound` and `w2_15r2_keeper_bound_http` go from 30 s to 300 s (one derived
  per-test bound from 60 s to 600 s). `tests/integration/db/client_close.test.ts` is NOT
  changed: its 15 s bound kills a child and feeds the assertion that the process still exits
  promptly, and the file also asserts on real time (under 4 s, under 800 ms). The author listed
  other bounds that load alone can trip and changed none: 20 to 60 s per-test bounds in the
  database client tests, a 45 s start-up wait in `tests/integration/cli/run_cli.ts`, two
  `spawnSync` bounds (`ci_local.test.ts`, `w2_r3c_alert_connection.pgtest.ts`), and a 2 s
  wall-clock assertion in `untrusted_text.test.ts`. Ruled: registered for the sweep list at the
  documents pass, not fixed in this wave (FOR BOBBY TO CHECK). Two file headers still say
  "30 s": to be corrected by the next test author in that lane.
- **The two lane gates were stopped by the coordinator at 13:02, unfinished** (its own two
  background commands, stopped by their task ids; no process of either worktree was left). Why:
  the load average was 123 to 128 with two gates, three reviewers' mutation sweeps and the other
  session's lane; the sweep A gate had already failed EC-10a at its 30 s hang guard (the very
  guard raised above, load only), and a reviewer's mutation sweep had slowed to seven minutes a
  mutant. A gate that cannot pass for load proves nothing and slows the reviews. **New order per
  lane: review, fix round, then the whole gate, alone, then the merge.** Nothing is called
  approved before that gate. The partial logs are not evidence of anything and are not kept.
- **The HR lane's security review: NOT APPROVED** (its findings read from the report at
  `review-hr1.md` in the coordinator's scratchpad while its mutation sweep was still running; to
  be filed under `stages/07_review/output/` when complete). Three High findings, each with a
  reproduction the reviewer ran:
  - **H1R-1 (High):** an unverified save on contact A's own call, racing the line-owner move,
    replaces the confirmed number the move just gave A (a stale read of the call's own contact;
    reproduced on PostgreSQL 17, ordered by a held row lock; the same result on the base, so
    older than the lane, but the lane's ruling claims it closed).
  - **H1R-2 (High):** replayed with the latest attempt first and no name captured, the twelve
    card digits stay in `contacts.phone_raw`, and the new sentence tells the team they were
    withdrawn (the storage is older; the false sentence is new).
  - **H1R-3 (High, older than the lane):** the fallback's digit-word look-up reads an inherited
    property, so a caller who says "constructor" gets "I have . Is that right?", the contact's
    raw phone holds the text "function Object", a real number said beside it is destroyed, and
    the task says the number is confirmed. A lost lead, at a construction company.
  - Low: H1R-4 (the sentence differs between modes when only a read-back candidate was
    withdrawn), H1R-5 (the long-number scan is linear in CPU time, 14x to 17x for 16x the input,
    but slow, and its one caller's input is bounded only by the 16 MiB spool line), H1R-6 (two
    crossing saves deadlock and one is aborted), H1R-7 (a confirmed save of a new number
    replaces the contact's confirmed number of that kind), H1R-8 (the release audit says
    "confirmed" on an unverified save).
  - Found fixed without being named: on the base, a move that waited on an erased contact wrote
    the number back onto the erased contact; the lane's re-check under the row lock stops that.
  - The seven unruled decisions: all accepted by the reviewer.
- **Rulings for the HR lane's fix round 1 (FOR BOBBY TO CHECK):** F1 the racing unverified save
  never replaces a confirmed number, the end state equals one of the two sequential orders
  (PostgreSQL proof by a held lock); F2 after any replay order no card digits are on a contact
  and the sentence is true; F3 a word that is not a digit word is never read as digits, and no
  read-back is offered for a candidate that is not digits (the older flaw is fixed here because
  it loses a lead); F4 **the withdrawn sentence is for a number that was captured and then
  withdrawn, not for a candidate that was only read back** (so both modes carry the same lines);
  F5 the need line is built from a bounded prefix of the summary, proven without any assertion
  on time; F6 a save aborted by a deadlock or a lock timeout leaves nothing half-written and
  the commit's failure path leaves a task (pins, or a new finding if red). Registered, not
  fixed: H1R-7, H1R-8, the separators outside the ruled list, superscript digits in a name.
  A test author (opus) has the round; a different implementer follows; then a check of the
  fixes by a reviewer, then the lane's whole gate, alone.
- **Sweep B's review: approved with fixes; SB-2 and SB-3 clean** (157 of the checker's top-level
  chunks matched exactly once; the base and the new checker gave identical output and exit codes
  on 12 inputs; a forbidden import refused in four forms). Two High on the new lock:
  **SBR-1** three or more brains starting at once on a dead holder's lock can end with two
  holders (reproduced with a gated rename, with six real child processes in 4 of 25 rounds, and
  in-process in 9 of 1,000); **SBR-2** the lock is released at close while a spool append that
  lost its 10 s bound can still land. Medium: SBR-3 `pnpm chat` writes the brain's spool
  directory. Low: SBR-4 the "live" line tells the operator to stop a process that may not be a
  brain; SBR-5 the line prints the host name, which can carry a person's name; SBR-6 a failed
  staged write leaves a file; SBR-7 no test runs the entry point's own sequence; SBR-8 the
  rewrite lock now honours a start marker it never writes.
- **Rulings for sweep B's fix round 1 (FOR BOBBY TO CHECK):** B1 breakers are serialised by an
  exclusive breaker file, nobody renames or removes a lock it has not verified; B2 the release
  waits, bounded by the injected timer, for the spool's write queue, and if the bound passes the
  lock is NOT released; **B3 the coordinator's provisional ruling on `pnpm chat` is withdrawn
  for the reviewer's:** chat never opens the brain's spool directory and writes to a fixed
  directory of its own (if chat held the brain's lock, a crashed brain could not restart while a
  developer chats); B4 new wording for the "live" line; B5 the host is printed only when it is
  another host; B6 no staged file left; B8 the rewrite lock's proof stays pid-only; pins for the
  surviving mutations; the two stale "30 s" comments. Registered, not fixed: SBR-7; the
  container limit (a crashed brain's lock on a persistent volume needs the operator; the runbook
  gets the reviewer's steps and a stop grace period longer than the shutdown bounds); no start
  marker outside Linux; the Linux start marker and namespace proof never run on Linux. Two
  roles: one implementer (opus), tests first, then a check by a reviewer.
- **Sweep A's review: approved with fixes** (findings read while its mutation sweep runs).
  SAR-1 (Medium): the "normalised once" point reads the event's `name` and `id` twice, so a
  getter that answers a string and then a Proxy still makes the turn throw (not reachable from
  the real adapter, which refuses a name or id that is not a string). Low: SAR-2 the raw
  arguments of a refused call can make the next snapshot throw; SAR-3 the unusable reason is a
  closed set only by TypeScript; SAR-4 a tool-call id that is not a string does NOT end in the
  fallback in-process as the record said: the call continues and the model's next answer is
  spoken (safe; the record overstated). The five unruled decisions accepted, (e) with SAR-2's
  fix. **Rulings for sweep A's fix round 1 (FOR BOBBY TO CHECK):** G1 each field of a tool-call
  event is read exactly once; G2 a refused call whose name was not a string records empty
  arguments; G3 a run-time allowlist: a reason or category outside the closed set is not
  written; G4 a pin for the id case and the record corrected; pins for the surviving mutations
  that matter. Its test author starts when the review's mutation table is complete.
- **A test gap that matters, from the HR lane's sweep so far:** dropping the row lock on the
  other holder survives every test, and that lock is what stops a number being written back onto
  an erased contact. A pin goes to the HR lane's test author.
- **Sweep A's review final and filed** (`stages/07_review/output/2026-11-17-sweep-a-review.md`
  in the lane, `3864a69`): approved with fixes; 27 mutations, 16 killed, 11 survived, of which
  five are equivalent and five are test gaps (the mode guard of the fixed line; a tool-call id
  that is not a string; the refused call's audit row not asserted exactly; decisions (c) and (d)
  unpinned). A test author (opus) has fix round 1: G1 to G4 and those pins, each pin shown to
  fail under its mutation in a scratch copy.
- **Sweep B's review final and filed** (`stages/07_review/output/2026-11-17-sweep-b-review.md`
  in the lane, `a38562f`): approved with fixes; SB-1 16 mutations, 9 killed, 7 survived (after
  three contested rounds a mutated brain starts without the lock and no test sees it: SBR-9);
  SB-2 9 mutations, 8 killed (the check after the audit insert is pinned for one cap only). The
  survivors that matter were sent to the lane's fix implementer as additions to its round.
- **The HR lane's review final and filed** (`stages/07_review/output/2026-11-17-w2-hr1-review.md`
  in the lane, `766b585`): NOT APPROVED, as recorded above; the lane's own proofs pass in the
  reviewer's copy (110 of 110 on PGlite, 7 of 7 on PostgreSQL); 36 mutations, 25 killed. The
  survivors that are test gaps went to the lane's test author as pins, each to be shown failing
  under its mutation: the row lock on the other holder (the erase race), the merge rule of the
  new spool field, the sentence not on done tasks, the clip near the cap, no "and 0 more", a
  non-ASCII digit in a name, a run of two leading marks. Not pinned by ruling: the two number
  locks taken alone (each covers the other on every path today), the forced key collision (only
  waiting), the re-sort (equivalent).
- **The HR lane, fix round 1: proofs frozen** (`018a0a5` on `rebuild/hr1`; record
  `stages/04_failing_proof/output/2026-11-17-w2-hr1-round1-fix-proofs.md`): 69 tests in ten
  files and a helper, 23 failing today, 46 pins and controls; no existing test edited. F1 two
  red on PostgreSQL (the concurrent end state is not one of the sequential ones); F2 three red
  ("card digits stored: contacts: 411111111111"); F3 fifteen red ("function Object() { [native
  code] }" where digits should be); F4 two red; F5 one red (the long-number rule was handed
  1,051,619 characters; the bound pinned is 8,192, proven by pass-through spies, no clock); F6
  four pins (a deadlock abort and a lock timeout leave a legitimate state; the tool path says
  "that didn't go through" and raises a callback task). The review's surviving mutations are
  pinned, each shown red under its mutation. The mirror of F1 for the saving contact cannot be
  reached as a race (every writer of that raw number takes the call row first); the one
  interleaving that can happen is pinned.
- **A new finding from the test author, N1, ruled registered (FOR BOBBY TO CHECK):** the card
  redaction (`src/domain/safety/redact_card_numbers.ts`) slows with the square of a long run of
  spaced digits (125 ms at 2,048 characters, 0.98 s at 8,192, 3.84 s at 16,384; 131,072 did not
  finish in minutes). The turn paths cut text to 8,000 characters first (about a second at
  worst); the spool import hands it a record line of up to 16 MiB, so a hand-made line could hold
  a replay for hours. Not fixed in this wave: it is older code in the safety module and deserves
  its own task with proofs; F5 bounds the need line's path; the rest goes on the sweep list with
  these measurements.
- **Rulings on the author's questions:** "phone lines" in F4 keeps HR-4's definition; the F5
  bound is 8,192. A different implementer (opus) has the round; it may not touch `tests/`.
- **Sweep B, fix round 1 committed** (`82a286d` the tests, `912384e` the code and the record
  `stages/05_implement/output/2026-11-17-sweep-b-round1-fixes.md`; the implementer's own claims,
  not a verdict): breakers serialised by an exclusive breaker file keyed by the dead holder's
  token, with up to three levels for crashed breakers, nothing renamed or linked back; the
  release waits for the spool's write queue, seals it, and keeps the lock with one warning line
  (`spool_start_lock_kept`) if the bound passes; chat writes `var/spool-chat` and ignores
  `SPOOL_DIR`; the refusal lines reworded and the host printed only for another host; the staged
  file always removed; the rewrite lock's proof pid-only. Its named test set: 92 files, 1,458
  tests passed, 65 fixtures; 31 mutations, 30 killed. **Four existing assertions changed on
  rulings B2, B4 and B5** (three in `sb1_brain_spool_lock`, one in `sb1_spool_lock_processes`:
  the refusal wording and the pinned source line of the release). Decided by the implementer
  without a ruling, for the reviewer to judge: the same serialised break applied to the rewrite
  lock; the spool sealed at release, so a capture reaching it later is refused and its words are
  lost (it was already logged as abandoned); a spool that cannot say it is idle keeps the lock.
  The lane's first reviewer (who wrote none of it) checks the round on a fresh copy.
- **Sweep A, fix round 1: proofs frozen** (`c523fd0` on `rebuild/sweep-a`; record
  `stages/04_failing_proof/output/2026-11-17-sweep-a-round1-fix-proofs.md`): 93 tests, 56 failing
  today. Two rulings made on the author's questions before the freeze, each with its own proofs
  (the rule of D-063): a reason or category outside the closed set reaches neither the audit row
  nor the log line, with retries unchanged; an event's `type` is read exactly once. No test for
  two of the review's survivors, by the author's reasoning, accepted: no real sequence reaches
  the mode guard of the fixed line with nothing said (registered as defence in depth), and the
  "only after the model was asked" flag is equivalent in effect. A different implementer (opus)
  has the round; it may not touch `tests/`.
- **Sweep A, fix round 1 committed** (`6b9d42b`; `git diff c523fd0 -- tests` printed nothing;
  record `stages/05_implement/output/2026-11-17-sweep-a-round1-fixes.md`; the implementer's own
  claims): one read point for every model event (`type` once, then only the field that kind
  needs; `name` and `id` once each); a refused call whose name was not a string records a fresh
  empty object and its arguments are not read at all; the reasons and categories are `as const`
  lists the types are derived from, checked with a `Set` where the loop builds the outcome, so
  the audit row and the log line are both covered. The round's 93 tests and the lane's 138 pass;
  65 fixtures. Its broad run failed one test, EC-10a at its 30 s hang guard (load average about
  97; passes alone): the guard already raised in the sweep B lane, which is why sweep B merges
  first. The lane's first reviewer checks the round on a fresh copy.
- **Merge order decided:** sweep B first (it carries the raised hang guards), then sweep A, then
  the HR lane; each lane is brought up to date with `k1/kernel` before its own whole gate, run
  alone, so the later lanes are gated with the earlier ones already in.
- **Sweep B, the check of fix round 1** (filed in the lane as
  `stages/07_review/output/2026-11-17-sweep-b-round1-check.md`, `490e34c`): approved with fixes.
  Closed: SBR-1 as reported (0 rounds with two holders in 2,500 in-process rounds of six takers
  and in 45 rounds of six real processes; seven gated attacks never removed a live lock), SBR-3
  to SBR-6, SBR-8, SBR-9. **Not closed: SBR-2.** Two new High: **SBC-1** the seal added in round
  1 throws away a lead's words that the code before it saved (a capture try still running
  upstream of the spool at close is refused once sealed; run on both versions: the spool is
  empty on the new code, the words land on the old); **SBC-2** one transient read error in a
  breaker, with a crashed breaker's file present and three takers in a narrow window, ends with
  two holders (reproduced with gates and one injected EIO). Low: SBC-3 two refusal lines point
  at the wrong file; SBC-4 a crashed breaker's files are never cleaned up (they block nothing);
  SBC-5 one check unpinned. The four changed assertions were judged justified.
- **Rulings for sweep B's fix round 2, the last this lane gets (FOR BOBBY TO CHECK):**
  **C1 the seal is removed:** nothing at shutdown may refuse a spool write and lose a lead's
  words (invariant 7: a late line landing is tolerated by design, a lost lead is not; the
  coordinator had accepted nothing about a seal, the round 1 implementer added it). The lock is
  released only when the spool's queue is idle and no capture try is outstanding upstream (a
  busy keeper entry, a session queue, a running sweep tick), waited for under the one bound;
  when the bound passes, or when the app cannot tell, the lock is kept, one line is logged, and
  the late write still lands. C2 a breaker removes passed-over files only when its break is
  `broken`, and a failed read of the lock is never "changed". C3 the two lines corrected. C5 the
  pin. SBC-4 goes to the runbook. The round 1 implementer has the round, tests first; the same
  reviewer checks it. If that check still finds a High, the lane stops there by the rulebook's
  loop rule and the lock is not merged in this wave.
- **Sweep A, the check of fix round 1** (filed in the lane as
  `stages/07_review/output/2026-11-17-sweep-a-round1-check.md`): approved with fixes; SAR-1 to
  SAR-5 all closed (each event field read exactly once, also on a Proxy event; arguments of a
  refused call never read; exact set membership for the audit row and the log line; the old and
  the new loop compared on 46 cases, 45 identical and the one difference the intended one). New,
  all Low, none with a path from the real adapter: SAC-1 a text delta's `text` is read once but
  not type-checked (`undefined` is spoken as "undefined"); SAC-2 `error_class` is still the
  thrown error's own name (already a registered limit); SAC-3 a test gap (membership through
  `String(value)` passes the frozen tests). 15 mutations of the new code, 10 killed, one
  survivor that matters (SAC-3).
- **Ruling (FOR BOBBY TO CHECK): sweep A gets no second fix round.** The reviewer says none of
  the three blocks the merge if registered. SAC-1, SAC-2 and SAC-3 are registered in
  `docs/limitations.md` and go on the sweep list (a type check on the text delta with its test;
  the membership pins for a `String` object, an array, an object with `toString` and a Proxy;
  the error class as a closed set). The lane's review is complete at `6b9d42b`.
- **Sweep A prepared for its gate:** the three raised hang guards brought into the lane by a
  cherry-pick of `f9b9688` (`06840cb`; the same change arrives again with sweep B and merges as
  identical), then `k1/kernel` merged in (`eaa3d0b`, session-log commits only). The coordinator
  is running the whole gate there (load average 82 to 98 at the start: the HR implementer's last
  runs, sweep B's round 2 and the other session's lane are running; a load-only failure will be
  re-run, not argued away). **Merge order changed:** sweep A first, since sweep B is in its
  second fix round.
- **The HR lane, fix round 1 committed** (`c951aab`; `git diff 018a0a5 -- tests` printed
  nothing; no migration; record `stages/05_implement/output/2026-11-17-w2-hr1-round1-fixes.md`;
  the implementer's own claims): the call's own contact is read `FOR UPDATE` before any check
  that protects a confirmed value (the lock order is now: the call row, the number's advisory
  lock, the call's own contact, the number's other holder, plain writes); an earlier attempt's
  capture is never applied after a later attempt of the same session (the record's attempt is
  written on the import and merge audit rows); the digit words are read from own keys and no
  read-back is offered for a candidate that is not digits; the withdrawn flag only for a
  captured number; the need summary cut to 8,192 characters first. The round's 69 proofs pass
  (59 and 10 on PostgreSQL); its broad run 228 files and 2,673 tests; 65 fixtures; all
  PostgreSQL proofs 24 files and 107 tests on the final tree. **An earlier full PostgreSQL run
  failed two spend-cap proofs from load alone** (CAP-7 at the 90 s bound; CAP-12 (b) on a check
  that depends on timing; both pass alone): not this lane's, registered for the sweep list as
  tests that load can fail (D-058).
- **Decided by the implementer with no proof, sent to the reviewer to reproduce or refute:**
  `withdrawCallPhone` now also reads the contact under a row lock (the same stale read as
  H1R-1, by its reasoning). If the race is real, a test author pins it before the merge (the
  rule of D-063). Found and not changed: the spoken-email parser and the number-word classifier
  also look words up in plain objects ("constructor" again); the reviewer is asked to run and
  rate them.
- The lane's first reviewer checks the round on a fresh copy, with a mutation sweep of the new
  code and an attack on the new lock order.

## 2026-11-18 (the same session, after the machine slept)

- **The computer slept from 15:27 on 2026-11-17 to 12:15 on 2026-11-18** (the power log: a
  low-power sleep with the battery at 1 percent, then a wake from hibernation). Everything in
  flight was frozen for 21 hours: sweep A's gate, the HR lane's check, sweep B's second fix
  round.
- **Sweep A's gate of 2026-11-17 is VOID, not a result:** it ran across the sleep (vitest's own
  duration: 76,066 s) and ended with 5 tests failed in 4 files, four of them at the 90 s test or
  hook bound that the sleep ran out (one test shows 74,892,393 ms) and one assertion in a file
  whose other test timed out the same way. Simulation 65 fixtures, boundaries, and the
  PostgreSQL proofs (19 files, 90 tests) had exit 0 after the wake. Nothing is concluded from
  it. The gate was started again at 12:20 on the same commit (`eaa3d0b`), the worktree clean.
- State found after the wake: all three worktrees as left (`hr1` at `c951aab` clean, `sweep-a`
  at `eaa3d0b` clean, `sweep-b` at `490e34c` with its second fix round uncommitted and in
  progress); the test cluster running; the battery at 100 percent on mains. The app was asked to
  keep the computer from idle sleep while this session works (it does not stop a closed lid or
  an empty battery).
- **Sweep B, fix round 2 committed** (`dd770d9` the tests, `9110cf6` the code and the record
  `stages/05_implement/output/2026-11-17-sweep-b-round2-fixes.md`; the implementer's own
  claims): the seal deleted, nothing refuses a spool write; a new counter of capture work
  outstanding (every session queue item from enqueue to settle, every sweep, the finalize and
  the session's own turns); the lock released only when the spool is not writing and that count
  is zero, else kept with one line; a breaker removes passed-over files only on `broken`, a
  failed read gives a new outcome `unreadable`, never `changed`; two new refusal reasons
  (`starting`, `breaker_files`). 22 mutations, 21 killed (the survivor judged equivalent). The
  seal's tests of round 1 were replaced, and four expectations of the serialised-break tests
  changed with the new reasons (listed in the record). Its named set exited 1 on one existing
  test it did not touch: `tests/unit/cli/ci_local.test.ts`, the "grandchild" test, which gives a
  child 500 ms of real time to print a pid ("expected NaN to be greater than 0" at a load
  average of 78 to 94; 116 of 116 alone). Registered for the sweep list as a test that load can
  fail (D-058); not this lane's.
- The lane's reviewer has the round 2 check, on a fresh copy, with one question to answer
  plainly if anything is still open: merge the lock with it registered, or hold the lock out of
  this wave.
- **Sweep A's whole gate passed, alone, at `eaa3d0b`** (run by the coordinator in the worktree,
  12:20 to 12:26, the worktree clean): `pnpm check` exit 0, 427 files, 7,481 tests passed and 1
  skipped; `pnpm sim:all` exit 0, 65 fixtures; `pnpm boundaries` ok; `pnpm test:pg` exit 0, 19
  files and 90 proofs.
- **Sweep A merged into `k1/kernel` as `840e3ce`** (`--no-ff`, the lane brought up to date
  first; `import boundaries: ok` on the merged tree).
- **The recorded gate on the merged tree passed** (`docs/status/gate_runs.jsonl`, commit
  `840e3ce`, complete): 427 files, 7,481 tests passed and 1 skipped, 65 fixtures, 339 commits
  scanned with no leaks, audit passed (0 production vulnerabilities; 1 at the high level in the
  whole tree, as the job reports it and passes), 19 files and 90 PostgreSQL proofs. Tested in
  simulation on this computer only.
- **The HR lane, the check of fix round 1** (filed in the lane as
  `stages/07_review/output/2026-11-17-w2-hr1-round1-check.md`, `0174a35`): approved with fixes.
  H1R-1, H1R-2 (for records the code produces) and H1R-3 closed, each re-run by the reviewer;
  H1R-4 and H1R-5 closed; H1R-6 pinned; H1R-7 and H1R-8 registered. The implementer's unproven
  lock in the withdrawal (its decision 8) is right and the race is real: on the round's base the
  move and a withdrawal on the same contact leave it with no number at all. New, all Low: H1C-1
  a new deadlock between an erase and a withdrawal that matches nothing (nothing half-written);
  H1C-2 four paths with no proof (22 mutations of the new code, 10 killed; the four survivors
  that matter: the number lock taken after the own-contact lock, no number lock in the settle
  path, no row lock in the withdrawal, the lowest attempt kept instead of the highest, which
  puts the card digits back on a contact); H1C-3 spool lines with no attempt, equal attempts,
  attempts over the cap, or a call imported before this change can still keep the digits (the
  writer never produces the first three; nothing is deployed); H1C-4 a spoken email holding
  "constructor" is refused (fails closed). The lane's earlier proofs still pass (226 tests in 17
  files; all PostgreSQL proofs, 24 files and 107 tests).
- **Rulings (FOR BOBBY TO CHECK):** decision 8 is ruled in; **the four missing proofs are
  written as pins before the merge** (the rule of D-063), by the lane's test author, each shown
  to fail under its mutation; no code change, so no further implementer round. H1C-1, H1C-3 and
  H1C-4 are registered.
- **Pushed:** `k1/kernel` fast-forwarded on the remote from `84da166` to `4c6b086` (D-047), after
  the recorded gate at `840e3ce`; the two commits after it are the gate line and this log.
- **Sweep B, the check of fix round 2** (filed in the lane as
  `stages/07_review/output/2026-11-18-sweep-b-round2-check.md`, `a7d3318`): approved with fixes;
  the reviewer's advice is to merge the lock in this wave. SBC-1 closed (the late capture's
  words land, the lock is on disk when close returns, one kept line, no code path refuses a
  spool write); SBC-2 closed (the injected read error on `lstat` and on `readFile`: one holder);
  SBR-1 closed (0 rounds with two holders in 2,000 rounds of six in-process takers, in 2,000
  more with a crashed breaker's file present, and in 30 rounds of six real processes); SBR-2
  closed; SBR-3 to SBR-6, SBR-8, SBR-9 closed; SBR-7 registered. New, all Low, each failing
  closed on the lock and none losing a lead: **SBD-1** a start stream closed before it is read
  leaves the capture count above zero for the life of the process, so every later shutdown waits
  the 10 s bound and keeps the lock (reproduced in process; not triggered over real HTTP in
  three abort variants; a one-line fix in `live_calls.ts`); SBD-2 a crashed breaker whose pid
  was reused refuses every start as "starting" with a line that does not say what to do then;
  SBD-3 one unpinned path of the counter (the code is correct).
- **Ruling (FOR BOBBY TO CHECK): the lock merges with SBD-1 to SBD-3 registered.** The lane has
  had its two fix rounds (the limit); no High is open; holding the lock out would leave two
  brains able to share one spool directory, which is worse than any open finding. SBD-1's one
  line with its pin, SBD-2's sentence and SBD-3's test go on the sweep list as the first items.
- **Sweep B prepared for its gate:** `k1/kernel` (with sweep A) merged into the lane cleanly
  (`849ea05`); the coordinator is running the whole gate there (load average 4 at the start).
- **Sweep B's whole gate passed, alone, at `849ea05`** (run by the coordinator in the worktree,
  12:40 to 12:46, the worktree clean): `pnpm check` exit 0, 445 files, 7,584 tests passed and 1
  skipped; `pnpm sim:all` exit 0, 65 fixtures; `pnpm boundaries` ok; `pnpm test:pg` exit 0, 20
  files and 91 proofs.
- **Sweep B merged into `k1/kernel` as `ae24be2`** (`--no-ff`, the lane brought up to date
  first; `import boundaries: ok` on the merged tree). Its recorded gate is taken together with
  the HR lane's, on the final merged tree; not pushed yet.
- **The HR lane's four pins committed** (`eb2b6d5`; record
  `stages/04_failing_proof/output/2026-11-18-w2-hr1-round2-pins.md`): each passes on the fixed
  code and fails under its mutation (the withdrawal racing the move: "A keeps N as its raw
  number: expected null"; the number lock after the own-contact lock: "[ 'ok', 'failed: 40P01'
  ]"; no number lock in the settle path: "the line owner's confirmed save: expected 'failed:
  40P01' to be 'saved'"; the lowest attempt kept: "card digits stored: contacts:
  411111111111"). The default-country variant of the attempt pin cannot fail under its mutation
  (the twelve digits never parse there); the shipped-configuration test is the one that holds
  it. No code change, no existing test edited. The lane's review is complete.
- **The HR lane brought up to date with `k1/kernel`** (both sweeps): an automatic merge with no
  conflict (`0bea45a`). The two files changed on both sides were read by the coordinator:
  `session_core.ts` holds both new fields (344 lines), `spool/port.ts` holds the record's
  `phone_withdrawn` and the spool's `idle` and `writing`. A clean automatic merge is not a
  correct one: the lane's whole gate is running on the merged lane now.
- **The HR lane's whole gate passed, alone, at `0bea45a`** (run by the coordinator in the
  worktree, 12:46 to 12:52, the worktree clean, both sweeps merged in): `pnpm check` exit 0, 459
  files, 7,755 tests passed and 1 skipped; `pnpm sim:all` exit 0, 65 fixtures; `pnpm boundaries`
  ok; `pnpm test:pg` exit 0, 26 files and 111 proofs.
- **The HR lane merged into `k1/kernel` as `0590587`** (`--no-ff`, the lane brought up to date
  first; `import boundaries: ok` on the merged tree). HR-1, the High finding wave 2 was held open
  for, is closed and merged.
- **The recorded gate on the final merged tree passed** (`docs/status/gate_runs.jsonl`, commit
  `0590587`, complete): 459 files, 7,755 tests passed and 1 skipped, 65 fixtures, 348 commits
  scanned with no leaks, audit passed, 26 files and 111 PostgreSQL proofs. Tested in simulation
  on this computer only: never a real model, a real call, hosted CI or a deployed database.
- **Pushed:** `k1/kernel` fast-forwarded on the remote from `4c6b086` to `8dc83ef` (D-047), after
  the recorded gate at `0590587`; the commits after it are the gate line and this log. All three
  lanes are merged, gated and pushed.
- **The closing documents pass started** (one sonnet writer in the documents lane `var/wt/docs`,
  brought up to date with `k1/kernel`; it edits only `docs/limitations.md`,
  `docs/runbooks/operations.md`, `README.md`, `CONTEXT.md` and `knowledge/decisions.md`, from a
  fact sheet the coordinator wrote: the final status of every finding, the limits to register,
  the sweep list, and decisions D-064 to D-070). Wave 2 is not called closed before it is
  spot-checked and merged.
- **The closing documents pass merged** (`4a6cfe6` in the documents lane, merged as `7b4bd3d`;
  five files, 682 lines added and 76 removed): `docs/limitations.md` (a dated section "2026-11-18:
  wave 2 closed" with the merges, the gates, the rules in force per lane, the findings closed by
  id and every registered limit; HR-1 to HR-4, CR3-1 and CR3-2 restated as closed; the sweep list
  rewritten), `docs/runbooks/operations.md` (section 5 corrected; a new section 5a on a start
  refused because of `brain.lock`, with the seven refusal lines quoted from the code, the breaker
  files, the kept lock, containers, the schema refusal; the chat's spool directory), `README.md`,
  `CONTEXT.md`, decisions D-064 to D-070. Spot-checked by the coordinator: the refusal lines
  against `src/cli/brain_spool_lock.ts`, the gate counts against the recorded lines, the
  decisions, a scan of the added lines for host names, paths and addresses (none). Two
  corrections by the coordinator: the push state (the writer could not know it) and a stale count
  of PostgreSQL proof files in the README. The writer found two slips in the coordinator's fact
  sheet and wrote the documents from the code instead: `spool:replay` takes `--dir`, it does not
  read `SPOOL_DIR`; sweep B's SB-2 added pins, the code check already existed (`0a493dc`).
- **Wave 2 is closed (D-070, under D-022).** The layer: tested in simulation on this computer;
  never a real model, a real call, hosted CI, a deployed database, a container or Linux.
- **Housekeeping:** the four scratch databases named in the resume prompt were dropped
  (`dbedge_084a7836812adeb5`, `dbedge_410adace0df8aa97`, `w1_39c9706eaaf1b77d`,
  `w1_85765d254772426e`; none had a connection and no test process was running). Two others not
  named there were left (`dbedge_06c3d334022d7f31`, `dbedge_d3683766de8af6e7`): not this
  session's to judge. **The test cluster was left RUNNING** at the other session's request (its
  lane's gate needs it; it stops it). `docs/sessions/RESUME-PROMPT.md` is rewritten for this
  state. The lanes' worktrees and local branches are left in place, merged.

## Status at the end of this session (2026-11-18)

- Status: `done-unverified` at the simulation layer (wave 2 closed, D-070; nothing has met a
  real model, a real call, hosted CI or a deployed database).
- Merged and pushed on `k1/kernel`: sweep A `840e3ce`, sweep B `ae24be2`, the HR lane `0590587`,
  the documents pass `7b4bd3d`.
- Last recorded green gate: `0590587` (459 files, 7,755 tests passed and 1 skipped, 65 fixtures,
  348 commits scanned with no leaks, audit passed, 26 files and 111 PostgreSQL proofs). The
  commits after it are documents, the gate line and this log.
- Reviews: the HR lane not approved, then approved with fixes after one fix round and four pins
  (three High closed); sweep A approved with fixes, one fix round, three Low registered; sweep B
  approved with fixes three times, two fix rounds, four High closed along the way, three Low
  registered.
- Decisions of this session, each FOR BOBBY TO CHECK: D-064 to D-070.
- The main tree is free for the other session's lane (`rebuild/ui`).
- Only Bobby: hosted CI billing; a spend-capped model key no agent reads; voice and messaging
  accounts; `.env.example`; the weekly review for 2026-W46.
- Next: `docs/sessions/RESUME-PROMPT.md`.
