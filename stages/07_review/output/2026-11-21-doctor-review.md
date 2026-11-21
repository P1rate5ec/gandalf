# Review: `pnpm doctor`, the read-only pre-call check

- Date: 2026-11-21
- Reviewed: commit `3e118a3` on `lane/doctor`, base `d288e6c` (27 files, 4,209 insertions).
- Reviewer: independent; wrote none of the code. The lane was not modified (this file is the only one
  created). Probes and mutations ran in a real copy without `.git` under the session scratchpad
  (`.../scratchpad/review-doctor/copy`), and against one scratch database on the local PostgreSQL 17.11
  test cluster (127.0.0.1:54329), dropped afterwards.
- Layer of every statement below: **observed on this computer, in the copy and on the local cluster.**
  Nothing here was run against a deployed server, a remote or TLS server, or a running brain.

## Verdict: NOT APPROVED

The engineering inside the command is good: the read-only claim held under every attack, the bounds
hold, and 39 of 45 mutations die. It is not approved because of three things an operator would meet on
the first use:

1. The documented command does not run it. `pnpm doctor` is pnpm's own built-in command; it prints
   nothing and exits 0 (DR2-1).
2. The "never a value" claim is false on one path: the value of `LLM_MODEL` / `REPLY_JUDGE_MODEL` is
   printed to stdout, which also breaks `--json` (DR2-2).
3. `database.role` (and all five database lines) say `pass` for a role that cannot write a call
   (DR2-3).

All three fixes are small. Re-review can be scoped to DR2-1 to DR2-7.

## What held (attacked and not broken)

| Claim | How it was attacked | Result |
|---|---|---|
| No write to the database | `pg_current_wal_insert_lsn()` and `pg_snapshot_xmax(pg_current_snapshot())` on the idle scratch database before and after 5 runs (text, `--json`, `--for live`, `--for live --json` as the runtime role; one as the owner) | Unchanged: `3/E5B63B78`, `1748620` both times |
| Every query in a READ ONLY transaction, one connection, closed | A logging TCP proxy between the doctor and the server recorded every frontend message | One connection. Four transactions, each `begin read only` ... `commit`; 10 statements inside them, all `select`; then `Terminate`. Nothing outside a transaction |
| No file, directory or lock created | Recursive snapshot (type, mode, size, mtime, ctime, SHA-256) of the copy's tree (2,640 lines) around 9 runs incl. usage errors; of 11 spool fixture directories around 3 to 4 runs each | Byte-identical. `var/`, `var/spool`, `var/pglite`, a missing `SPOOL_DIR` and `PGLITE_DATA_DIR` were never created |
| Safe beside a held `brain.lock` | Lock states made by hand with the real lock module's facts: live pid, dead pid, other host, empty file, directory, dangling symlink, breaker files | Directory unchanged in every state; the lock was never taken, broken or rewritten |
| Bounded, process exits | A listener that accepts and never answers; `DATABASE_CONNECT_TIMEOUT_MS=60000`; injected dependencies that throw synchronously, reject with a string, never settle, settle after the bound, hang or throw on close; a `gitHead` that never settles | Always an exit code, never a hang. Late-opened handle is closed (4 of 4). Closed port: `fail` (`DatabaseUnavailableError`). Hung listener: `fail` at the driver's connect timeout by default; with the 60 s connect timeout `fail` `timed_out` at the doctor's own bound, then exit 1 |
| No value printed (everything except DR2-2) | Sentinels in all 30 schema variables (invalid and valid shapes), `DATABASE_MIGRATE`, `SPOOL_DIR`, 5 variables the schema does not know, the URL's user, password, host, database and query parameters, a malformed URL, a URL with surrounding whitespace, wrong database (3D000), wrong role (28000), bad `sslmode`, error messages and stacks of fake dependencies, spool file names, breaker file names, a lock naming a sentinel host, the business file (name, phone, timezone, unknown key, broken YAML, missing file), a role name | 0 sentinel lines in stdout and stderr, text and `--json`, except DR2-2 |
| Usage | `--nope`, `--for staging`, `--for` (no value), a positional, `--json=yes`, `--help` | Exit 2, the usage line on stderr, stdout empty |
| `--json` validity | Every run above | Valid on every path except DR2-2 (log lines before the document) and a crash (exit 3, stdout empty; DR2-12) |
| `pnpm lint`, `pnpm typecheck`, `pnpm boundaries`, the doctor's 12 test files | Run in the copy | Lint: 1,015 files, no fixes. Typecheck: clean. `import boundaries: ok`. 12 files, 178 tests passed |

