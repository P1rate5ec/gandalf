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

---

# Re-check of fix round 1 (2026-11-21)

- Reviewed: commit `ad75d60` against its parent `51103c9`. The command is now `pnpm preflight`
  (`src/cli/preflight*.ts`, `src/services/preflight/`).
- Same reviewer, same rules. All probes ran in my own directory made with `mktemp -d`
  (`.../scratchpad/dr2-recheck-1JYsMEx7`): a copy without `.git`, the parent commit's tree beside it
  (from `git archive`, read-only) for old-against-new comparisons, and one standalone scratch
  repository (`git init` inside that directory, `GIT_CEILING_DIRECTORIES` set) for the gate line.
  The lane was not modified; this section is the only change.
- Layer: **observed on this computer, in those copies and on the local PostgreSQL 17.11 cluster.**

## Verdict for the lane: APPROVED WITH FIXES (one last round)

The three High findings of the first review are closed, with evidence, and the edits to existing files
changed no existing behaviour that anything consumes. Four things still stand between the lane and the
gate; each is one small, well-bounded change: DR2-15 (a name from the database's catalog is printed, and
the role line fails falsely), DR2-16 (sequence grants are not checked, so the role line still passes
for a role that cannot write an audit row), DR2-18 (the gate line passes after a change to a document
that a test reads), DR2-20 (`--for live` fails beside a running brain). DR2-17, DR2-19, DR2-21 and the
rest of DR2-13 can ride in the same round. A scoped re-check of those lines is enough.

## Status of DR2-1 to DR2-14

