# Wave 3, task 2a: independent review

- Reviewed: commit `be0ddc0` on `w3/policy` (base `e1ac067`), 9 files, +600/-26.
- Reviewer wrote none of it. All probes ran in a copy of the tree at that commit
  (`git archive be0ddc0`), with `node_modules` symlinked from the lane. The lane was not modified
  and nothing was run inside it. No `.env*` file was opened.
- Date: 2026-11-21. Layer of every claim below: **tested in simulation, in-process, on one Mac**.

## Verdict: APPROVED WITH FIXES

The gate itself holds. I could not get a real call answered with `scheduling.enabled: true`:
`buildBrainApp` has one caller in `src/`, that caller goes through `prepareServices` with
`serves_real_calls: true`, the flag is a required `boolean`, the configuration path has no
environment override, and the configuration is read once at start. Driven through the real top
level of `src/cli/brain_server.ts`, the refusal prints one line on stderr, nothing on stdout,
exits 1, closes the database before the line and leaves no `brain.lock`.

What needs fixing is around it: the source-reading wiring test can be fooled three ways
(T2A-1), nothing pins the entrypoint's own refusal path (T2A-2), and the refusal comes after the
spool lock is taken and the database is opened and migrated, which the runbook's words deny
(T2A-3). T2A-1 to T2A-3 should be fixed before task 2a is closed; T2A-4 before task 3a adds the
first real coercion; the rest are Low.

## What was run

| Check | Result |
|---|---|
| The two new test files | 2 files, 21 tests, pass |
| `pnpm lint` | exit 0 (995 files) |
| `pnpm typecheck` | exit 0 |
| `pnpm boundaries` | **not evaluable in the copy**: 638 violations, every one naming the lane's `node_modules` (the symlink resolves outside the copy: `package-untrusted` 121, `public-no-code-loading` 375, `unresolved` 141, `unparseable` 1). No violation names a `src/` rule on its own. Not a finding against the commit; it has to be run in the lane by the coordinator. |
| Existing tests of the touched files, fixtures and evaluation suites: `tests/integration/cli/{chat,sb1r1_chat_own_spool,w2_13b_chat_refused,server_start,env_requirements,run_cli_exit}.test.ts`, `tests/integration/http/brain_server.test.ts`, `tests/unit/cli/sb1_brain_spool_lock.test.ts`, `tests/unit/config/`, `tests/unit/automations/registry.test.ts`, `tests/e2e/fixtures.test.ts`, `tests/integration/evals/`, `tests/unit/evals/scenarios_and_demo_business.test.ts` | 31 files, 659 tests, pass. 11 fixture files under `tests/e2e/fixtures` enable scheduling and still run. |
| `tests/unit/receptionist/w2_r3b_caps_counting.test.ts` (a re-parse site named by W3P-15) | pass; it passes a raw document |
| Real `main` of the brain, in-process (probe below) | refusal clean; see "The real entrypoint" |
| `coerced` injection, 14 shapes (probe below) | all refused |
| 21 mutations of my own | 8 killed, 12 survived, 1 stopped by the type checker only |

Probe files (in the review copy, not in the lane):
- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/t2a-review-6hbLpkcC/tests/probe_t2a/real_main.test.ts`
- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/t2a-review-6hbLpkcC/tests/probe_t2a/real_main_assert.test.ts`
- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/t2a-review-6hbLpkcC/tests/probe_t2a/inject.test.ts`
- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/t2a-review-6hbLpkcC/.probe/mut.py` (the mutation runner)
- Raw outputs: `probe_out.txt`, `inj_out.txt` in the same directory.

## The real entrypoint (attack 2)

`main` is not exported, so the probe imports `src/cli/brain_server.ts` with `process.argv[1]`
pointing at it: the module's own last statement runs (`runCli` + `refuseSchemaBehind` +
`refuseSchedulingNotReady` + `main` + `serve`), with the real spool adapter on a temp directory,
the real `openDatabase` on an embedded database in a temp directory, the real configuration
loader and the real `flushAndExit`.

