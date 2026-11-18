# Sweep B: independent review (2026-11-17)

Reviewer: wrote none of the code. Reviewed commits `bdcf57f` (tests) and `fae7227` (code) on base `750058d`.
Everything was run in a real copy: `scratchpad/rv-sweep-b` (and a pristine source copy `scratchpad/rv-race` for the race children).
The worktree was only read. The machine's load average was 100 to 115 throughout.

**Verdict: approved with fixes.** SB-2 and SB-3 are clean. SB-1 is sound in most of what it does, but two High findings (SBR-1, SBR-2) must be fixed before merge: the lock can be held by two brains at once, and it is released before this process's last spool write can land.

## Findings

### SBR-1 (High): two brains can both hold `brain.lock` after a take-over race

Where: `src/adapters/spool/lock_file.ts:162-183` (`breakDead`), used by `src/adapters/spool/start_lock.ts:142`.

What happens:
1. A dead holder's lock L0 is on disk. Brains P and Q both read it and both judge it dead.
2. P renames L0 aside, removes it, and links its own lock LP. P now holds the lock.
3. Q's `rename(path, aside)` now moves P's LIVE lock aside. Q reads it, sees it is not L0, and wants to link it back.
4. In that window the lock path is empty. A third brain R creates its own lock LR there.
5. Q's `link(aside, path)` fails with EEXIST, which is swallowed. Q then unlinks `aside`, so LP is gone.
6. P believes it holds the lock; R holds the lock on disk. Two brains write one spool directory.

The rewrite lock (`rewrite_lock.ts`) has the same `breakDead`, but it is protected: it checks it still holds the lock right before its commit. The start lock has no such re-check; a brain holds it for its whole life.

Reproduction 1 (deterministic, real `breakDead`, rename gated by a mock): `tests/unit/adapters/spool/zz_rv_break_race.test.ts` in the copy.
```
pnpm exec vitest run tests/unit/adapters/spool/zz_rv_break_race.test.ts --silent=false
{"P":"held","R":"held","qResult":false,"onDisk_is_R":true}
Tests  1 passed (1)          (the test asserts P and R are both "held")
```

Reproduction 2 (real child processes, no mock): `scratch_review/race_procs.ts` in `rv-race` (pristine source). K children load the module, wait for one "go" line, call `takeSpoolStartLock` at once, print the result, and hold until told to release. The directory starts with a lock naming a dead pid (999999, this host).
```
tsx scratch_review/race_procs.ts 2 30 dead   -> rounds_with_more_than_one_held: 0 of 30
tsx scratch_review/race_procs.ts 6 25 dead   -> rounds_with_more_than_one_held: 4 of 25
  example: ... | {"status":"held","took_over":{"pid":999999}} | ... | {"status":"held","took_over":null}
tsx scratch_review/race_procs.ts 2 40 fresh  -> 0 of 40 (no dead lock: the plain exclusive create is sound)
```
Reproduction 3 (one process, six concurrent takers, real file system): `scratch_review/race_inproc.ts`.
```
race_inproc.ts 6 1000 dead  -> 9 of 1000 rounds with two "held"
race_inproc.ts 6 2000 dead  -> 18 of 2000
race_inproc.ts 3 300 dead   -> 0 of 300;  race_inproc.ts 8 1000 fresh -> 0 of 1000
```
Trigger: three or more brains starting at once on a directory whose lock names a dead holder. That is rare (a crash, then a supervisor restart racing a manual start). It is the exact failure the lock exists to stop, and two writers have interleaved spool lines under load (`docs/limitations.md:935`), so by the project's rule it is High.

Smallest fix I would ask for: serialise breakers. A taker that finds a dead holder first takes an exclusive breaker file (`brain.lock.break`, staged and `link()`ed like the lock). Only the breaker-file holder re-reads `brain.lock`, checks it still carries the dead token, and unlinks it; it never renames a lock it has not verified, and never "links back". A breaker file that already exists means "contended": refuse (the operator line for that case). A test first: the gated-rename scenario above, and the six-process round, must end with exactly one holder.

### SBR-2 (High by the project's rule; narrow window): the lock is released before this process's last spool write lands

Where: `src/http/brain/app.ts:408-413` (onClose), with `src/http/brain/ended_calls.ts:229-246` and `src/receptionist/io_bound.ts` ("A write that loses the race is not cancelled: it may still land later").