| # | Status | Evidence |
|---|---|---|
| DR2-1 | **Closed** | `pnpm preflight` in the copy prints the heading, 15 lines and the summary, exit 1; `pnpm doctor` still exits 0 silently (pnpm's own) and nothing in `README.md`, the runbook, `package.json` or `src/` names it any more. `tests/unit/cli/preflight_script_name.test.ts` pins the name |
| DR2-2 | **Closed** | `LLM_MODEL=SENTINELmodel`, `REPLY_JUDGE_MODEL=SENTINELjudge`: 0 sentinel lines, stderr empty, `--json` parses; `warn env.model ... [variables=LLM_MODEL,REPLY_JUDGE_MODEL]`. Mutation N62 (unknown id passes) dies |
| DR2-3 | **Closed for tables, open for sequences** | INSERT and UPDATE on `calls` revoked: `fail database.role ... [missing=calls.INSERT,calls.UPDATE missing_total=2]`. A role with no grants: `fail runtime_role_has_no_grants [missing_total=46]`. UPDATE granted on `audit_events`: `fail runtime_role_unsafe [problems=excess_table_privileges]`. See DR2-15 and DR2-16 |
| DR2-4 | **Closed** | `inspectStartLock` against `takeSpoolStartLock` on 36 states of my construction: 36 agree, 0 directories changed (table below). The preflight lines follow it in both modes |
| DR2-5 | **Closed** | Simulated call one day ahead: clock `pass`. Real call one day ahead: `fail`. The table is now `public.calls` |
| DR2-6 | **Closed** | `skipped` is its own status; `unknown` exits 1 in both modes (N51, N52 die). Summary seen: `6 pass, 5 warn, 0 fail, 4 skipped, 0 unknown: ok, but 4 not checked (embedded_database_not_opened); use --for live before a real call (exit 0)` |
| DR2-7 | **Closed, with DR2-17 and DR2-18** | In the scratch repository: record on HEAD `pass`; record committed (documents only since) `pass gate_passed_only_records_since`; a test file committed after `warn [non_document_paths_changed=1]`; a source file edited `warn [non_document_paths_uncommitted=1]`; a tracked file deleted `warn`; a file added to the index `warn`; a copy nested in another repository `unknown not_this_repository`. `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` in the caller's environment change nothing (N69 dies) |
| DR2-8 | **Closed** | Wrong database: `database_refused_connection [error=DatabaseError (3D000)]`. Unknown role: `(28000)`. Closed port: `database_unavailable [error=DatabaseUnavailableError (connect_failed)]`. Hung listener: `(connect_timeout)`. No name echoed |
| DR2-9 | **Closed** | Role without grants: `fail database.schema schema_not_visible ... run pnpm db:grant-runtime ... [missing_total=184]` |
| DR2-10 | **Closed** | `LLM_EFFORT=max`: the full reason is printed (`LLM_EFFORT above high (xhigh, max) needs LLM_TIMEOUT_MS of at least 1800000 ms ...`). The comments in `env.ts` now say what zod does |
| DR2-11 | **Closed** | All six survivors now die: M32, M33, M38, M39, M41 in `preflight_pins.test.ts`, M44 in `preflight_spool.test.ts` |
| DR2-12 | **Closed, except the closed pipe (DR2-19)** | A clock that throws or is invalid: all 15 lines printed, exit by the lines. A crash with `--json`: `{"version":2,"error":"could_not_run","class":...}` on stdout, exit 3 (N60 dies) |
| DR2-13 | **Partly** | Done: `open_questions.test.ts` ties Q-01, Q-04, Q-12 to the register (and proved itself: it fails when a cited question stops being `open`). Not done: `config.business` still prints `[error=ConfigError]` and no failing path; Q-18 is not reported. If both were ruled out, record the ruling in the runbook row; otherwise Low, fix as written in DR2-13 |
| DR2-14 | **Closed** | `migrateSetting`, `RUN_VERDICTS`, `MAX_MISSING` have one source each; the harness's timer never fires by default; a missing spool directory under an unwritable parent is `fail` (N70 dies); the superuser has its own sentence; the hard-link check is named as not made |

## The edits to existing files

Old (`51103c9`) and new (`ad75d60`) trees run side by side by one script; the two outputs diffed.

| File | Compared on | Result |
|---|---|---|
| `src/db/runtime_role.ts` `runtimeRoleStatements` | 16 owner/runtime pairs: ordinary names, one-letter, 63-character, and ten that must be refused (equal names, upper case, a quote, a space, a semicolon, `pg_` prefix on either side, empty, 64 characters, a non-ASCII letter) | **Byte-identical**: the same seven statements for the 6 valid pairs, the same error text for the 10 refused |
| `src/cli/live_model.ts` `resolveLiveModel` | 23 environments (unset, empty, scripted, unsupported and mis-cased providers, each missing variable, known and unknown model ids, judge model set and empty, timeouts valid, malformed, zero, fractional, each effort and fallback setting valid and invalid, a padded id), with everything the factories write to stdout and stderr captured | **Identical**: same result shape, same `missing` text, same timeouts, same thrown errors (5), same log lines (2 environments) |
| `src/cli/open_database.ts` | `openDatabase` on a fresh embedded database for 13 values of `DATABASE_MIGRATE` (unset, empty, `auto`, `off`, `OFF`, ` off`, `off `, `Auto`, `0`, `false`, `on`, `no`, `always`) times the option unset and `always` | **Identical** in all 26: migrated (16 tables), `SchemaBehindError` (`off`), or the same `EnvError` |
| `src/cli/ci_local.ts` | Type-level only (`RunVerdict` derived from the list); its 44-file neighbourhood of tests passes | No behaviour |
| `src/config/env.ts` | Comments only | No behaviour |
| `src/services/readiness.ts` `checkDatabase` | 13 thrown values | **Differs, as intended, in 7**: an `Error` whose `name` differs from its class now reads its `name`; a forged constructor name reads `Error`; a thrown string reads `String` (was `string`), a number `Number`, a plain object `Object`, `null` and `undefined` `Error`. So the report's "a non-Error throw now reads Error" is true only for `null` and `undefined` |
| `src/adapters/spool/start_lock.ts` | Appended code only; `takeSpoolStartLock` untouched | See the table below |

Who consumes `error_class`: nobody outside the preflight. `/readyz` of the brain (`src/http/brain/app.ts`)
sends `status`, `database: ok|unavailable`, `llm_configured`; `/readyz` of the inspection UI sends
`status` and `code`. Neither sends the class, so nothing is lost on `/readyz`. Acceptable.

### `inspectStartLock` against `takeSpoolStartLock`

The inspection ran on each fixture (a snapshot of type, mode, size, mtime, ctime and SHA-256 before and
after); the real take ran on a rebuilt copy, in the same process.

Agreed, and the directory unchanged, in all 36: directory missing (stays missing); empty; live holder;
dead holder; dead with 1, 2 and 3 dead breakers (`takeover`, `takeover`, `breaker_files`); dead with a
live breaker at level 1 and at level 2 (`starting`); dead with a garbage breaker at level 2, an empty
breaker, a breaker that is a symlink to a valid dead breaker, a directory, a FIFO (`breaker_files`); a
breaker of another host (`starting`); an orphan breaker of another token and a chain broken at level 2
(`takeover`); other host with and without a garbage breaker, other pid namespace (`unprovable`); the
lock a symlink to a valid lock or dangling (`symlink`); the lock a directory, empty, without a token,
with a token that is not a UUID, with pid 0, mode 000, a FIFO, 2 MB of text, a BOM (`unreadable`);
extra fields (`takeover`); the lock naming the inspecting process and pid 1 (`live`); no lock with
stray `.new` and `.break` files (`free`); a live holder with three dead breakers (`live`).

Races staged by hand through the injected start-marker reader (it runs between the read of the lock
and the read of the breaker chain): the dead lock replaced by a live one mid-inspection answers
`takeover` once and `live` on the next call; the dead lock removed mid-inspection answers `takeover`
(a start would find it free); a live breaker appearing mid-inspection answers `starting` with a
breaker count of 0. Nothing was written in any of them. The answers are stale by one read, which the
function's comment and the runbook say; no finding.

## The three choices

(a) **`diff-index` plus `ls-tree`/`hash-object`: right.** In the scratch repository, with every
tracked file's time changed (a fully stale index), `.git/index` had the same SHA-256, mtime, ctime and
size before and after every preflight run (12 states), and a snapshot of the whole repository
including `.git` (2,796 lines) was identical around five runs with a real database. The implementer's
observation is correct: `GIT_OPTIONAL_LOCKS=0 git diff --quiet` on that stale index **rewrote** it
(git 2.55.0). `git status --porcelain` under the same variable did not, so the first review's
suggestion would also have held; the plumbing is the safer choice. Mutation N56 (`git diff` in its
place) dies on 18 tests. The executable bit: `chmod +x` alone on a source file is `pass`, as
documented. It does not matter today: the repository tracks no file with mode 100755 and no symlink,
and the gate runs everything through `tsx` and `vitest`. Keep the runbook sentence; revisit if a
script is ever run by its mode. Two residues: DR2-17 and DR2-21.

(b) **A live brain as `fail` under `--for live`: not the right call** (DR2-20 below).

(c) **The hard-link check left out: right.** It writes a probe file, and nothing that only reads can
answer it. The `spool.directory` pass sentence now says the check is not made, and the brain refuses
at start by itself. No finding.

## What is new in the round

| Question | Result |
|---|---|
| A value printed on the new paths | Role names: never. Paths from git: never (counts only; a fake git answering `SENTINEL/path` and a home directory path printed nothing). SQLSTATE: the five-character code only. Grant names: **yes, DR2-15**. All 30 schema variables, `DATABASE_MIGRATE`, `SPOOL_DIR`, `GIT_DIR`, `GIT_WORK_TREE` with sentinels: 0 lines, text and `--json` |
| A new write | None. Database: a wire capture of 3 runs (runtime role twice, owner once) shows 3 connections, 12 `begin read only` and 12 `commit`, every statement between them a `select`, then `Terminate`; `pg_stat_database` and `pg_stat_all_tables` tuple counters of the scratch database, the WAL position and the next transaction id were identical before and after. Files: see (a); 11 spool states unchanged in both modes |
| An unbounded step | None. The gate line starts at most 7 git processes, one after another (counted with a shim first on `PATH`: 3 on HEAD, 5 with history, 7 with touched files), every one under the check's one abort signal and 10 s bound; over 200 candidate paths the content comparison is skipped (DR2-17). The hung listener: `connect_timeout` by default; with a 60 s connect timeout `timed_out` at the bound, exit 1, process ended |
| JSON version | `2` in the report schema, the crash document, the runbook; N68 (back to 1) dies on 5 tests |

A correction to my own first review: the "WAL position unchanged" proof there is cluster-wide, not
per database. On this run other agents' databases were active and both numbers moved during an idle
interval. The proof above uses the per-database counters and the wire capture; the WAL position
agreed on the second, quiet, attempt.

## New findings

### DR2-15 (High by the brief's rule; narrow in practice) `database.role` prints table names from the database's catalog, and fails falsely on a table the code does not declare

`readGrants` asks about every table of schema `public` in `pg_class`. A table the code does not know,
owned by another role (so the owner's default privileges do not cover it):

```
-- as the cluster's superuser:  create table public."SENTINEL_backup_jane_doe_5551234" (id int);
fail  database.role  The connected role lacks grants the brain needs to store a call: re-run pnpm
      db:grant-runtime as the owner role. [missing=SENTINEL_backup_jane_doe_5551234.INSERT,
      SENTINEL_backup_jane_doe_5551234.SELECT,SENTINEL_backup_jane_doe_5551234.UPDATE missing_total=3]
```

Three things are wrong: a name that comes from the database, not the code, is printed (text and
`--json`); the line is a false `fail` (the brain needs nothing from that table); and the cure it names
cannot work (the owner cannot grant on a table it does not own). Fix: build the table list from
`src/db/schema.ts` (`getTableConfig(table).name` for every `PgTable`, as `schema_check.ts` does), pass
the names as bound parameters, and ask `has_table_privilege` only for those (`to_regclass('public.' ||
quote_ident($n))`; a declared table that is absent is the schema line's business). Pin with a
PostgreSQL proof: a foreign-owned extra table changes neither the status nor the output.

### DR2-16 (Medium) Sequence grants are not checked: the role line passes for a role that cannot insert an audit row

`RUNTIME_SEQUENCE_PRIVILEGES` is exported and used only to build the statements.

```
revoke all on all sequences in schema public from doctor_review_runtime;
pass  database.role  The connected session is not the owner role or a superuser, passes the
      runtime-role check, and holds every grant the brain needs.
```

`public` has two sequences, `audit_events_id_seq` and `negotiation_events_id_seq`; without USAGE an
insert into either table fails. Fix: in `readGrants`, `has_sequence_privilege(c.oid, p)` for each of
`RUNTIME_SEQUENCE_PRIVILEGES` on the sequences owned by the declared tables (`pg_depend`,
`deptype in ('a','i')`), reported as `<sequence>.USAGE` (names the migrations give, from the code's
tables). Add the case to `tests/postgres/preflight_role.pgtest.ts`.

### DR2-17 (Low) A fully stale index reads as "uncommitted changes"

Every tracked file touched (what a tree copied without its times looks like):
`warn working_tree_has_changes [non_document_paths_uncommitted=1101]`. Nothing was changed. It errs on
the safe side, but the sentence is false. Fix: when the candidates exceed `MAX_COMPARED`, use a code
of its own (`working_tree_not_compared`) and say "more than 200 tracked files have changed times; run
`git status` once (it refreshes the index) and run this again".

### DR2-18 (Medium) The gate line passes after a change to a document that a test reads

`GATE_DOCUMENT_PATHS` contains all of `docs/`. The round's own new test reads
`docs/decisions/open_questions.md`. In the scratch repository, after committing a change to that file
on top of the gated commit:

```
pass  gate.last_run  The last recorded gate run passed, and only records (documents and the gate
      record) changed since.
$ vitest run tests/unit/services/preflight/open_questions.test.ts   ->  3 failed
```

The gate would fail on that tree and the line says it stands. (The `docs/` entry was my suggestion in
DR2-7; the test that makes it wrong came with this round.) Fix: narrow the list to paths nothing
executes or reads: `docs/status/gate_runs.jsonl`, `docs/sessions/`, `stages/*/output/`,
`knowledge/`, and exclude by name anything a test or `src/` opens. Pin it with a test that scans
`tests/`, `src/` and `scripts/` for string literals under `docs/`, `knowledge/` and `stages/` that are
passed to a file read, and asserts `isDocumentPath` is false for each (today:
`docs/decisions/open_questions.md`).

### DR2-19 (Low) A closed pipe is exit 1 with a Node stack trace, not exit 3 as the runbook says

With an environment whose true result is exit 0: `pnpm preflight | true` gave exit 1 three times out
of three, with 1,354 bytes on stderr (`Error: write EPIPE`, 13 frames with absolute paths);
`| head -1` gave exit 0. Fix: `process.stdout.on("error", ...)` in the direct-run block, ending with
`COULD_NOT_RUN_EXIT` and no trace; a process-level test with the read end closed; or correct the
runbook sentence.

### DR2-20 (Medium) `--for live` cannot pass beside a running brain

A live holder on this host is `warn` by default and `fail` with `--for live`
(`lock_held_by_live_process`). The moment an operator most wants this command is minutes before the
call, with the brain already up and `/readyz` green; the command is advertised as safe exactly there.
In that state `--for live` always exits 1, so the operator either stops using the flag or learns to
read past a failure, which is how the next real failure gets missed. The rule to ship: a lock whose
holder is alive on this host gets its own line text and stays `warn` in both modes: "A brain is
running on this spool directory (pid alive on this host). Expected if it is the brain that will take
the call; a second brain would be refused." Keep `fail` under `--for live` for `starting`,
`unprovable`, `breaker_files`, `unreadable` and `symlink`. If Bobby wants the strict reading for the
"before I start the brain" moment, make it explicit: `--expect-brain stopped` turns that line into
`fail`. Change the runbook row and the two tests that pin the current behaviour.

### DR2-21 (Low) One surviving mutation: `hash-object -w`

N57 (`hash-object -w`, which stores a blob in `.git/objects` for every touched file) passes all 311
tests. Pin: in `preflight_git.test.ts`, with one touched and one edited file, the list of files under
`.git/objects` is the same before and after.

## Mutation table, round 2

31 mutations in the copy against the 20 preflight test files (311 tests); source restored after each
(`diff -r lane/src copy/src` empty at the end). 30 killed, 1 survived.

| # | Mutation | Result |
|---|---|---|
| M32' | business loader's message printed | killed (was a survivor) |
| M33' | database handle never closed | killed (was a survivor) |
| M38' | pool of 10 | killed (was a survivor) |
| M39' | connection errors logged | killed, 3 tests (was a survivor) |
| M41' | git without `GIT_OPTIONAL_LOCKS=0` | killed (was a survivor) |
| M44' | `access()` checks read only | killed (was a survivor) |
| N46 | missing grants never collected | killed |
| N47 | missing privileges not a failure | killed (3) |
| N48 | the clock counts simulated rows again | killed (2) |
| N49 | inspect: an unreadable breaker is a takeover | killed (3) |
| N50 | a refused start is not a failure for `--for live` | killed (4) |
| N51 | `unknown` no longer exits 1 | killed (7) |
| N52 | `skipped` no longer exits 1 for live | killed (1) |
| N53 | every path is a document | killed (19) |
| N54 | the top-level comparison dropped | killed (2) |
| N55 | uncommitted changes ignored | killed (3) |
| N56 | `git diff` in place of `diff-index` | killed (18) |
| N57 | `hash-object -w` | **survived** (DR2-21) |
| N58 | a refused connection reads as unavailable | killed (5) |
| N59 | `schema_not_visible` never chosen | killed (1) |
| N60 | no JSON document on a crash | killed (1) |
| N61 | the failure's message printed on the reachable line | killed (5) |
| N62 | an unknown model id passes | killed (5) |
| N63 | not-an-ancestor treated as an ancestor | killed (2) |
| N64 | a superuser not refused | killed (1) |
| N65 | blocking breakers are a warning | killed (2) |
| N66 | inspect: a live breaker is a takeover | killed (1) |
| N67 | UPDATE on the append-only tables counted as missing | killed (3) |
| N68 | report version back to 1 | killed (5) |
| N69 | git given the caller's whole environment | killed (1) |
| N70 | a missing directory under an unwritable parent is fine | killed (1) |

## Commands run in the copy

- `pnpm lint`: 1,025 files, no fixes. `pnpm typecheck`: clean. `pnpm boundaries`: `import boundaries: ok`.
- The 20 preflight test files: 311 tests passed.
- The existing tests that touch an edited file (44 files naming `live_model`, `runtime_role`,
  `start_lock`, `open_database`, `ci_local`, `readiness` or `config/env`): 480 tests passed.
- `pnpm test:pg` with `PG_TEST_ADMIN_URL` on the local cluster: the runner takes no file filter, so
  the whole set ran: 27 files, 119 proofs passed, `tests/postgres/preflight_role.pgtest.ts` among them.

## Real server, this round

Scratch database `doctor_review_r2_354201ef`, migrated and granted with the repository's commands.

| Session | `database.role` |
|---|---|
| Runtime role | `pass` (all five database lines `pass`) |
| Owner | `fail session_is_owner_role` |
| The cluster's superuser | `fail session_is_superuser` |
| A member of the owner | `fail session_is_member_of_owner` (5 problem codes) |
| A role with no grants | `fail runtime_role_has_no_grants`; schema `fail schema_not_visible`; clock `unknown` (`DrizzleQueryError (42501)`) |
| A role with an upper-case name, no grants | the same as the row above |
| Runtime role, INSERT and UPDATE on `calls` revoked | `fail runtime_role_missing_privileges` |
| Runtime role, UPDATE on `audit_events` granted | `fail runtime_role_unsafe` |
| Runtime role, a foreign-owned table in `public` | `fail`, the table's name printed (DR2-15) |
| Runtime role, all sequence privileges revoked | `pass` (DR2-16) |

Clean-up: `drop database doctor_review_r2_354201ef` and `drop role` for `doctor_review_owner`,
`doctor_review_runtime`, `doctor_review_member`, `doctor_review_bare`, `"doctor_review_Upper"`; a
query for `doctor_review%` databases and roles afterwards returned no row. Four roles named
`w1_owner_*` / `w1_runtime_*` are on the cluster; they are the repository's proof harness's (mine or
another agent's run, I cannot tell which) and I left them alone.

## Not checked this round

- pnpm 10.33.4 (the pinned version); the installed 9.15.1 ran everything.
- A remote, TLS or password-authenticated server; a deployed system; a real brain process beside the
  command (the lock states were built by hand with a live `sleep` as the holder).
- Linux start markers and pid namespaces (macOS here; the marker was exercised only through the
  injected reader).
- git filters, CRLF conversion, submodules and tracked symlinks in the gate line's content comparison
  (the repository has none).
- The whole suite and `pnpm check`; hosted CI. No `.env*` file was opened.

# Re-check of fix round 2 (final) (2026-11-21)

Commit under review: `bcea627` on top of my re-check commit `dc6425f`. Same reviewer, who wrote none
of the code. Everything below was run in my own copy
(`mktemp -d` under the scratchpad, no `.git`), in a scratch git repository built from that copy, and
against one scratch database on the PostgreSQL 17.11 test cluster. The lane was only read.

## Verdict: APPROVED for the gate

DR2-15 to DR2-21 are closed. Nothing found this round says `pass` for a broken thing, prints a
value, or writes. Six items remain; none is a blocker, and each is registered below as a limit with
its wording for `docs/limitations.md`. One of them (DR2-22) is my own mistake in the previous round
and is said as such.

## Status of DR2-15 to DR2-21

| # | Status | My evidence |
|---|---|---|
| DR2-15 | **Closed** | A superuser-owned table `public."SENTINEL_backup_jane_doe_5551234"` created in the scratch database: the five database lines are byte-identical before and after (`diff` empty), `database.role` stays `pass` for the runtime role, and the name is on no line in text, `--json`, `--for live` or the owner's session (0 matches for `sentinel`, `jane`, `5551234` in five outputs). On the wire the table and sequence questions go out as parsed statements with bound parameters built from `src/db/schema.ts`; the owner query has `tablename in (...)` of the same names. Mutation P1 (owner query asks about every table again) is killed by `tests/postgres/preflight_role.pgtest.ts` only (see "New") |
| DR2-16 | **Closed as specified; see DR2-22** | `revoke usage on sequence audit_events_id_seq`: `fail database.role ... [missing=audit_events.id.USAGE missing_total=1]`. All sequence privileges revoked: `[missing=audit_events.id.SELECT,audit_events.id.USAGE,negotiation_events.id.SELECT,negotiation_events.id.USAGE ...]`. No output contains `_seq` (0 matches): table, column and privilege only. Mutations P2, P3, P4 die in both the embedded and the real-server tests |
| DR2-17 | **Closed** | All 1,264 tracked files touched in the scratch repository: `warn gate.last_run working_tree_not_compared ... run git status once ... [more_than=200]`, the same under `--for live`; no list, no count of a thousand. 150 touched: `pass` (contents compared). 150 touched and one edited: `warn [non_document_paths_uncommitted=1]`. 201 touched: `not_compared`. P8, P9, P10 die |
| DR2-18 | **Closed, with two limits (L1, L2)** | Committed after the gated commit: `docs/decisions/open_questions.md`, `docs/architecture.md`, `docs/superpowers/specs/x.md`, `docs/runbooks/operations.md`, `docs/limitations.md`, `docs/status/other.jsonl`, `stages/07_review/CONTEXT.md`, `README.md` each give `warn` (not gated). `docs/sessions/x.md`, `knowledge/decisions.md`, `stages/07_review/output/x.md` give `pass gate_passed_only_records_since`. The same for uncommitted edits. P5, P6, P7 die. The scan test can be defeated; see below |
| DR2-19 | **Closed for the command; the documented pipe still shows pnpm's own trace (L4)** | `tsx src/cli/preflight.ts \| true`, three runs: exit 3, 0 bytes on stderr. `--json \| true`: the same. `\| head -1`: exit 3, no trace. P16 (handler removed) dies. But the real `pnpm preflight \| true`, five runs of five: exit 1 and a 13-frame `Error: write EPIPE` trace. The trace is pnpm 9.15.1's (`pnpm.cjs:21819`, its own `console.log`), not this command's: `pnpm preflight --bogus \| true`, where the command writes nothing to stdout, gives the same trace |
| DR2-20 | **Closed** | Table below: a live brain is `warn` in both modes, `fail` with `--expect-brain stopped`, `pass` with `running`. Warnings do not change the exit code. P12 to P15 die |
| DR2-21 | **Closed** | P20 (`hash-object -w`) now dies in `preflight_git.test.ts`, which compares the list of `.git/objects`. In my scratch repository a snapshot of every file under `.git` (name, size, both times, sha256) was identical before and after each of 21 gate runs, the stale-index ones included; the object count stayed 59 |

Of the earlier findings: DR2-13's remainder is ruled in the runbook row (the failing path waits for
`ConfigError` to carry its paths, wave 3); Q-18 is still not reported (L5).

## `--expect-brain`, every lock state, the real command

Nine spool directories of my construction, six runs each (`--json`, child process, `SPOOL_DIR` set);
`spool.lock` as answered. No directory changed (name, mode, size, times, sha256 before and after).

| Lock state | default | default, stopped | default, running | `--for live` | live, stopped | live, running |
|---|---|---|---|---|---|---|
| directory missing | pass | pass | fail `no_brain_running` | pass | pass | fail |
| no lock | pass | pass | fail `no_brain_running` | pass | pass | fail |
| dead holder (takeover) | warn | warn | fail `no_brain_running` | warn | warn | fail |
| live holder | warn | **fail** | **pass** | warn | **fail** | **pass** |
| other host (unprovable) | unknown | unknown | fail | fail | fail | fail |
| dead holder, live breaker (starting) | warn | warn | fail | fail | fail | fail |
| three dead breakers | fail | fail | fail | fail | fail | fail |
| empty lock (unreadable) | fail | fail | fail | fail | fail | fail |
| lock is a symbolic link | fail | fail | fail | fail | fail | fail |

This is what I asked for in DR2-20 and it is consistent: nothing passes that a start (or, for
`running`, a running system) contradicts. Usage errors, all exit 2 with the usage line on stderr and
nothing on stdout, no value echoed (`--expect-brain SENTINELvalue`: 0 sentinel lines): no value;
`maybe`; empty (`--expect-brain=`); `RUNNING`; `"running "`; given twice with different values; given
twice with the same value; `--expect_brain`; a positional `running`. `--expect-brain=stopped` is
accepted. P17, P18 die.

**The pid in the output: acceptable.** It is printed only for state `live`, that is after the lock
module proved a process with that number alive on this host; it is a validated positive integer
(P22 dies), never text from the file; the pid seen was the live holder's. A process number is not a
secret, a host or personal data, and it is what the operator needs to act. `takeSpoolStartLock` is
byte-identical: lines 1 to 195 of `start_lock.ts` (which hold it) compare equal with `cmp` against
`dc6425f`, the diff is two hunks at lines 203 and 243 (the type and `inspectStartLock`), and no other
file under `src/adapters/` differs. My 36 lock states again: inspect and take agree on 36 of 36, 0
directories changed, three hand-staged races as before.

## The scan test, and what reads an allow-listed path today

Defeating it (a probe test added in the copy, then removed):

| The probe test reads the file through | Scan test |
|---|---|
| `"knowledge/decisions.md"` literal | fails (caught) |
| `new URL("../../knowledge/decisions.md", import.meta.url)` | fails (caught) |
| `join(ROOT, "knowledge", "decisions.md")` | **passes (not seen)** |
| `join(ROOT, "docs", "sessions", "x.md")` | **passes (not seen)** |
| a template literal with the slash interpolated | **passes (not seen)** |
| a directory literal: `"docs/sessions"`, `"knowledge"`, `"stages/07_review/output"` (a test that lists it) | **passes (not seen)** |

So the test catches the ordinary way of writing a path and no other. Today:

- **No test, source file, script, eval or simulator step reads a path under `docs/sessions/`,
  `knowledge/` or `stages/*/output/` in any of those ways.** I searched `tests`, `src`, `scripts`,
  `evals`, `.github` and the root configuration for the segments as quoted strings, for
  `join`/`resolve`/`new URL` with them, and for directory walks; the walks are over `src/`,
  `evals/scenarios`, `tests/e2e/fixtures`, `.github` and scratch directories. The only `join`-built
  document path is `join("/repo", "docs", "status", "gate_runs.jsonl")` in `ci_local.test.ts`, an
  invented path. `biome check` covers `src/**`, `tests/**`, `scripts/**`, `*.ts` only.
- **One gate step does read them: the secret scan.** `gitleaks detect` (CI job `secrets`, run by
  `pnpm ci:local`) scans the whole history, session logs and stage outputs included. A secret
  committed in such a file after the gated commit would fail the gate while this line says `pass`.
  That is a different question from "was this code tested", so it is a limit (L2), not a blocker.

## Read-only and values, again

- Wire capture of two runs (`--for live`, `--json`) as the runtime role: 2 connections, 8
  `begin read only`, 8 `commit`, 18 simple selects and 12 parsed statements (10 `select`, 2 `with ... select`), nothing else; no `insert`,
  `update`, `delete`, DDL, `nextval`, advisory lock or `for update`. `pg_stat_database` for the
  scratch database: tuples inserted, updated, deleted identical before and after (3536, 456, 36);
  table counters and the `pg_class` row count identical.
- Sentinel sweep: all 34 environment variables the code reads set to `SENTINEL_<name>_value`, then
  with a sentinel `DATABASE_URL` (user, password, host, database) and a `SPOOL_DIR` with spaces, in
  text, `--json` and `--for live --expect-brain running`: 0 sentinel lines, stderr empty, every
  `--json` output parses, `version` 2, 15 checks. Model ids: `fail env.model ... [variables=LLM_PROVIDER]`,
  no id.
- Role sessions on the real server, unchanged from round 1: runtime `pass`; owner
  `session_is_owner_role`; member `session_is_member_of_owner`; a role with nothing
  `schema_not_visible` and `runtime_role_has_no_grants [missing_total=50]` (46 before, plus the four
  sequence privileges); an upper-case role name the same; superuser `session_is_superuser`; an
  unknown role `database_refused_connection (28000)` with the three lines after it `unknown`.
  `calls.INSERT, calls.UPDATE` revoked: named. `UPDATE` granted on `audit_events`:
  `runtime_role_unsafe [problems=excess_table_privileges]`. A listener that never answers:
  `connect_timeout`, the rest `unknown`, the run ends.
- The report keeps `version: 2` with new codes (`working_tree_not_compared`, `no_brain_running`) and
  new details (`pid`, `more_than`). Additive; a reader of version 2 that ignores unknown codes is
  unaffected. Acceptable.

## New this round

### DR2-22 (Low, registered as limit L3) The sequence check fails a role that can still store a call: my premise in DR2-16 was wrong

I wrote in DR2-16 that without USAGE on the sequence an insert into `audit_events` fails. It does
not. Both columns are `generated always as identity`, and PostgreSQL does not check sequence
privileges for an identity column's own default:

```
revoke all on all sequences in schema public from doctor_review_runtime;
-- as doctor_review_runtime:
insert into audit_events (actor_type, action) values ('receptionist', '...') returning id;   -- returns 2
select nextval('audit_events_id_seq');            -- ERROR: permission denied for sequence
```

Nothing in `src/` calls `nextval`, `currval` or `setval`. So the line now says "lacks grants the brain
needs to store a call" for a role that can store one. It is a false `fail` in the safe direction: the
database is not as `pnpm db:grant-runtime` leaves it, the remedy named is the right one, and nothing
broken is passed. The implementer built what I asked for; the error is mine. Not a blocker. The
sentence in `grant_reads.ts` ("Without USAGE an insert into such a table fails") repeats my mistake
and should be corrected when the file is next touched.

### Low, no number: the foreign-table rule is pinned only on a real server

P1 survives the tests `pnpm check` runs (341 passed) and dies in
`tests/postgres/preflight_role.pgtest.ts`, which `pnpm test:pg` and the CI job run. Covered, but only
where a server is given. No action needed for the merge.

### Outside this change, for the coordinator

With a table or sequence in `public` that the owner role does not own, `pnpm db:grant-runtime` itself
fails (`db:grant-runtime: failed (42501)`), because its statements say `ON ALL TABLES` / `ON ALL
SEQUENCES`. The role line then advises a command that cannot succeed until the foreign object is
gone. That is `runtime_role.ts`'s behaviour from before this lane; I only met it because of my
sentinel table. Worth a line in `docs/database_roles.md`.

## Mutations, round 2 (22; in a separate copy)

Run against the preflight unit and integration tests and `preflight_inspect_start_lock.test.ts`; the
four database mutations also against `tests/postgres/preflight_role.pgtest.ts` on the real server
(baseline 10 of 10 before and after).

| # | Mutation | Result |
|---|---|---|
| P1 | owner query asks about every table again | survives `pnpm check`'s tests; **killed** on the real server |
| P2 | missing sequence privileges never collected | killed (both) |
| P3 | no column counts as a sequence column | killed (both) |
| P4 | a sequence named by its own name | killed (both) |
| P5 | `open_questions.md` taken off the read list | killed |
| P6 | `docs/` as a whole a document again | killed |
| P7 | read list ignored | killed |
| P8 | over the limit: listed as changed again | killed |
| P9 | over the limit: records only, no flag (would pass) | killed |
| P10 | not-compared branch never taken (would pass) | killed |
| P11 | `filter(isDocumentPath)` with the index as second parameter | killed |
| P12 | `--expect-brain stopped` does not fail on a live brain | killed |
| P13 | `--expect-brain running` accepts no brain | killed |
| P14 | `--expect-brain running` does not fail other refusals | killed |
| P15 | live brain fails `--for live` again without the option | killed |
| P16 | closed-pipe handler removed | killed |
| P17 | `--expect-brain` given twice accepted | killed |
| P18 | any `--expect-brain` value accepted | killed |
| P19 | holder pid off by one | killed |
| P20 | `hash-object -w` (round 1's survivor) | killed |
| P21 | `git diff` instead of `diff-index` | killed |
| P22 | a pid printed that is not a positive integer | killed |

## Commands

| Command | Where | Result |
|---|---|---|
| `pnpm lint` | copy | exit 0 (1,028 files) |
| `pnpm typecheck` | copy | exit 0 |
| `pnpm boundaries` | lane (it only reads; in a copy with a linked `node_modules` it reports every package as untrusted, an artifact of the copy) | `import boundaries: ok`; `git status` clean after |
| preflight tests, all of `tests/unit/adapters/spool/`, `sb1_brain_spool_lock`, `tests/integration/cli/sb1*`, `tests/integration/http/sb1*`, `readiness_error_class` | copy | 45 files, 474 passed, 1 skipped |
| `tests/postgres/preflight_role.pgtest.ts` | copy, real server | 10 of 10 |

## Registered limits (wording for `docs/limitations.md`, dated 2026-11-21)

None of these stops the merge: in each the command either says less than `pass` or says `pass` about
a question it never claimed to answer.

- **L1.** "`pnpm preflight`, gate line: which paths count as records is a hand-kept list
  (`GATE_DOCUMENT_PATHS`, `GATE_READ_PATHS`). The test that guards it
  (`gate_document_paths.test.ts`) finds only paths written out as one string; a test that reads a
  file under `docs/sessions/`, `knowledge/` or `stages/*/output/` through `join(...)`, a template, or
  by listing the directory is not seen, and the line would then say `pass` after a change the gate
  never ran against. No test or gate step reads those directories that way as of 2026-11-21
  (searched by the reviewer). Rule: a test must not read them; if one must, add the path to
  `GATE_READ_PATHS` in the same commit."
- **L2.** "`pnpm preflight`, gate line: `pass` with 'only records changed since' means the code and
  what tests read are as gated. It does not mean the whole gate would pass again: the secret scan
  (`gitleaks detect`) reads every committed file, records included, and is not re-run by this
  command."
- **L3.** "`pnpm preflight`, role line: missing `USAGE` or `SELECT` on the sequences behind
  `audit_events.id` and `negotiation_events.id` is reported as `fail runtime_role_missing_privileges`,
  although PostgreSQL does not need those privileges for an identity column and the brain can still
  store a call (shown on PostgreSQL 17.11). The line checks that the grants are as
  `pnpm db:grant-runtime` leaves them, which is stricter than what a call needs."
- **L4.** "`pnpm preflight | true` (a reader that closes the pipe without reading): the command
  itself ends quietly with exit code 3, but pnpm 9.15.1 then fails writing its own lines to the
  closed pipe and prints a Node `EPIPE` stack trace with exit code 1. The trace is pnpm's. Not tried
  with the pinned pnpm 10.33.4. The runbook's sentence (section 11, 'ends quietly with exit code 3')
  is true of the command and not of `pnpm` around it."
- **L5.** "`pnpm preflight`: `config.business` gives the error's class and no failing path (waits for
  `ConfigError` to carry its paths, wave 3); open question Q-18 is not among the business facts
  reported as unknown."
- **L6.** "`pnpm preflight --expect-brain running`: `pass` on the lock line means `brain.lock` names
  a process that is alive on this host. It does not prove that process is the brain or that it
  answers; a reused pid passes too (runbook section 5a)."

Already in the runbook's "Known limits" and unchanged: a change of a file's executable bit alone and
untracked files are not seen; the role line trusts the catalog it is connected to; the lock line is
the state at that moment.

## Real server and clean-up

Scratch database `doctor_review_r3_6f710ad3`, roles `doctor_review_owner`, `doctor_review_runtime`,
`doctor_review_member`, `doctor_review_bare`, `"doctor_review_Upper"`: all dropped; a query for
`doctor_review%` databases and roles afterwards returned no row. The four `w1_owner_*` /
`w1_runtime_*` roles of the proof harness are as I found them. No other database was touched.

## Not checked this round

- pnpm 10.33.4 (the pinned version); 9.15.1 ran everything.
- The clock line on the real server (its code did not change in this commit; its tests passed).
- The whole suite and the other 26 real-PostgreSQL proof files: focused files only, as instructed.
- Linux pid namespaces; another host's lock was staged by hand, not made by a second machine.
- No wall-clock conclusion is drawn anywhere above.