Replaced, and why: `resolveLiveModel` (a real one needs a provider key); the value of
`DEFAULT_BUSINESS_CONFIG_PATH` (to point at a temp YAML file); `buildBrainApp` (a stub that
counts calls and never listens, so no server is ever started); `process.exit` and the two
`write`s (to observe them). `BRAIN_API_TOKEN` was set to a fixed placeholder string in the test
process, as `tests/integration/cli/env_requirements.test.ts` does; nothing ever listened with it.
This is not a real child process: SBR-7 stays open for the stop sequence.

Observed with `scheduling.enabled: true` (and a business name in the file):

- stderr: exactly one line, `brain: refusing to start. ` + `SCHEDULING_NOT_READY_LINE` + line break.
- stdout: nothing. No stack frame. The business name from the file is not printed.
- Order of events: `db:open`, `db:close`, the line, the flush, `exit(1)`. `brain.lock` did not
  exist at the moment of `exit`; the spool directory was empty afterwards.
- `buildBrainApp` was not called. Control run with scheduling off: it was called once.
- **The spool directory and the database directory both existed afterwards**: the lock was taken
  and released, and the database was opened and migrated, before the configuration was read
  (T2A-3).

## Findings

### T2A-1 (Medium): the wiring test can be fooled in three ways

Evidence (each mutation leaves the two new files at 21 passed; `tsc` clean for all three):

- **R1.** In `brain_server.ts`, the call's arguments become
  `// serves_real_calls: true,` on one line and `serves_real_calls: false,` on the next. The
  regular expression `/\bserves_real_calls: true,/` is satisfied by the comment. The brain then
  starts with scheduling enabled and only warns.
- **R3.** A new `src/cli/brain_two.ts` with
  `import { buildBrainApp as makeApp }` and `makeApp(deps)`. The "no other file under src/ builds
  the brain app" test looks for the text `buildBrainApp(` and does not see it.
- **R4.** A new file that calls `buildBrainApp (deps)` with a space. Same test, same miss.

(R2, a spread `...{ serves_real_calls: false }` after the `true`, also passes the tests; only
`tsc` stops it, with a duplicate-property error.)

The test also fails falsely on harmless text (a comment containing `prepareServices(` or
`buildBrainApp(`, any `config:` key in either file). That direction is fail-closed and only a
nuisance.

Exact fix, in this order of value:

1. Add a behavioural test of the real entrypoint, in the form of my probe
   (`real_main.test.ts` + the assertions of `real_main_assert.test.ts` folded into it). It kills
   R1 (the app is built, no line, shown below as P1) without reading any source.
2. Replace the "no other builder" text search by a rule on the import graph: in
   `scripts/check_import_boundaries.ts`, only `src/cli/brain_server.ts` may import
   `src/http/brain/app.ts` from under `src/`. A renamed import or a space cannot pass that.
3. If the source-reading test is kept, read the syntax tree, not the text: with the `typescript`
   package, find the one `prepareServices` call, require its argument to be an object literal
   with exactly one `serves_real_calls` property whose initializer is the `true` keyword, and no
   spread element.

The stronger design, for task 7 to consider since it rewrites this function anyway: make
`BrainAppDeps.services` a branded type that only `prepareServices` and one named test/simulator
helper can produce, so the type checker holds the rule instead of a test.

### T2A-2 (Medium): nothing pins the entrypoint's own refusal path

Evidence (the two new files stay at 21 passed):

- **R15.** `serve`'s catch returns quietly on `SchedulingNotReady` after closing. The brain then
  exits 0 with no line at all: an operator sees a brain that "started" and is not there.
- **R16.** `main`'s catch skips `releaseAfterLastWrite` for `SchedulingNotReady`. The refusal
  then leaves `brain.lock` behind.
- **R11.** The default `exit` of `refuseSchedulingNotReady` only sets `process.exitCode`.