At close, `endAll()` gives each unwritten capture one last try bounded by the I/O timer (10 s). A try that loses the race keeps running. `endAll()` then returns, the owner alerts close, and the lock is released, while that append is still pending. The comment "last, after every spool write of this process" is not true in that case. `FileLeadSpool` has no drain, so nothing waits for its queue.

Reproduction: `tests/integration/http/zz_rv_late_write_after_release.test.ts` in the copy (database down, a spool whose append waits on a gate, the injected `GatedTimer`, `app.close()` with the timer fired, then the gate opened).
```
pnpm exec vitest run tests/integration/http/zz_rv_late_write_after_release.test.ts --silent=false
ORDER ["append_started","append_started","lock_released","close_returned","append_landed"]
Tests  1 passed (1)     (asserts append_landed comes after lock_released)
```
Consequence: in `pnpm brain` the process then closes the database and calls `process.exit(0)`, so the window is short. A second brain started in it (or a supervisor that does not wait for the exit) writes the same spool while the old write lands. The two-writer window the lock was meant to close is reopened.

Smallest fix: give `FileLeadSpool` an `idle()` (await its `serialize` queue) and have the release wait for it, or release the lock in `brain_server` only after the spool's queue is empty and the database is closed. Bound that wait, and when the bound passes, do NOT release: leave the lock (a dead pid is taken over on the next start on this host). A test first: the scenario above must show `lock_released` after `append_landed`, or no release at all.

### SBR-3 (Medium): `pnpm chat` writes the brain's spool directory and takes no lock; taking the brain's lock there would block a brain restart

Where: `src/cli/chat.ts:294` (`new FileLeadSpool(ctx.env.SPOOL_DIR || DEFAULT_SPOOL_DIR)`).

What chat does: one simulated call with a real model against the local PGlite database. It writes to the spool only when that local database fails mid-chat; its records carry `simulated: true` (`src/adapters/spool/port.ts`, `src/services/spool_import.ts:328`).

The coordinator's provisional ruling is that chat takes the same lock and refuses the same way. I disagree, for invariant 7. If chat holds `brain.lock` while a developer chats, a brain that crashes and is restarted on that host is refused ("live") until the chat ends: every call in that time gets no brain. Chat's records are simulated and never a real lead, so chat has no reason to share the brain's spool at all.

Smallest fix I would ask for instead: chat writes to a spool directory of its own (a temporary directory, as the simulator does in `src/simulator/runner.ts:202`, or a fixed `var/spool-chat`), and never opens the brain's `SPOOL_DIR`. If the coordinator keeps the ruling, then chat must at least never be run on a host where a brain runs, and the runbook must say so.

Other writers checked (read, not run): `spool:replay` (`src/services/spool_replay.ts:68-73`: sidecars and compaction) and `retention:purge` (`purgeOlderThan`) write the directory without the start lock, by design, under the rewrite lock; the brain writes no sidecars, so they do not collide. `contact:delete` only reads. The simulator and the evals use a temporary spool. No other writer found.

Observation outside this lane (not run): chat always opens the local PGlite directory (`resolveDataDir`), which is also the brain's default database. Two processes on one PGlite directory is its own risk; I did not check whether PGlite refuses it.

### SBR-4 (Low): the "live" refusal tells the operator to stop a process that may not be a brain

Where: `src/cli/brain_spool_lock.ts:35`.

Outside Linux (no start marker), a reused pid is judged live. The line then says "Another brain process (pid N ...) ... Stop that process". N may be an unrelated process, or this brain itself. Observed (scratch `zz_rv_hostile.test.ts`): a lock naming this very pid gives "Another brain process (pid 70972 on host ...)" where 70972 is the refusing process; a lock naming pid 1 (launchd, EPERM) gives "Another brain process (pid 1 ...)". An operator who follows the line could stop the wrong process.

Fix: say "check that pid N is a brain before stopping it; if it is not, remove brain.lock from the spool directory".

### SBR-5 (Low): the refusal line prints the machine's host name, which can carry a person's name

Where: `src/cli/brain_spool_lock.ts:35,37`. Observed: "on host Bobbys-MacBook-Pro.local". macOS host names are made from the owner's name by default. It goes to stderr, which a service manager stores in its journal. Not a secret, but personal data in an operator log. Register it, or print the host only when it differs from this host (the "unprovable" case), since for "live" it is always this host.