A residual channel, by design and not a finding: an error's class name and its `code` are printed when
they are identifier-shaped (`describeFailure`, DR-1: `^[A-Z][A-Za-z0-9_]{0,63}$`, `^[A-Z0-9_]{1,32}$`).
A dependency that put a secret into a class name or a code would be printed. No real driver does.

## Findings

### DR2-1 (High) The documented command runs pnpm's built-in `doctor`, not this one: silent, exit 0

`doctor` is a built-in pnpm command, and a built-in wins over a script of the same name.

```
$ cd <copy> && env -i PATH="$PATH" HOME="$HOME" pnpm doctor ; echo "exit=$?"
exit=0                                   # no output at all: not one check ran
$ pnpm doctor --for live --json
 ERROR  Unknown options: 'for', 'json'
For help, run: pnpm help doctor          # exit 1
$ pnpm run doctor --bogus
> tsx src/cli/doctor.ts "--bogus"
usage: pnpm doctor [--for live] [--json] # exit 2: only `pnpm run doctor` reaches the script
```

Observed with pnpm 9.15.1 (the one installed here). `package.json` pins `pnpm@10.33.4`, which I did not
run; pnpm 10 documents the same built-in. The README row, runbook section 11, the usage string and the
file's header all say `pnpm doctor`. An operator who types the documented command before a call sees
nothing and exit 0, which reads as "all clear". The two process-level tests start `tsx` directly, so
nothing catches it. This is the worst case named in the brief: a check that passes without checking.

Fix: rename the script to a name pnpm does not own, for example `"precall": "tsx src/cli/doctor.ts"`
(`pnpm precall [--for live] [--json]`), and change `USAGE`, the header comment, the README row, runbook
section 11 and the tests. Add one process-level test that starts it through `pnpm <name>` and asserts
the heading line `doctor: pre-call check` is printed, so the name can never again resolve to something
else. Correct the README's "Ran 2026-11-21 ... exit 1" sentence to say how it was started.

### DR2-2 (High) The value of `LLM_MODEL` / `REPLY_JUDGE_MODEL` is printed to stdout; `--json` becomes invalid

`env.model` calls `resolveLiveModel`, which builds the real clients. The factories log a warning that
carries the model id when it is not in the capability table.

```
env: BRAIN_API_TOKEN=<20 chars> LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=<set> LLM_MODEL=SENTINELmodel
$ tsx src/cli/doctor.ts --json        # exit 0
{"level":"warn","time":"...","event":"model_unknown_conservative_request","model":"SENTINELmodel","msg":"model id not in the capability table; sending the conservative request shape"}
{"level":"warn","time":"...","event":"model_unknown_conservative_request","model":"SENTINELmodel","msg":"reply-check model id not in the capability table; ..."}
{
  "version": 1, ...
```

`JSON.parse(stdout)` fails. With a known `LLM_MODEL` and `REPLY_JUDGE_MODEL=SENTINELjudge` the judge's
id is printed the same way. A model id is not a secret, but the command's contract is "never a value
of a variable", and the JSON contract is broken on exactly the configuration a typo produces. The same
run prints `pass env.model` and exits 0 for an id the code's own table does not know.

Fix:
1. In `src/cli/live_model.ts` split the pure part out: `liveModelMissing(source): string[]` (the three
   checks that today precede the factory calls); `resolveLiveModel` calls it and then builds. The
   doctor calls only `liveModelMissing`. No client is built, nothing is logged.
2. In `checkModelEnv` add a `warn` `model_not_in_capability_table` that names the variable
   (`LLM_MODEL` or `REPLY_JUDGE_MODEL`), using `effortsOf`/the capability table's lookup, never the id.
3. Pin: a process-level and an in-process test with an unknown model id asserting stdout parses as
   one JSON document, stderr is empty and the id is absent.

### DR2-3 (High) Every database line passes for a role that cannot write a call