The unit tests of `refuseSchedulingNotReady` inject `stderr` and `exit` and a `main` that throws
by itself; none goes through `main` and `serve`. The runbook says so ("no test starts the real
`pnpm brain` process"), but the two properties the task was asked to guarantee (exit non-zero
with the line; database and lock released) are the ones left unpinned.

My probe kills both: with R15 and with R16 applied, `real_main_assert.test.ts` fails (P15, P16);
with no mutation it passes (P0).

Exact fix: the same test as T2A-1 fix 1, asserting: stderr is exactly the one line; stdout empty;
`exit` called once with 1; the database handle closed before the line; no `brain.lock` at exit;
`buildBrainApp` not called; and the control (scheduling off) builds the app once. It needs no
key and no `.env`.

### T2A-3 (Medium): the refusal comes after the lock is taken and the database is opened and migrated; the runbook says otherwise

Evidence: `brain_server.ts:96` takes the spool lock, `:127` opens the database, and only then
`:133` reads the configuration. `openDatabase` migrates before it returns unless
`DATABASE_MIGRATE=off` (`open_database.ts:119-120`). In the probe both the spool directory and
the migrated database directory exist after a refused start. `takeBrainSpoolLock` also takes over
the lock of a provably dead brain (`start_lock.ts:150`) and the refusal then releases it. So a
brain that is going to refuse has, by then: created the spool directory, possibly broken a dead
holder's lock, connected to the database and applied schema migrations to it.

No audit row and no business row is written, and nothing listens: the part of the claim that
matters for a caller is true. But the runbook step 8 says "before anything is written", and the
comment at `brain_server.ts:132` says "before anything is written". For the schema that is not
true. Reading the configuration needs neither the lock nor the database.

Exact fix (either; the first is right):

1. Split `prepareServices`: a synchronous `loadCallConfig({ config_path, serves_real_calls, warn, load? })`
   that loads and refuses, called in `main` after the model-provider and spool start-up checks
   and **before** `takeBrainSpoolLock`; and the audit step, which stays in `serve` after the
   database is open and takes the loaded configuration. A bad configuration (`ConfigError`) then
   also stops before the lock and the database. Chat calls both in a row.
2. Or keep the order and correct the words in the runbook and the comment: "after the spool lock
   is taken and the database is opened and, unless `DATABASE_MIGRATE=off`, migrated; before any
   row is written and before the brain listens".

### T2A-4 (Low now, must be fixed before task 3a): nothing limits what a note's `from` and `to` can carry