### SBR-6 (Low): a failed staged write leaves `brain.lock.<token>.new` behind

Where: `src/adapters/spool/lock_file.ts:143-149`. If `writeFile` or `sync` throws (ENOSPC), the handle is closed but the staged file is not unlinked; the unlink is only in the `link` block's `finally`. The same code serves the rewrite lock (moved unchanged). Reasoned, not run. Fix: unlink the staged file in an outer `finally`.

### SBR-7 (Low): no test runs `brain_server`'s own sequence; the child mirrors it by hand

Where: `tests/integration/cli/sb1_brain_child.ts`, `tests/unit/cli/sb1_brain_spool_lock.test.ts:138-165`.

Today the child's order matches `main()` (spool check, lock through `takeBrainSpoolLock`, then the database and the app with `spool_lock`, then listen). It does not mirror: the outer catch that releases on a failed start, `closeAfterFailedStart`, the SIGTERM/SIGINT path (`started.close()`, `handle.close()`, `process.exit(0)`), or `refuseSchemaBehind`. The source pins check four needles' order and two regexes only. A new spool writer before the lock, or the lock moved into a helper, passes every pin. Fix: move `main()`'s start-up sequence into an exported function with the model injected (no credentials needed) and have the child call that function.

### SBR-8 (Low): the rewrite lock now honours a `start_marker` it never writes

Where: `src/adapters/spool/lock_file.ts:107-110` used by `rewrite_lock.ts:61`. A `leads.lock` carrying a string `start_marker` (only a hand-made or hostile file; the code never writes one there) is now judged dead on Linux when the marker differs, even with the pid alive. Before, a live pid was never broken. A non-string `start_marker` now makes the lock unreadable (skip): stricter, as stated. Fix (optional): the rewrite lock passes a reader that always returns undefined, so its proof stays pid-only.

### SBR-9 (Low): the contended and racing paths of the start lock are untested

Where: `src/adapters/spool/start_lock.ts:127-158`, `lock_file.ts:162-183`. My mutations B5 (a breaker never checks what it moved), B21 (a live lock never linked back), B6 (one round) and B10 (after three contended rounds the lock is "taken" without being created) all survive the lane's tests. B10 lets a brain run without the lock. The tests for SBR-1's fix should also drive three contended rounds and check the refusal.

## The stated weaknesses, rated

| | Weakness | Rating | Why |
|---|---|---|---|
| (a) | Containers: a crashed brain's lock on a persistent volume is never taken over; the operator removes it | **Medium** (limit to register, plus runbook; High if containers become the target) | Refusing is right for invariant 7's first half (never corrupt the spool) and costs its second half (a brain that will not start loses every call until a person acts). It happens on every unclean stop in a container: a crash, an OOM kill, and Docker's SIGKILL after its 10 s grace, which shutdown can exceed in an outage (a 10 s bound per capture try plus the 5 s owner-alert bound). Container host names also change per container, so the line reads "another host". The "unprovable" line is clear enough to act on: it names the pid and host and says to check, then remove `brain.lock`. It does not say how to check from inside a container. Ask for: a stop grace period longer than the shutdown bounds, and a runbook step. |
| (b) | No start marker outside Linux; a reused pid is refused as live | **Low** | Production is presumably Linux. Observed on macOS: the line names this very pid. See SBR-4 for the wording. |
| (c) | Read-then-unlink gap at release | **Low, limit to register** | On one host a live holder is never judged dead (checked: pid alive gives live, EPERM gives live, hostile contents give unreadable). The only way another lock appears at the path while a live holder releases is SBR-1's rename-aside window, so "unreachable" is true only once SBR-1 is fixed. |
| (d) | No test runs the real entry point | **Low** | See SBR-7: it mirrors today; nothing stops drift. |
| (e) | `pnpm chat` takes no lock | **Medium** | See SBR-3: fix it by giving chat its own spool, not the brain's lock. |
| (f) | `app.ts` is 416 lines | Low | Pre-existing over 400. |
| (g) | Documents not updated | Medium, documents | Runbook step 1's file list, step 3 ("nothing prevents a second brain from starting") and `docs/limitations.md:935` are now wrong. |

## The unruled choices, judged