`database.role` asks one question (can this role weaken the audit trail?) and prints `pass` when the
answer is no. It never asks whether the role holds what the brain needs.

```
-- as superuser, in the scratch database, after migrate + db:grant-runtime:
revoke insert, update on calls from doctor_review_runtime;
$ doctor (DATABASE_URL = the runtime role, DATABASE_MIGRATE=off)
pass     database.target      ...
pass     database.reachable   ...
pass     database.schema      ...
pass     database.role        The connected session is not the owner role and passes the runtime-role check.
pass     database.clock       ...
```

A role with no grants at all (`create role doctor_review_bare login`) also gets `pass database.role`
(its schema line fails, with the advice to run `pnpm db:migrate`, which is the wrong cure; DR2-9).
The first real call on such a role goes to the outage fallback.

Fix: in `readRoleFacts`, inside the same READ ONLY transaction, read
`pg_catalog.has_table_privilege(current_user, c.oid, <privilege>)` for every table and privilege that
`src/db/runtime_role.ts` grants (derive the list from that module's grant statements; do not write a
second list). Add `fail` `runtime_role_missing_privileges` with details `missing=["calls.INSERT", ...]`
(names from the code's schema, capped at ten plus a total) and the runbook pointer "re-run
`pnpm db:grant-runtime` as the owner". Change the pass sentence to say both things. Pin with a
PostgreSQL proof (`tests/postgres/`), since PGlite has one superuser role and cannot show this.

### DR2-4 (Medium) `spool.lock` and `spool.breakers` say `warn` where the brain's start is refused

`spoolLockState` stops at "dead"; the real start then has to break the lock, and the break can refuse.
Compared with `takeSpoolStartLock` run on a copy of each fixture directory:

| State of the directory | Doctor | Real start |
|---|---|---|
| dead lock, no breaker | `warn` lock, `pass` breakers | held, took over |
| dead lock + one breaker of a dead holder | `warn`, `warn` (1) | held, took over |
| dead lock + `brain.lock.<token>.break` with unreadable contents | `warn`, `warn` (1) | **refused `breaker_files`** |
| dead lock + three crashed breakers in a row | `warn`, `warn` (3) | **refused `breaker_files`** |
| dangling symlink / directory / empty file at `brain.lock` | `fail` | refused `symlink` / `unreadable` / `unreadable` |
| live pid | `warn` | refused `live` (correct: a brain is running) |
| other host | `unknown` | refused `unprovable` |
| orphan breaker, no lock | `pass`, `warn` (1) | held |

In the two bold rows the lock line says "the next brain started on this host takes it over", both
lines are `warn`, and the run exits 0 even with `--for live`. The brain would not start.

Fix: add a read-only `inspectStartLock(directory)` to `src/adapters/spool/start_lock.ts` (export the
existing `inspect`, plus a read-only walk of the breaker chain of the present lock's token with
`readRegular`, `provablyDead` and `BREAKER_LEVELS`, mirroring `breakDead` without creating anything)
that returns what a start would be told: `free`, `takeover`, or the refusal reason (`live`,
`unprovable`, `starting`, `breaker_files`, `unreadable`, `symlink`). The doctor maps `breaker_files`
and `starting` to `fail` / `warn` with their own codes. This also removes the doctor's copy of the
breaker file-name pattern. Pin each row of the table above against `takeSpoolStartLock` on a copy.

### DR2-5 (Medium) `database.clock` fails on a future-dated simulated or seeded row, which the caps ignore

`readClockFacts` takes `max(started_at) from calls` over every row. `checkSpendCaps`
(`src/services/spend_caps.ts`, `eq(calls.isSimulated, false)`) does not count simulated rows, so CR2-2
cannot arise from one.

```
insert into calls(direction,provider,provider_call_id,started_at,is_simulated,is_seeded)
  values ('inbound','x','c', now()+interval '1 day', true, false);
fail     database.clock   The newest stored call starts in the future: the clock jumped, and such rows
                          count against every caller's cap until real time passes them (CR2-2).
```

A simulator or chat session run with a fixed future clock against the same database makes the
pre-call check fail for a reason that is not true, and the runbook then sends the operator to edit
rows. Fix: `... from calls where is_simulated = false`; add the test (a simulated future row passes, a
real one fails). The rest of the line held: +4 s passes, +1 day fails; the comparison is in epoch
milliseconds, and a role-level `timezone = 'Asia/Kolkata'` and `TZ=Pacific/Kiritimati` change nothing;
the 5 s tolerance is sane because the database instant is bracketed by two process readings. Also
qualify the table (`public.calls`): every other statement is schema-qualified.

### DR2-6 (Medium) Default mode prints `ok (exit 0)` with a third of the lines unknown

```
doctor: 6 pass, 4 warn, 0 fail, 5 unknown: ok (exit 0)
```

Seen with a complete environment, the embedded database and no git: the four database lines and the
gate line were not checked, and the summary word is "ok". The decision not to open the embedded
database is right (opening it writes, and it belongs to one process). The summary and the exit rule
are what mislead. The rule I would ship:

- Split the two meanings of today's `unknown`. `skipped`: not applicable by design, and the line says
  so (the embedded database's four lines; `database.role` on PGlite). `unknown`: applicable and could
  not be determined (timed out, threw, lock holder unprovable, several table owners, role names not
  checkable, git unreadable, business file not loaded).
- `unknown` exits 1 in both modes. `skipped` exits 0 by default and 1 with `--for live` (where
  `database.target` already fails for the embedded database).
- The summary never says a bare "ok" when anything was not checked:
  `ok, 4 not checked (use --for live before a real call)`.
- `--json`: add `skipped` to the status enum and bump `version` to 2.

### DR2-7 (Medium) `gate.last_run` can practically never pass, and trusts whatever HEAD git finds

Confirmed on the lane, read-only: the record names `333c1c6`; the commit that stored the record
(`1f89b89`) already moved HEAD, so the line is `warn` from the first second. A line that always warns
is read past. Rule to ship, computed with plumbing that reads objects only and cannot touch the index
(keep `GIT_OPTIONAL_LOCKS=0`):

1. `git rev-parse --show-toplevel` must equal `realpath(repoRoot)`; else `unknown`
   `not_this_repository`. Today a copy without `.git` that sits inside another repository is compared
   with the parent's HEAD: `git -C <lane>/src/cli rev-parse --verify HEAD` printed the lane's HEAD, and
   the doctor run with `repoRoot=<lane>/src/cli` got as far as reading the record (it reported
   `gate_record_not_readable` only because the file is not there).
2. HEAD equals the gated commit: `pass`.
3. Else `git merge-base --is-ancestor <gated> HEAD` (not an ancestor: `warn`), then
   `git diff-tree -r --name-only --no-commit-id <gated> HEAD`. Every changed path is
   `docs/status/gate_runs.jsonl`, or under `docs/` or `stages/`, or `*.md`: `pass`
   `gate_passed_only_records_since`. Otherwise `warn` with `changed_paths=<count>`.
   On the lane: `<gated>..1f89b89` lists exactly `docs/status/gate_runs.jsonl` (would pass);
   `<gated>..HEAD` lists 28 paths, 23 of them in `src/`, `tests/` and `package.json` (correctly `warn`).
4. Uncommitted changes: `git status --porcelain --untracked-files=no` under `GIT_OPTIONAL_LOCKS=0`
   (it does not write the index then); non-empty: `warn` `working_tree_has_changes`.

Each `git` call under the same abort signal as today.

### DR2-8 (Low) `database.reachable` hides why: wrong database, refused login and bad TLS all read "did not answer"

Wrong database name: `[error=DatabaseError]`. Unknown role: `[error=DatabaseError]`. Bad `sslmode`:
`[error=Error]`. The server did answer in the first two. Fix: `probeDatabase` uses `describeFailure`
(class plus SQLSTATE or typed reason: `DatabaseError (3D000)`, `DatabaseUnavailableError
(connect_timeout)`), and `decideReachable` gets a second code `database_refused_connection` with the
sentence "The server answered and refused this connection" when a SQLSTATE of class 28 or 3D is there.

### DR2-9 (Low) `database.schema` gives the wrong cure when the cause is privileges

For the role without grants: `missing_total=184` and "run pnpm db:migrate as the owner role". The
runbook row mentions the case; the line does not. Fix: when every declared column is missing while
`pg_catalog.pg_tables` shows tables in `public`, use code `schema_not_visible` and the sentence
"this role sees none of the tables: run pnpm db:grant-runtime as the owner".

### DR2-10 (Low) `env.brain` withholds a reason and lists problems in two rounds

With `LLM_EFFORT=max`: `problems=REPLY_JUDGE_EFFORT must be one of low, medium, high (...),[withheld]`.
The withheld line is `LONG_EFFORT_TIMEOUT_MESSAGE` (over 200 characters), so the operator is told a
variable is wrong and not why. Fix: allow 400 characters for `problems` entries (they are fixed text
from the schema), or shorten that message. Also see remark 1 below: when any field fails its own
check, cross-variable problems are absent until the first is fixed; say so in the runbook row.

### DR2-11 (Low) Six mutations survive; two of them are redaction or output-purity mutations

See the table. To pin:
- M32: `config.business` on a missing and on an invalid file must have `details.error === "ConfigError"`
  and the output must not contain the file's absolute path.
- M39: with the real opener against a closed port, `stderr === ""` and `JSON.parse(stdout)` succeeds
  (the default logger prints a `database_connect_failed` line).
- M33: a handle opened by a successful run has `close` called exactly once.
- M38: `openDoctorDatabase` passes `poolMax: 1` (spy on `createDatabase`, or a PostgreSQL proof counting
  `pg_stat_activity` rows of the session's `application_name`).
- M41: `gitHead` passes `GIT_OPTIONAL_LOCKS=0` and drops `GIT_DIR`/`GIT_WORK_TREE` (run it against a
  fake `git` on `PATH` that prints its environment).
- M44: a directory with mode `0500` is `spool_directory_not_writable` (skip when the test runs as root).

### DR2-12 (Low) `--json` prints nothing on a crash; one bad clock loses the whole report

A clock that throws or returns an invalid date, or an output stream that throws: exit 3, stdout empty,
one line on stderr. The exit code is right; a JSON consumer gets no document. `buildReport(...,
ctx.clock.now())` runs outside every bound, so an invalid clock discards 15 finished lines. Fix: take
`generated_at` inside a `try` (fall back to omitting it or to the epoch with a `clock_not_readable`
line), and in `--json` mode print `{"version":1,"error":"could_not_run","class":"<class>"}` on exit 3.
Document that `doctor | head` ends with exit 1 on a closed pipe.

### DR2-13 (Low) `config.facts` is a hand-kept list; `config.business` cannot say what is wrong

The three gating questions match `docs/decisions/open_questions.md` today (Q-01, Q-04, Q-12 are
`open`), and the paths are right. Not covered: Q-18 (jurisdiction; `open`; it decides the disclosure
and recording wording a real call must use) and Q-13/Q-14 (the number itself). The list will drift
when a question changes state. Fix: add `locale.default_country (Q-18)` to `gating` if Bobby agrees it
gates a real call, and add a unit test that reads `open_questions.md` and asserts every question the
doctor cites as gating is still `open` there. For `config.business`: give `ConfigError` a
`paths: readonly string[]` (schema paths, no values) and print them in `details.paths`.

### DR2-14 (Low) Maintainability

- The `DATABASE_MIGRATE` rule exists twice (`shouldMigrate` in `src/cli/open_database.ts`, private;
  `checkDatabaseTarget`). Export one `migrateSetting(env): "auto" | "off" | "invalid"` and use it in both.
- `VERDICTS` copies `RunVerdict` from `src/cli/ci_local.ts`; export the list there and import it.
- `MAX_MISSING = 10` exists in `open_database.ts` and `checks_database.ts`.
- The breaker file-name pattern is rebuilt in `doctor_probes.ts` (goes away with DR2-4).
- The integration harness uses the real 10 s timers for every test (`doctor_support.ts`). No test
  asserts a duration, but a slow PGlite read would fail tests that are not about time. Give the harness
  a timer that never fires by default; the timeout tests already inject their own.
- Not covered and not said in the runbook: the brain's hard-link start-up check
  (`spool.startupProblem()`), and whether a missing spool directory can be created (check `W_OK` on
  the nearest existing ancestor; today it is `warn` "the brain creates it" even under a read-only parent).
- For a superuser the role line's advice is "re-run pnpm db:grant-runtime", which cannot help; when
  `problems` includes `superuser` say "connect as the runtime role".
- File sizes (87 to 350 lines), names and the pure-decider / reader split are good. The runbook table
  has an action for every line; it needs the corrections above and the command's real name.

## The implementer's five remarks about existing code

| # | Remark | Verified | Verdict |
|---|---|---|---|
| 1 | The env schema's cross-variable refinement does not run when a field fails | Yes. `LLM_PROVIDER=anthropic`, no key: `ANTHROPIC_API_KEY is required ...`. Add `LOG_LEVEL=loud`: only `LOG_LEVEL has an invalid value`. Same for the lock/statement ordering | Real, **Low**. No unsafe start (it still refuses); the operator needs two rounds. The comments in `env.ts` ("zod runs this even when a field failed its own checks") are false and should be corrected, or the refinements moved to a second pass over the partial data |
| 2 | `checkDatabase` uses an unfiltered constructor name | Yes. A forged `constructor.name` of `db.internal.example:5432 user=admin` came back verbatim in `error_class`, and the doctor's `result()` would print it (printable ASCII under 200) | Real, **Low** (needs a forged error object). One-line fix: `printableClass(error)` in `src/services/readiness.ts` |
| 3 | `resolveLiveModel` builds clients to answer "configured?" | Yes | Real, **High in the doctor** (it is the cause of DR2-2); harmless in the brain, which needs the clients |
| 4 | `run_cli.ts` prints only `ConfigError`, no failing paths | Yes: every command on an invalid `business.yaml` prints `<name>: failed: ConfigError` | Real, **Low to Medium** usability defect on the day the client's facts are typed in. Fix with DR2-13's `paths` field, printed by `runCli` and the doctor |
| 5 | `inspect` in `start_lock.ts` is not exported | Yes | Not a defect by itself; exporting a read-only inspection is the fix for DR2-4 |

## Mutation table

45 mutations in the copy, one at a time, each against the doctor's 12 test files (178 tests);
the source was restored after each (`diff -r lane/src copy/src` empty at the end). 39 killed, 6 survived.

| # | Mutation | Result |
|---|---|---|
| M01 | report: a `fail` line exits 0 | killed (16 tests) |
| M02 | report: `--for live` no longer fails on `unknown` | killed (11) |
| M03 | report: no lines exits 0 | killed (1) |
| M04 | report: `printable()` never withholds | killed (2) |
| M05 | bounded: no timeout race | killed (4) |
| M06 | bounded: the thrown error's message is printed | killed (2) |
| M07 | bounded: a missing line becomes `pass` | killed (2) |
| M08 | bounded: the abort signal is never fired | killed (2) |
| M09 | bounded: a timed-out line is `pass` | killed (3) |
| M10 | db_reads: transaction `read write` | killed (1) |
| M11 | db_reads: the probe prints the error message | killed (2) |
| M12 | role: an owner session passes | killed (2) |
| M13 | role: an unsafe runtime role passes | killed (2) |
| M14 | clock: tolerance 5 s to 5.8 days | killed (4) |
| M15 | clock: future-row comparison flipped | killed (5) |
| M16 | schema: missing columns pass | killed (2) |
| M17 | role: "checker not asked" falls through to pass | killed (1) |
| M18 | env: the embedded database never fails for live | killed (2) |
| M19 | env: `BRAIN_API_TOKEN` not required | killed (4) |
| M20 | env: an invalid `DATABASE_MIGRATE` not seen | killed (1) |
| M21 | gate: an incomplete run passes | killed (1) |
| M22 | gate: any HEAD passes | killed (2) |
| M23 | gate: the first line read, not the last | killed (2) |
| M24 | spool: an unreadable lock passes | killed (3) |
| M25 | spool: corrupt lines ignored | killed (2) |
| M26 | spool: an unusable directory passes | killed (1) |
| M27 | facts: gating facts never fail for live | killed (2) |
| M28 | facts: the transfer number is not gating | killed (1) |
| M29 | cli: usage exit 2 to 0 | killed (6) |
| M30 | cli: could-not-run exit 3 to 0 | killed (1) |
| M31 | cli: the value of `SPOOL_DIR` is printed | killed (9) |
| M32 | cli: the business loader's message (it carries the absolute path) is printed | **survived** |
| M33 | cli: the database handle is never closed | **survived** |
| M34 | cli: a late-opened handle is not closed | killed (1) |
| M35 | cli: close is not bounded | killed (1) |
| M36 | cli: dependent lines run on an unreachable database | killed (2) |
| M37 | cli: the crash message is printed | killed (1) |
| M38 | probes: a pool of 10 | **survived** |
| M39 | probes: connection errors are logged (default logger) | **survived** |
| M40 | probes: the embedded database is opened | killed (2) |
| M41 | probes: git without `GIT_OPTIONAL_LOCKS=0` | **survived** |
| M42 | probes: a dead lock reported as live | killed (1) |
| M43 | probes: every `brain.lock.*` file counted as a breaker | killed (1) |
| M44 | probes: `access()` checks read only | **survived** |
| M45 | cli: `--for live` ignored | killed (3) |

## What ran against the real server

Cluster: PostgreSQL 17.11, 127.0.0.1:54329, trust auth. Scratch database `doctor_review_b28a7bbe`
owned by `doctor_review_owner`; migrated with `pnpm db:migrate` as that owner; grants with
`pnpm db:grant-runtime --runtime doctor_review_runtime --owner doctor_review_owner` (7 statements).

| State | `database.*` lines |
|---|---|
| Runtime role, migrated, `DATABASE_MIGRATE=off` | target, reachable, schema, role, clock all `pass` |
| Owner role | role `fail` `session_is_owner_role` |
| The cluster's superuser | role `fail` `runtime_role_unsafe` (13 problem codes, `superuser` first) |
| A role that is a MEMBER of the owner | role `fail` (`member_of_owner`, `create_on_public`, `create_on_database`, `owns_database_or_schema`, `excess_table_privileges`) |
| A role with no grants | schema `fail` (184 missing, "run db:migrate"), role **`pass`**, clock `unknown` (`DrizzleQueryError (42501)`) (DR2-3, DR2-9) |
| Runtime role with INSERT and UPDATE on `calls` revoked | **all five `pass`** (DR2-3) |
| A role with an upper-case name | role `unknown` `role_names_not_checkable` |
| Column `calls.summary` dropped | schema `fail`, `missing=calls.summary missing_total=1` |
| Table `tool_invocations` dropped as well | schema `fail`, 9 names |
| A column only the database has | no change (one-directional, as documented) |
| Call 4 s in the future / 1 day in the future | clock `pass` / `fail` |
| Simulated call 1 day in the future | clock `fail` (false; DR2-5) |
| Role `timezone=Asia/Kolkata`; process `TZ=Pacific/Kiritimati` | clock `pass` (UTC handled) |
| Closed port | reachable `fail` `DatabaseUnavailableError`, three lines `unknown`, exit 1 |
| Listener that accepts and never answers | reachable `fail`; with a 60 s connect timeout `timed_out` (`limit_ms=10000`), exit 1, process ended |
| Wrong database / unknown role / bad `sslmode` | reachable `fail` (`DatabaseError` / `DatabaseError` / `Error`), no name echoed (DR2-8) |
| WAL position and next transaction id around 5 runs | unchanged |
| Wire capture | one connection; 4 x `begin read only` ... `commit`; `Terminate` |

Clean-up: `drop database doctor_review_b28a7bbe`; `drop role` for `doctor_review_owner`,
`doctor_review_runtime`, `doctor_review_member`, `doctor_review_bare`, `"doctor_review_Upper"`. A query
for databases and roles named `doctor_review%` afterwards returned no row. No other database was touched.

## Not checked

- pnpm 10.33.4 (the pinned version); DR2-1 was observed with the installed 9.15.1.
- A remote, TLS or password-authenticated server; PostgreSQL 15 or 16; a deployed system.
- A real brain process running beside the doctor (the lock was simulated by hand; the database side
  was shown by the wire capture and the WAL position, not by concurrent load).
- Linux: the `/proc` start marker and pid namespaces (this is macOS).
- The whole test suite and `pnpm check` (focused files only, as instructed); hosted CI.
- No `.env*` file was opened. No wall-clock conclusion is drawn.