Evidence: `CoercionNote` is three `string`s; the limit ("the setting's own keywords, never free
text") is a comment (`business.ts:262-267`). `auditConfigCoercions` writes `from` and `to` into
`audit_events.data` as they are. Design 5.2 coerces an *unreadable* value too: the natural
implementation in task 3a puts the raw text from the file in `from`, and that text is whatever
somebody typed (a name, a phone number, a key pasted on the wrong line). `recordAudit`'s own
contract (`audit.ts:5-9`) forbids that. The warning line is safe (paths only); the audit row is
not.

Exact fix: enforce it where the row is written. In `auditConfigCoercions`, before the
transaction, refuse (throw, so the start fails closed) any note whose `path` does not match
`^[a-z_]+(\.[a-z_0-9]+)*$` or whose `from`/`to` does not match `^[a-z0-9_]{1,40}$`; and give task
3a the rule that an unreadable value is noted as the keyword `unreadable`, never as its text.
One test: a note with `from: "call 555 0100"` writes no row and rejects.

### T2A-5 (Low): properties stated in the code that no test holds

Survivors, all with 21 passed (87 for R7, which also ran `tests/e2e/fixtures.test.ts`):

| Mutation | What is unpinned |
|---|---|
| R5: rows written without the transaction | "All of them or none" (`config_audit.ts:50`). Needs a test where the second insert fails and no row remains. |
| R7: the simulator runner's `auditConfigCoercions` call removed | The plan's reason for touching `runner.ts`. Cannot fail until a fixture coerces; task 3a's `self_service_value_coerced` scenario must assert the audit row. |
| R8: chat calls `prepareServices` before `migrate` | Harmless today (no note, no database access); with the first note the chat would fail on a new database. |
| R10: the brain's `warn` is a no-op | The coercion warning reaching the brain's log. |
| R20: the chat's `warn` drops `chat: warning: ` and the line break | The runbook quotes that prefix; nothing checks it. |
| R17: one shared array for every parsed configuration | `coerced` is not frozen (`Object.isFrozen` false in the probe); a caller with a cast could add a note to it. Freeze the list and each note in the transform. |

Exact fix: the first, fourth, fifth and sixth are small tests or one `Object.freeze` now; the
second and third belong to task 3a and should be written into its step 1.

A database failure during the start-up audit: by reading, the error leaves `prepareServices`,
`serve` closes the database, `main` releases the lock and `runCli` exits 1. Fail closed. Not
tested, and not reachable today (an empty list touches no table).

### T2A-6 (Low): the words

- True for every configuration that triggers it today: yes. The rule fires on
  `scheduling.enabled` alone, and with it enabled `book_appointment` books on agreement.
- "the call server **cannot** take bookings yet ... a real call **would** book any appointment":
  the two halves pull against each other; "cannot" reads as "is unable to". Suggested:
  "...but the call server must not take bookings yet: appointment types are not built, so a real
  call would book any appointment without the owner's rule for it."
- The chat prints the same sentences as a warning, ending in the instruction to set the flag to
  false. For a chat that is advice, not a need; acceptable for a line that task 7 deletes.
- The file name is fixed text while `config_path` is a parameter: fine while both callers pass
  the shipped path; the wiring test does not check that they do (a brain started on another path
  would name the wrong file).
- Consistent with the other refusals (`brain: refusing to start. ...`, one line, exit 1). The
  runbook quotes it word for word and a test holds that (a changed word fails it).
- The runbook's "before anything is written": see T2A-3.

### T2A-7 (Low, a recommendation): rows repeated at every start

Today no row can be written. From task 3a on, every start writes the same rows again; under a
supervisor's restart loop that is one set per restart, without bound, in an append-only table.
Recommendation: keep "what this start coerced" as the meaning, but make it change-driven: write a
note's row only when the newest `config_value_coerced` row for the same `path` has a different
`from` or `to` (or there is none). The warning line still appears at every start. Decide it in
task 3a's plan, with a test for "second start, same file: no new row" and "file changed: one new
row".

### T2A-8 (Low, already there before this commit, confirmed): a bad business configuration stops the brain with no path and no key

Evidence (probe, third case: an unknown key in the file): stderr is `brain: failed: ConfigError`
followed by ten stack-frame lines; the failing path and key that `ConfigError.message` carries
are never printed. `runCli` treats `ConfigError` as a programming error. It was the same before
(the old `loadBusinessConfig` call sat in the same `try`), but this task makes the configuration
a start-up gate, so an operator now meets it more often. The database is closed and the lock
released on this path too.

Exact fix (a follow-up, not this task): `ConfigError` carries its failing paths; a wrapper like
`refuseSchemaBehind` prints `brain: the business configuration is invalid: <paths>` and exits 1
with no frames. Paths and key names only, not the messages: one of them quotes configured
currency codes.

### T2A-9 (Information): natural exit in `refuseSchemaBehind`, forced exit here

Confirmed by reading. `refuseSchemaBehind` sets `process.exitCode` and returns; that is safe
there because `openDatabase` closes its handle before it throws. The scheduling refusal exits
through `flushAndExit` after the database is closed and the lock released, so it does not depend
on nothing else holding the process open. The forced exit is the more robust of the two. No
change asked; R11 shows the choice is unpinned (covered by T2A-2's test if it asserts `exit(1)`).

### T2A-10 (Information)

- `docs/limitations.md` has no dated row for this refusal; the plan gives that to task 9.
- `coerced` cannot be injected: 14 shapes tried through the real loader or parser (top-level
  key, nested key, `__proto__` plain and quoted, `constructor.prototype`, YAML merge keys under
  1.2 and 1.1, an explicit map tag, an inherited property, a JSON `__proto__` own key, an already
  parsed configuration, an array document, a duplicate key). All refused; `Object.prototype` not
  polluted; an empty document loads with an own, empty list.
- The exported `businessConfigSchema` is untouched: the diff adds lines only after its
  definition, its output has no `coerced`, and it still refuses a parsed configuration. Putting
  the transform on the exported schema fails `tests/unit/automations/registry.test.ts` (R12b), so
  the implementer's deviation is right and is held by a test.
- Re-parsing a parsed configuration is refused, and no caller does it: every
  `parseBusinessConfig(` call in `src/`, `tests/` and the two sites W3P-15 named passes a raw
  document; the one cast (`tests/unit/receptionist/w2_r3_spend_bound.test.ts:268`) spreads a
  parsed configuration and keeps the list.
- No test in the two new files depends on time. Every test of the integration file opens an
  embedded database in `beforeEach`, including the six that only read text; slow under load, not
  wrong.

## Mutation table (mine; none repeats the implementer's twelve)

Tests run for each: the two new files, plus the file named in the row.

| # | Mutation | Result |
|---|---|---|
| R1 | brain: `serves_real_calls: true,` only in a comment, real value `false` | **SURVIVED** (T2A-1) |
| R2 | brain: `true`, then a spread that sets `false` | tests pass; stopped by `tsc` only |
| R3 | new `src/cli` file builds the app through a renamed import | **SURVIVED** (T2A-1) |
| R4 | new file calls `buildBrainApp (` with a space | **SURVIVED** (T2A-1) |
| R5 | audit rows written without the transaction | **SURVIVED** (T2A-5) |
| R6 | audit row time from `new Date()` | killed |
| R7 | simulator runner no longer audits (+ `tests/e2e/fixtures.test.ts`) | **SURVIVED** (T2A-5) |
| R8 | chat prepares its services before `migrate` | **SURVIVED** (T2A-5) |
| R9 | the two wrappers swapped | killed |
| R10 | the brain's `warn` is a no-op | **SURVIVED** (T2A-5) |
| R11 | default exit only sets `process.exitCode` | **SURVIVED** (T2A-2) |
| R12b | the exported schema carries the transform (+ the registry test) | killed, by the registry test |
| R13 | the chat is refused too | killed |
| R14 | the refusal warns before it throws | killed |
| R15 | `serve` swallows the refusal: exit 0, no line | **SURVIVED** (T2A-2) |
| R16 | `main` does not release the spool lock on a refusal | **SURVIVED** (T2A-2) |
| R17 | one shared `coerced` array for every configuration | **SURVIVED** (T2A-5) |
| R18 | the refusal only when a note is present | killed |
| R19 | a stack trace printed after the line | killed |
| R20 | chat warning without prefix and line break | **SURVIVED** (T2A-5) |
| P0 | no mutation, my real-entrypoint probe | passes |
| P1 | R1 against my probe | killed |
| P15 | R15 against my probe | killed |
| P16 | R16 against my probe | killed |

(A first form of R12 added a second export instead of changing the exported schema; it tested
nothing and is replaced by R12b.)

## Not checked

- `pnpm boundaries` (not evaluable through a symlinked `node_modules`), the whole suite,
  `pnpm sim:all`, `pnpm test:pg` (the PostgreSQL re-parse site was read, not run).
- A real `pnpm brain` child process, PostgreSQL as the database, Linux, a container, the stop
  sequence (SBR-7 stays open).
- A stale `brain.lock` taken over and then released by a refused start: read, not run.
- Whether `pnpm spool:replay`, `pnpm admin` or `pnpm seed` (which load the configuration without
  the check, as the plan lists) can commit a booking with scheduling enabled: not traced. None
  answers a caller.
- The bodies of `src/cli/eval_live.ts` and `src/cli/eval_callers.ts` beyond their configuration
  loading; the evaluation integration tests pass.
- The wall-clock behaviour of anything.