1. **Four refusal lines.** Accept. Each says what to do. None prints a path; each names `brain.lock` relative to the spool directory. Fix the "live" line's advice (SBR-4).
2. **Host cleaned to printable ASCII and cut at 64.** Accept. Pinned by two tests; S13 and my B16/B17 are killed. Printing the host at all for "live" is avoidable (SBR-5).
3. **A new start marker (Linux `boot_id:starttime`).** Accept. The `/proc/<pid>/stat` parse (after the last `)`) is right and unit-tested. Not run on Linux here: the marker reading itself and the namespace proof are "not run".
4. **A new symlink refusal.** Accept. Observed: a symlink to `/etc/hosts` is refused as `symlink`, and neither the link nor its target changes. `wx` on the staged name refuses a symlink there too (O_EXCL), but my mutation B3 (`w`) survives: nothing tests it.
5. **After three contested rounds, refused as unreadable.** Accept as fail-closed. Two survivors show it is untested: B6 (one round) and B10 (taken anyway after three rounds).
6. **Release in onClose plus a catch in `brain_server`.** Accept the place (Fastify runs onClose hooks in reverse, so a hook added later would run first). The order inside the hook is not enough: SBR-2.
7. **A 900 s hang guard on the two-brains test.** Accept. It asserts no time. Observed: the file took 132 s here (2 tests passed). The cost of a real hang is 15 minutes of a run.

## SB-1: what was checked and held

- Two starts at once on an empty or crashed-free directory: never two holders (40 rounds of 2 real processes; 1,000 rounds of 8 in-process takers).
- The exclusive create: staged file `wx`, 0600 (test-pinned; B4 killed), fsync, `link()`. B1 (`rename` instead of `link`) is killed by 22 tests.
- A refused brain leaves nothing behind: every race round ended with only `brain.lock` (or nothing after release); no staged or broken file was ever left.
- Hostile contents (`zz_rv_hostile.test.ts`, 12 cases, all observed): 50 MB of spaces, a FIFO (no hang), `start_marker` a number, `pid` a string, pid 0, truncated JSON and a directory are all refused as `unreadable`; a symlink is refused as `symlink`; pid 1 (EPERM) and this pid are refused as `live`; a lock of an older version (no marker, no namespace) and one with extra fields and a dead pid are taken over with `took_over`.
- Exit paths of `src/cli/brain_server.ts` (read): a refusal takes no lock and releases nothing; a failed database open, a failed build or a failed listen release it (outer catch; after `app.close()` the second release is a no-op); SIGTERM and SIGINT release it in onClose before `process.exit(0)`; a crash, a second signal, a signal before the handlers are installed (during migrations) or a rejected `started.close()` leave it, and the next start on the same host takes it over with one log line. Release never removes a lock of another token. Not run: the entry point itself (needs a real model).
- The rewrite lock: the moved code is textually the old code (read, diffed); its tests pass in the copy (`w2_13r_rewrite_lock`, `w2_13r2_lock_identity`, `w2_13r2_held_tail`); the only behavioural difference is the `start_marker` field (SBR-8).
- `spool:replay` beside a running brain: `sb1_replay_beside_brain` passes in the copy; the brain's lock is unchanged afterwards.

## SB-2

The pins match what CR3-1 and CR3-2 named (`stages/07_review/output/2026-11-16-w2-r3-caps-and-scope-review.md:111-112`):
- CR3-1 (abandoned during the audit insert): SB2-1 at `audit_insert` and the PostgreSQL proof. Both check that nothing is written and that the next capped call writes exactly one.
- CR3-2's gaps: abandonment at each statement (SB2-1 at four points); before the transaction (SB2-2); inside it before its first statement (SB2-3); abandonment is not a failure and stops the second cap (SB2-4). Start-after-close, the drain loop and the default close bound are pinned by the older `w2_r3c`/`w2_r3d` files, as the implementer says.

The PostgreSQL proof is ordered by a lock and never by time: the holder takes `lock table audit_events in exclusive mode`; the test waits on `pg_locks` waiters (`waitForLockWaiters` polls with no deadline) and checks `pg_stat_activity` shows the audit insert; `alerts.close()` runs; only then does the holder commit. The only clock is the harness's 5 s connect timeout (`tests/postgres/support.ts`), shared by every PostgreSQL proof.

Run in the copy: the proof passed; under M7 it failed with `expected 'returned {"raised":true,"task_id":"00…' to be 'abandoned'`. The harness drops its scratch database in `afterAll` (it ran both times); I did not list databases to confirm.

Mutations: see the table below (M2, M3, M5, M7, M9 repeated; R1 to R4 my own).

## SB-3: "no change of behaviour", shown mechanically

Method (`scratchpad/sb3/compare.py`): each file at `750058d` and at `fae7227` was split into top-level chunks. Whitespace, a leading `export` and import or re-export chunks were ignored, and every old chunk was looked up among all new chunks. The five original files and `check.ts` hold 162 chunks: **157 matched exactly once**, none matched twice, and 5 did not match. Five did not match; each was read:

| Original | Chunks | Where they went | Not identical, and why |
|---|---|---|---|
| `esbuild_reader.ts` | 47 | esbuild_read 17, esbuild_reader 11, esbuild_text 9, esbuild_types 10 | none |
| `lexer.ts` | 24 | lexer_tables 21, lexer 2, plus `tokenize` | `tokenize`: four closures (`endsExpression`, `contextualWord`, `slashReading`, `braceIsBlock`) moved into `slashRules(tokens, () => newline)` in `lexer_slash.ts`. Each closure is identical except `slashReading`'s `newline` became `newline()` (the getter reads the live `let newline`). `slashRules` has its own `last()` over the same `tokens` array, which `tokenize` only pushes to and never replaces. The rest of `tokenize` is identical. |
| `scan.ts` | 24 | scan 9, scan_types 8, scan_tokens 5, plus `extract` and `GLOBAL_OBJECTS` | **A second structural change the implementer did not name:** eleven closures of `extract` (`at`, `isProperty`, `matchParen`, `isMemberDefinition`, `isKey`, `isAliasKey`, `isShorthand`, `destructured`, `isDestructuredAlias`, `calleeOf`, `literalCall`) moved into `tokenReader(tokens)` in `scan_tokens.ts`. Each is textually identical. They close over `tokens` only, and the helpers they call (`isPunct`, `isWord`, `literal`, `MEMBER_MODIFIERS`) moved with them unchanged. The rest of `extract` is identical. `GLOBAL_OBJECTS` gained a formatter's line breaks and trailing comma only. No behaviour change, but the record should name it. |
| `resolve.ts` | 22 | package_files 19, resolve 3 | none |
| `project.ts` | 39 | project 24, trust 12, package_files 1 | the file's head comment was rewritten; the `// --- package trust` divider was dropped; `asRecord` gained `export` and a formatter's line break and trailing comma. |
| `check.ts` | 6 | check 6 | only its import of `linksIntoProject` and `resetTrustCache` moved to `./trust.js` |

- Exports: `esbuild_reader`, `lexer`, `scan` and `resolve` export the same names as before. `project.ts` no longer exports `Trust`, `linksIntoProject`, `resetTrustCache` and `trustPackage`; only `check.ts` and `resolve.ts` used them, and both now import `trust.ts`. No test imports them, and no test import path changed. The one test that reads checker source (`import_boundaries_fix2`, WORDS) still reads `scan.ts`, where the word switch stayed.
- Import cycles (runtime imports among `scripts/import_boundaries/*`, Tarjan): none at `750058d`, none at `fae7227`.
- `pnpm boundaries` in the copy: `import boundaries: ok`, exit 0.
- Differential run (`scratchpad/sb3/diffprobe.sh`): the base checker (copied from `750058d` beside the new one in the copy) and the new checker were run on the same tree for 12 inputs. All 12 gave identical output and exit codes: clean (0, ok); static import; `import()`; `export {..} from`; `export * from`; `import type`; `import * as`; bare `import`; a template-literal `import()`; a computed `import(p)`; a regex and divisions before an `import()`; `createRequire` + `require`. Every forbidden form exits 1.
- Forbidden imports in the copy, each refused (`src/receptionist/rv_probe_*.ts` importing `src/tools/owner/rv_probe_owner.ts`, then removed):
  - static: `no-owner-from-public src/receptionist/rv_probe_static.ts:1 ... public code reaches owner code`, exit 1
  - `import()`: `no-owner-from-public src/receptionist/rv_probe_dynamic.ts:2 ...`, exit 1
  - `export ... from`: `no-owner-from-public src/receptionist/rv_probe_reexport.ts:1 ...`, exit 1
  - `require` (via `createRequire`): 9 violations including `no-owner-from-public ...rv_probe_require.ts:3` and `public-no-code-loading`, exit 1
- The checker's own tests in the copy (`tests/security/import_boundaries*.test.ts`, `w1_owner_only_imports`, `w1_owner_policy_boundary`): 8 files, 624 passed, exit 0.

## Mutation table

Each mutation was applied in the copy, the tests run, and the file restored from the worktree by an absolute-path `cp`; a final byte comparison confirmed every file was restored. Runner: `scratchpad/mutate_rv.py`; specs `scratchpad/spec_sb1.json`, `spec_sb2.json`; results `scratchpad/mut_results.jsonl`.

SB-1 test set: `sb1_start_lock`, `w2_13r2_lock_identity`, `w2_13r_rewrite_lock`, `file_spool`, `file_spool_purge`, `sb1_brain_spool_lock`, `sb1_close_releases_lock_http`, `sb1_replay_beside_brain`, `w2_13r2_held_tail` (the process test was not run per mutation: 132 s each at this load).
SB-2 test set: `sb2_alert_after_close`, `w2_r3d_alert_abandon`, `w2_r3d_two_caps`, `w2_r3c_alert_drain`, `w2_r3d_close_order_http`, `w2_r3_cap_alert` (baseline unmutated: exit 0).

Totals: SB-1, 16 mutations: 9 killed, 7 survived (B26 is equivalent; B13 survives on macOS only). SB-2, 9 mutations: 8 killed, 1 survived.

| Id | Mutation | Result | Killed by (first failing files) | Note |
|---|---|---|---|---|
| B1 | tryCreate: link() replaced by rename() (overwrites an existing lock) | killed | sb1_start_lock, w2_13r2_held_tail |  |
| B2 | tryCreate: no fsync of the staged lock | **survived** | - | Matters little: a lock without fsync could be empty after power loss, then refused as unreadable (fail closed). Not testable without power loss. |
| B3 | tryCreate: staged file opened with 'w' (no O_EXCL; follows a symlink at the staged name) | **survived** | - | Matters a little: only a symlink planted at the random staged name would be followed. No test. |
| B4 | tryCreate: staged file mode 0644 | killed | sb1_start_lock |  |
| B5 | breakDead: never checks it moved the dead holder's lock | **survived** | - | **Matters**: a breaker removes a live lock. No concurrent-breaker test (SBR-1). |
| B6 | start lock: one round instead of three | **survived** | - | Matters a little: contention handling untested. |
| B10 | still contended after three rounds: taken anyway instead of refused | **survived** | - | **Matters**: after three contended rounds a brain starts without the lock. No test drives three contended rounds. |
| B12 | start marker rule inverted (same marker = dead) | killed | sb1_start_lock |  |
| B13 | own facts carry no start marker | **survived** | - | Survives on macOS only: the Linux branch of the first test (`typeof start_marker === "string"`) would kill it. Not run on Linux. |
| B16 | host sanitiser lets spaces through | killed | sb1_brain_spool_lock |  |
| B17 | host cut at 65 | killed | sb1_brain_spool_lock |  |
| B20 | staged file never unlinked | killed | sb1_start_lock, w2_13r2_held_tail |  |
| B21 | breakDead never links a live lock back | **survived** | - | **Matters**: same gap as B5 (SBR-1). |
| B24 | start lock ignores the injected marker reader in the proof | killed | sb1_start_lock |  |
| B25 | release removes any regular lock file (token not compared) | killed | sb1_start_lock |  |
| B26 | a lock that cannot be read is treated as missing (retried, then created over) | **survived** | - | Equivalent here: a non-file lock still ends refused as unreadable (the final `link()` meets EEXIST). |
| M2 | no check before the transaction | killed | sb2_alert_after_close |  |
| M3 | no first check inside the transaction | killed | sb2_alert_after_close |  |
| M5 | no check before the task insert | killed | w2_r3d_alert_abandon |  |
| M7 | no check after the audit insert (CR3-1) | killed | sb2_alert_after_close, w2_r3d_alert_abandon |  |
| M9 | an abandonment handled as a failure | killed | sb2_alert_after_close |  |
| R1 | after the audit insert an abandonment RETURNS (commits) instead of throwing | killed | sb2_alert_after_close, w2_r3d_alert_abandon |  |
| R2 | the signal is read once at the start (a snapshot), not before each statement | killed | sb2_alert_after_close |  |
| R3 | an abandonment inside the transaction is turned into a plain result after the rollback | killed | sb2_alert_after_close |  |
| R4 | the CR3-1 check only for the withheld cap | **survived** | - | Low: SB2-1 and the PostgreSQL proof use the withheld cap only; a cap-specific regression of the CR3-1 check is not pinned for per_day and per_number. |


## Tests that can fail from load alone

- None of this lane's tests asserts on wall-clock time (searched: no `Date.now`, `performance.now` or `setTimeout` in them; the only `toBeLessThan` compares source-text offsets).
- Their timeouts are the configs' 90 s (`vitest.config.ts`, `vitest.pg.config.ts`) and the process test's 900 s; all are hang guards.
- Under this load every lane test I ran passed: the two-brains file took 132 s against its 900 s guard; the HTTP close test about 46 s within its file group.
- Not this lane's: the PostgreSQL harness's 5 s connect timeout (`tests/postgres/support.ts`) is wall-clock, and the implementer's note on `w2_15r3_late_landing` (30 s guard) stands.
- No finding against this lane under this heading.

## Limits to register (`docs/limitations.md`) and the runbook

Limits:
1. SBR-1 until fixed: three or more brains starting at once on a dead lock can both hold it.
2. SBR-2 until fixed: a spool write stuck past its 10 s bound at shutdown can land after the lock is released.
3. Containers (weakness a): every unclean stop leaves `brain.lock`, refused as `unprovable` (other pid namespace, other host name), until a person removes it. Restart policies loop on the refusal.
4. Outside Linux (weakness b): a reused pid is refused as `live`, and the line can name an unrelated process or the refusing brain itself.
5. The Linux start marker and the namespace proof were not run on Linux (this machine is macOS).
6. The release-time gap (weakness c), unreachable on one host only once SBR-1 is fixed.
7. `brain_server` itself is not executed by any test (weakness d).
8. Replace row `docs/limitations.md:935` ("Two brain processes ... Not prevented"): now prevented by `brain.lock`, with limits 1 to 4.

Runbook (`docs/runbooks/operations.md`):
- Section 5, step 1 (the file list): add `brain.lock`: the brain's start-up lock (pid, host, a random token; on Linux the pid namespace and start marker; no caller data; mode 0600). It is there exactly while a brain runs on this directory, and after a brain that died without a clean stop.
- Section 5, step 3: two brains are now refused; `spool:replay` and `retention:purge` do not take or touch `brain.lock` and may run beside a brain (proven in simulation by `sb1_replay_beside_brain`).
- A new step, "the brain refuses to start because of brain.lock":
  - Read the refusal line: it names the reason, the pid and the host.
  - Find out whether that pid is a brain: on the host named, `ps -o pid,lstart,command -p <pid>` shows whether it is `tsx src/cli/brain_server.ts` and when it started (after the lock file's time, it is a reused pid). In containers, check with the container runtime that no container of this service is running with this volume (`docker ps` for the service), because the pid inside a stopped container cannot be checked from the next one.
  - Only when no brain uses the directory: remove `brain.lock` (only that file) from the spool directory, then start the brain. Never remove it while any brain process may still run on that directory, or on another host or container that mounts it.
  - A symbolic link at `brain.lock` is never followed: find out who made it before removing the link.
  - A take-over is logged as `spool_start_lock_taken_over` with the old pid; nothing to do.
- Container deployments: set the stop grace period longer than the shutdown's bounds (at least 30 s), so a normal stop releases the lock.

## Commands run (exit codes)

All in the copy unless marked "worktree (read)".

| # | Command (where) | Exit | Observed |
|---|---|---|---|
| 1 | `git log`, `git status --short`, `git diff --stat 750058d fae7227`, `git diff`/`git show` of the named files (worktree, read) | 0 | 31 files changed; clean tree |
| 2 | `cp -R <worktree> scratchpad/rv-sweep-b` | 0 | real copy, `node_modules` included |
| 3 | `pnpm exec vitest run tests/unit/adapters/spool tests/unit/cli/sb1_brain_spool_lock.test.ts tests/integration/http/sb1_close_releases_lock_http.test.ts tests/integration/cli/sb1_replay_beside_brain.test.ts tests/integration/services/w2_13r2_held_tail.test.ts` | 0 | 11 files; 78 passed, 1 skipped (Linux-only) |
| 4 | `pnpm exec vitest run tests/integration/cli/sb1_spool_lock_processes.test.ts` | 0 | 2 passed; 132 s |
| 5 | `pnpm exec tsx scratch_review/race_inproc.ts 2 300 fresh` / `2 300 dead` / `3 300 dead` | 0 / 0 / 0 | two holders in 0 rounds each |
| 6 | `pnpm exec tsx scratch_review/race_inproc.ts 6 1000 dead` / `8 1000 fresh` | 0 / 0 | **9 of 1000** rounds with two holders / 0 of 1000 |
| 7 | `pnpm exec tsx scratch_review/race_procs.ts 2 40 fresh` (real processes) | 0 | 0 of 40 |
| 8 | same script, `2 40 dead` and `6 40 dead` | stopped by me (TaskStop) | stopped unread: the mutation sweep was about to edit the source those children load; re-run on a pristine copy (row 9) |
| 9 | in `scratchpad/rv-race` (pristine `src` from the worktree): `tsx race_procs.ts 2 30 dead`; `tsx race_procs.ts 6 25 dead`; `tsx race_inproc.ts 6 2000 dead` | 0 / 0 / 0 | 0 of 30; **4 of 25**; **18 of 2000** |
| 10 | `pnpm exec vitest run tests/integration/http/zz_rv_late_write_after_release.test.ts` (twice, second with `--silent=false`) | 0, 0 | ORDER shows `lock_released` before `append_landed` |
| 11 | `pnpm exec vitest run tests/unit/adapters/spool/zz_rv_break_race.test.ts --silent=false` | 0 | `{"P":"held","R":"held","qResult":false,"onDisk_is_R":true}` |
| 12 | `pnpm exec vitest run tests/unit/adapters/spool/zz_rv_hostile.test.ts --silent=false` | 0 | 12 cases as listed under SB-1 |
| 13 | `PG_TEST_ADMIN_URL=... pnpm exec vitest run --config vitest.pg.config.ts tests/postgres/sb2_alert_audit_abandon.pgtest.ts` | 0 | 1 passed |
| 14 | same, with M7 applied (then restored by `cp`, `cmp` equal) | 1 | `expected 'returned {"raised":true,...}' to be 'abandoned'` |
| 15 | `pnpm exec vitest run` on the six SB-2 files (baseline, unmutated) | 0 | 6 files, 41 passed |
| 16 | `python3 mutate_rv.py spec_sb1.json mut_results.jsonl`; `python3 mutate_rv.py spec_sb2.json mut_results.jsonl` | 0 | 25 mutations; every file restored (no `restore_mismatch`; `diff -r` of `src` against the worktree: identical) |
| 17 | `pnpm boundaries` | 0 | `import boundaries: ok` |
| 18 | four forbidden-import probes, `pnpm -s boundaries` each | 1, 1, 1, 1 | each refused (`no-owner-from-public`); probes removed |
| 19 | `sb3/diffprobe.sh` (base vs new checker, 12 inputs) | 0 per pair | 12 of 12 identical output and exit codes |
| 20 | `pnpm exec vitest run` on `tests/security/import_boundaries{,_d030,_fix1,_fix2,_fix3,_rules}.test.ts`, `w1_owner_only_imports`, `w1_owner_policy_boundary` (after removing my base checker copy; `diff -r scripts`: identical) | 0 | 8 files, 624 passed |
| 21 | `python3 sb3/compare.py`; `python3 sb3/closures.py` (scan and lexer); the cycle check (`git show` of both revisions, Tarjan) | 0 | as in the SB-3 section |


## Scratch files left in the copy (not in the worktree)

`scratch_review/` (race scripts), `tests/unit/adapters/spool/zz_rv_break_race.test.ts`, `tests/unit/adapters/spool/zz_rv_hostile.test.ts`, `tests/integration/http/zz_rv_late_write_after_release.test.ts`. Temporary directories under `$TMPDIR` named `rv-race-*`, `rv-break-*`, `rv-hostile-*`: none left (the one the stopped run left was removed by absolute path). No child process of mine is still running. Scratch databases: only the two the PostgreSQL harness created and dropped in `afterAll`; none of mine left that I know of, not confirmed by listing.
