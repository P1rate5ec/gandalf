# Sweep B, fix round 2: implementer's record (2026-11-17)

Branch `rebuild/sweep-b`, worktree `var/wt/sweep-b`, base `490e34c` (round 1 as `82a286d` and
`912384e`, plus the reviewer's check `stages/07_review/output/2026-11-17-sweep-b-round1-check.md`).
Two roles: each test was written first and shown red, then the code. The implementer made no git
state change; the coordinator commits. What is claimed here is "implemented and tested in
simulation" only. Nothing is deployed, and nothing was run on Linux.

Inputs: the coordinator's rulings C1, C2, C3 and C5 (SBC-4 is registered as a runbook item, with
no code). The reviewer's scratch tests (`zz_rv2_seal_refuses_capture`, and G8 in
`zz_rv2_fault_attack`) were read only. Their scenarios are re-written here as pins, without the
reviewer's `setTimeout` waits: ordering is by the injected timer and by gates.

## C1 (SBC-1, High): the seal is removed; the lock is released only when nothing can still write

### Tests, with their red lines (run against `490e34c`, before the code)

| Test | Red line |
|---|---|
| `tests/integration/http/sb1r2_release_upstream_quiet_http.test.ts`, "the reviewer's scenario". The call ends while the database is down and the spool refuses (ENOSPC), so the capture stays with the keeper. Then the spool comes up and the database hangs, and the app closes. The test fires the keeper's bound (A) and then the release's own bound (C), while the inner database bound (B) stays pending. It expects the lock to be still on disk when close returns, one `spool_start_lock_kept` line (warn, `event` only), then B fired, and the words in `leads.jsonl`. | `AssertionError: the lock was not released: expected [ 'released' ] to deeply equal []` (round 1 sealed and released at once) |
| same file: a sweep still running at close (its orphan pass waits on the hung database) keeps the lock, with one line | `AssertionError: expected [ 'released' ] to deeply equal []` |
| same file: with nothing outstanding, the lock is released at close (a guard against over-keeping) | passed on the old code, by design |
| `tests/integration/http/sb1r2_capture_work.test.ts`: a keeper's last try that lost its bound, its inner attempt pending, is outstanding until it settles; a session queue item (late input after `/end`, a second one queued behind the first) is outstanding while it waits and runs; a watched session's turn and end are outstanding while they run; `releaseAfterLastWrite` with the spool idle and a try outstanding releases only after the try settles; with the bound passing while a try is outstanding it keeps the lock and logs one line; with no capture work given it keeps the lock and logs one line; with a write queued after the capture work went quiet it waits again; with a spool that has no `writing()` it keeps the lock | `Error: Cannot find module '../../../src/http/brain/capture_work.js'` (the whole file: the module is new) |
| the round-1 scenario still holds: `sb1r1_release_after_last_write_http.test.ts` "a spool write still in flight at close: the release waits for it to land" (unchanged) | it ran red only because its file now imports `CaptureWork` (`Cannot find module`). It is green after the code, unchanged in substance. |
| `tests/unit/cli/sb1_brain_spool_lock.test.ts`, the failed-start pin, now expects `capture_work: work` in the catch's release and in the app's deps (a `const work = new CaptureWork()`) | `AssertionError: expected 'import { readFileSync } from "node:fs…' to match /catch \(error\) \{…/` |
| `tests/unit/adapters/spool/sb1r1_spool_idle.test.ts`, changed (see below) | `TypeError: spool.writing is not a function` (3 tests) |

### Every writer that can reach the spool after `endAll()`, and how each is counted

All of them are counted in one `CaptureWork` (new, `src/http/brain/capture_work.ts`, 102 lines), from the moment each starts until it settles. A try that lost its bound is still counted, because its inner work runs on.

1. **A keeper try** (`ended_calls.ts`). This covers retries, shutdown's last tries, `add()` after shutdown, and a capacity give-up's last try. Each goes through the session's queue (`onQueue`), and every queue item is counted from the moment it is queued. So an entry that is busy, or whose last try lost its bound while its inner attempt is still pending, keeps the count up. The count lives in `CaptureWork`, not on the entry, so it survives `shutdown()` clearing the entries.
2. **A session queue item** (late input after `/end`, `keepLate`). Counted the same way, while it waits behind another item and while it runs.
3. **A sweep** (`LiveCalls.sweepIdle`): its idle ends, the keeper's tick and the orphan pass, while it runs.
4. **Others found** (unruled additions):
   - a call's end through the live calls (`finalize`: `session.end` and the hand-over to the keeper), so there is no gap between the end settling and `ended.add` starting the shutdown try;
   - the session's own work as the live calls see it (`watchSession`): its turns (greeting, input, transfer result) while they are iterated, its reports (`noteSpoken`, `applySpokenReport`, `auditDroppedReport`), its `end` and its `retryCapture`. A turn or an end in flight can still call `appendRecord`, for example a turn running when `endAll` ends its session, or a `greet` failure's `session.end`.
   - Writes already handed to the spool (`appendRecord`'s bounded append that lost its bound) are in the spool's own queue, so `writing()` covers them.

Each next stage is counted before the stage that starts it stops being counted. So the count never reaches zero while work is still on its way to the spool.

### The change

- **The seal is deleted.** `sealWrites` and the sealed refusal are removed from the port (`port.ts`), the file spool (`file_spool.ts`: the `sealed` flag, `sealWrites()`, and the refusal in `serialize`) and the release (`spool_lock_release.ts`). Nothing refuses a spool write. The spool gains `writing(): boolean` (optional on the port), which is true while a write is queued or running.
- **The release rule** (`releaseAfterLastWrite`). The lock is released only when, at one synchronous check, `!spool.writing() && !capture_work.busy()`. Nothing is awaited between that check and the start of `lock.release()`. Until then the release waits for `spool.idle()` and `capture_work.quiet()` together, and checks again. The wait runs under the one bound of the injected timer, which is asked for once and only when a wait is needed (round 1 asked for it at once). When the bound passes, the lock is KEPT and one warning line `spool_start_lock_kept` (`event` only) is logged. When the app cannot tell, the release keeps the lock and logs the line without waiting. "Cannot tell" means no `capture_work` was given, or the spool has no `idle` or no `writing`.
- **The app** (`app.ts`, still 408 lines). Close passes the live calls' `CaptureWork` to the release. With no live calls (no model configured) nothing can write, so it passes a fresh, idle one. A new optional dep `capture_work` lets the caller hand the app its own `CaptureWork`, which the live calls then use. The lines were paid for by compacting `BrainControl`'s two arrow functions (same behaviour).
- **`brain_server`'s failed-start release** (`brain_server.ts`). It creates one `CaptureWork`, gives it to the app (`capture_work: work`), and uses the same one in the catch's release. So the second guarded release follows the same rule. When the app was never built (the database did not open), nothing could have written and the count is zero. When the app's close kept the lock, the catch waits again under its own bound and releases only if everything is quiet by then; otherwise it keeps the lock and logs a second kept line.
- **`live_calls.ts`** (400 lines). It wraps each session it creates (`watchSession`), counts `finalize` and `sweepIdle`, and gives the keeper its `CaptureWork`. To stay within 400 lines, the seven-name type re-export became `export type * from "./live_types.js"` (the same seven types; `live_types.ts` exports exactly those), and `remember()` was folded into the new `ending()`.

### Tests removed or changed (superseded by C1)

- `tests/unit/adapters/spool/sb1r1_spool_idle.test.ts`:
  - "idle() waits for a write held in flight … sealWrites() refuses while they are pending" became "… writing() says so while they are pending (r2 C1)". `expect(spool.sealWrites(), "a write is pending").toBe(false)` became `expect(spool.writing(), …).toBe(true)`, and the closing `sealWrites()` true became `writing()` false.
  - "after sealWrites() every write is refused and nothing more is written" is **replaced** by "after idle() the spool still takes writes: a later write lands", which also checks that no `sealWrites` exists. The old assertions (`append` and `markReplayed` reject) are the behaviour C1 forbids.
  - "a spool with nothing written is idle at once and can be sealed" became "… and not writing" (`writing()` false).
  - The header comment and the describe title now describe `writing()`.
- `tests/integration/http/sb1r1_release_after_last_write_http.test.ts`:
  - "a write queued between idle() and the seal: the seal is refused, the release waits again, and releases only once the seal holds" is **replaced** by "a write queued after idle() resolved: writing() says so at the check, the release waits again, and releases once nothing is writing". The steps are `writing true, idle, writing false, released`.
  - "an idle file spool: released at once, and the spool takes no more writes" is **replaced** by "… released at once, and a later write still lands (nothing refuses a write)". The old `rejects.toThrow()` and "no leads.jsonl" are inverted.
  - It imports `CaptureWork`, and both replaced tests pass one. The other four tests are unchanged.
- `tests/unit/cli/sb1_brain_spool_lock.test.ts`: the failed-start regex now expects `{ spool, spool_lock: spoolLock, capture_work: work }`, plus two new asserts: `const work = new CaptureWork();`, and `capture_work: work` present twice.

## C2 (SBC-2, High): one read error under a breaker never lets two takers hold the lock

### Tests, with their red lines (`tests/unit/adapters/spool/sb1r2_break_fault.test.ts`, new)

All of them use gates on the real file system and one injected EIO (`vi.mock` of `node:fs/promises`).

| Test | Red line |
|---|---|
| The reviewer's G8 with one EIO on the lock's `lstat`. X passes over a crashed breaker's level 0, holds level 1, and its read fails. Then W (paused before linking level 1) and a fresh Z race. The test expects X not "changed", the passed-over file kept and X's own file removed, exactly one of Z and W holding, and the lock on disk being the holder's. The test waits on `Promise.race` of each gate with the taker's own end, because after the fix W is refused before it reaches its second gate. | `AssertionError: an EIO read is never 'changed': expected 'changed' not to be 'changed'` |
| the same with one EIO on the lock's `readFile` | the same line |
| an outcome of `changed` (the lock now carries another token) removes only its own file; the passed-over file stays | `AssertionError: the passed-over file stays: expected false to be true` |
| a throw (EIO on the lock's `unlink`) removes only its own file; the passed-over file stays; the lock is untouched | `AssertionError: the passed-over file stays: expected false to be true` |
| `broken`: the passed-over files and its own are removed | passed on the old code, by design (a guard against keeping litter) |
| the rewrite lock (`leads.lock`) shares the rule: one EIO on its `readFile` keeps the passed-over file and removes nothing else | `AssertionError: expected 'changed' not to be 'changed'` |

### The change (`src/adapters/spool/lock_file.ts`, 256 lines)

- In `breakDead`'s `finally`, the passed-over files are unlinked only when the outcome is `broken`. On any other outcome, and on a throw (no outcome), only the breaker's own file is unlinked.
- In `removeIfStill`, `readRegular` returning `"unreadable"` gives a new outcome, `{ kind: "unreadable" }`. That covers an `lstat` or `readFile` error other than ENOENT, a non-regular file and unparseable contents. It is never `changed`, and nothing is removed.
- `BreakOutcome` is now `broken | changed | contended (breaker always set) | blocked | unreadable`. `blocked` (C3) is what used to be `contended` with no breaker: an unreadable breaker file, or the three levels used up.
- The rewrite lock (`rewrite_lock.ts`) is unchanged. It still skips on anything but `broken`, so it gets the rule through the shared code.

## C3 (SBC-3, Low): two refusal lines corrected

### Tests

- `tests/unit/cli/sb1_brain_spool_lock.test.ts` (new tests):
  - the table cases `starting` and `breaker_files`, each with its exact line;
  - "starting: … says another brain is starting now, not that brain.lock is held by it, and names no host for this host";
  - "starting on another host: the host is printed, printable and cut";
  - "breaker files: … names the breaker files by their pattern, relative to the spool directory, and no path".
  - Red: `expected [ undefined ] to deeply equal [ Array(1) ]` (×2), and `the given combination of arguments (undefined and string) is invalid` (×3: the old switch returned nothing for the new reasons).
- `tests/unit/adapters/spool/sb1r1_break_serialised.test.ts`, **changed** (four assertions and their titles):
  - "a taker that finds another taker breaking the same dead lock": `reason: "live"` became `reason: "starting"` (the holder is still `{ pid: process.pid, host: hostname() }`);
  - "three crashed breakers in a row": `reason: "unreadable"` became `reason: "breaker_files"`;
  - "its holder alive (pid 1)": `reason: "live"` became `reason: "starting"`;
  - "a breaker file that cannot be read": `reason: "unreadable"` became `reason: "breaker_files"`.
  - Red before the code: `expected { status: 'refused', …(2) } to deeply equal { status: 'refused', …(2) }` and `… …(1) …` (two each).

### The change

- `start_lock.ts`: `SpoolStartLockResult` gains the reasons `starting` (with holder) and `breaker_files`. A break that ends in neither `broken` nor `changed` is refused, never waited for (`refusedBreak`):
  - `contended` becomes `starting`, with the breaker's pid and host;
  - `blocked` becomes `breaker_files`;
  - `unreadable` re-inspects the lock and gives `symlink` when a link is there now (C5), else `unreadable`.
- `brain_spool_lock.ts` gains two lines:
  - `starting`: "Another brain is starting on this spool directory right now (pid N on this host is taking over the spool directory's start-up lock). Two brains must never share one spool directory: give a second brain a spool directory of its own (SPOOL_DIR), or start this one again once that brain has started or stopped." For another host it says "pid N on host H", with H printable and cut to 64 as in B5. For this host, no host is printed.
  - `breaker_files`: "Breaker files beside the spool directory's start-up lock block start-up, not brain.lock itself: files named brain.lock.*.break* in the spool directory, … Check that no brain is starting on this spool directory, then remove the files named brain.lock.*.break* from the spool directory." It gives the pattern relative to the spool directory and no path.

## C5 (SBC-5, Low): the symlink refusal during a break is pinned

- The test (`sb1r2_break_fault.test.ts`) puts a symbolic link at `brain.lock`, pointing to a copy of the dead lock, between the taker's inspect and its break (the taker is gated before linking its breaker file). It expects `{ status: "refused", reason: "symlink" }`, the link and its target untouched, and the breaker's own file removed.
- On the code it passes (as on `490e34c`, where the round-1 `changed` path re-inspected and refused `symlink`). It is red under the reviewer's surviving mutation V2: see C5-V2 in the table below.

## SBC-4

Registered for the runbook only. No code.

## Mutation check (my own, in a fresh copy re-synced from the worktree)

The runner is `fx_mutate.py`. It applies one mutation in the scratch copy, runs the listed tests there, restores the file with an absolute-path `cp` from the worktree, and checks after the last mutation that every file matches the worktree again.

Every C1 run used the four C1 test files (`sb1r2_release_upstream_quiet_http`, `sb1r2_capture_work`, `sb1r1_release_after_last_write_http`, `sb1r1_spool_idle`). Every C2, C3 and C5 run used `sb1r2_break_fault`, `sb1r1_break_serialised`, `sb1r1_fs_faults` and `sb1r1_break_race_rounds`. M12 and O1 also ran `tests/unit/cli/sb1_brain_spool_lock.test.ts`. After the last mutation every file matched the worktree again (no `restore_mismatch`).

| Id | Mutation | Verdict | Killed by (first failing assertion) |
|---|---|---|---|
| C1-M1 | release with a busy keeper entry: the keeper's try is not counted (`onQueue(..., undefined)` in `tryOnce`) | killed | capture_work "a keeper's last try at shutdown that lost its bound …": `the inner attempt is still pending: expected false to be true`. The HTTP pin alone would not kill it, because the watched session's own `retryCapture` is counted too (see Weaknesses). |
| C1-M2 | release with a non-empty session queue: late input is not counted (`keepLate`'s queue item) | killed | capture_work "a session queue item …": `two items are queued: expected false to be true` |
| C1-M3 | release although the bound passed | killed | HTTP "the reviewer's scenario": `expected [ { started: 2, landed: +0 } ] to deeply equal []`, plus the release-on-its-own "bound passes" tests |
| C1-M4 | a write refused at shutdown: the spool is sealed when the bound passes and the lock is kept | killed | HTTP "the reviewer's scenario": the words never land, so the test's `until` waits until its 90 s hang guard (`Test timed out in 90000ms`). This is a hang guard reached by design, not load. |
| C1-M4b | a write refused at shutdown: the spool is sealed as the lock is released | killed | sb1r1 HTTP "an idle file spool: released at once, and a later write still lands": `Error: the spool takes no more writes (sealed at shutdown)` |
| C1-M5 (own) | a running sweep is not counted | killed | HTTP "a sweep still running at close": `close waits on the release's bound: expected true to be false` |
| C1-M6 (own) | a call's end (`finalize`) is not counted | **SURVIVED** | Judged equivalent at the release: the release runs only after `endAll()` has resolved, and `endAll` awaits every pending `finalize` (a live call stays in `byId` until its end resolves). A `finalize` started elsewhere (an `/end` in flight, a sweep) is awaited by `endAll` the same way, or is counted by the sweep. Inside it, the watched `session.end` is counted, and the keeper's shutdown try is queued (and counted) in the same continuation. The count stays as a defence in depth. |
| C1-M7 (own) | a session's turns are not counted (`watchSession` passes the stream through) | killed | capture_work "a watched session's end and its turns …": `a turn is running: expected false to be true` |
| C1-M8 (own) | the release ignores the capture work (spool idle only) | killed | capture_work "the spool is idle but a capture try is outstanding": `not released while the try is outstanding`, and the HTTP pins |
| C1-M9 (own) | no check after the wait (released as soon as both went quiet once) | killed | sb1r1 HTTP "a write queued after idle() resolved": `expected [ 'writing true', 'idle', 'released' ] to deeply equal [ …(4) ]`, and capture_work "a write queued after the capture work went quiet" |
| C1-M10 (own) | the app's close gives the release no capture work | killed | 4 tests, among them sb1r1 HTTP "a spool write still in flight at close …": `expected [] to deeply equal [ { started: 2, landed: 2 } ]`, and two of the sb1r2 HTTP pins |
| C1-M11 (own) | the app cannot tell, yet releases (no capture work treated as quiet) | killed | capture_work "the app cannot tell …": `expected [ 'released' ] to not include 'released'` |
| C1-M12 (own) | `brain_server`'s failed-start release without the app's capture work | killed | sb1_brain_spool_lock "a failed start releases it": the regex no longer matches |
| C2-N1 | passed-over files removed on `changed` | killed | break_fault "a breaker whose outcome is 'changed' …", and sb1r1_break_race_rounds (400 rounds). The rounds test reached its 900 s hang guard under this mutation; the first is a plain assertion. |
| C2-N2 | an EIO read of the lock treated as `changed` | killed | break_fault G8 (lstat), G8 (readFile), rewrite lock: `an EIO read is never 'changed'` |
| C2-N3 (own) | passed-over files removed on a throw | killed | break_fault "a breaker whose unlink of the lock throws …": `the passed-over file stays: expected false to be true` |
| C2-N4 (own) | passed-over files removed whatever the outcome (round 1's `finally`) | killed | break_fault G8: `the passed-over file is kept`, and "changed" |
| C2-N5 (own) | its own breaker file kept on a non-`broken` outcome | killed | 9 tests, among them sb1r1_break_serialised "under its breaker file finds the lock no longer the dead holder's" and the 400 rounds |
| C2-N6 (own) | an unreadable breaker file treated as `changed` (look again) | killed | sb1r1_break_serialised "a breaker file that cannot be read …": `expected { status: 'refused', …(2) } to deeply equal { status: 'refused', …(1) }` |
| C5-V2 | `removeIfStill` follows a link (`readLock` instead of `readRegular`) | killed | the C5 pin, run alone under the mutation: `expected { Object (status, lock, ...) } to deeply equal { Object (status, reason) }` (the taker removed the link and held the lock). The full set also failed three C2 tests. |
| C3-O1 (own) | a live breaker refused as `live` (round 1's reason) | killed | sb1r1_break_serialised "its holder alive (pid 1) …" |
| C3-O2 (own) | blocking breaker files refused as `unreadable` (round 1's reason) | killed | sb1r1_break_serialised "a breaker file that cannot be read …" |

That is 13 C1 rows (12 killed, 1 judged equivalent), 6 C2 rows (all killed), C5-V2 (killed) and 2 C3 rows (killed).

## Unruled choices

1. **Two extra writers counted** (C1): a call's end through the live calls, and the session's own work through `watchSession` (turns, reports, end, retry). Both can reach `appendRecord` after `endAll()` has started.
2. **`writing()`** is the name of the synchronous check on the spool. It is optional on the port, like `idle()`. A spool without it keeps the lock.
3. The release asks the timer for its bound only when it has to wait. With nothing outstanding it asks for nothing (round 1 always asked).
4. The kept line's text now says a write "could still be on its way at close". Its fields are unchanged (`{ event: "spool_start_lock_kept" }`).
5. **`starting` also covers a breaker that cannot be proven alive** (another host or pid namespace). Round 1 called that `unprovable`. The line prints the host only when it is another host.
6. An `unreadable` break outcome re-inspects `brain.lock` once to tell a symlink from other unreadable states (C5). A transient error therefore refuses as `unreadable`, and the operator can simply start again.
7. **Two kept lines on a failed start.** In `brain_server`'s failed start, when the app's close kept the lock, the catch's release waits again under its own bound. It can then release (if quiet), or keep the lock with a second kept line.
8. `live_calls.ts`: `export type *` for the same seven types, and `remember()` folded into `ending()`. `app.ts`: the two `BrainControl` arrows compacted. Both only hold the line limits.

## Weaknesses

- **A stream that is never closed keeps the lock.** A turn stream that a consumer abandons without `return()` (never resumed, never closed) keeps `CaptureWork` busy, so close keeps the lock (fail closed on the lock, with the kept line). I did not find a route in the app that drops a started stream without closing it, but a slow consumer at close also delays the release up to the bound.
- **A hung orphan pass keeps the lock.** A sweep whose orphan pass waits on a hung database keeps the lock at close, although the orphan pass never writes to the spool. This follows the ruling ("no sweep tick is still running"), at the cost of a kept lock whenever the database hangs.
- **Redundant counting hides some mutations at the HTTP level.** The counting is layered (queue items, plus the watched session's own methods), so C1-M1 is killed by the unit test, which uses an unwatched stand-in session, and not by the HTTP pin (see the table). Each layer has its own unit pin.
- **The tests cannot see every microtask ordering.** The "each next stage is counted before the previous one ends" argument is by reading the code. No test can observe every microtask interleaving. C1-M6 (finalize not counted) is the case where the layers overlap; see the table.
- **No real-process proof, and nothing on Linux.** No test runs a real brain process through a hung database at shutdown; the HTTP pins use the in-process app with the real file spool. Nothing was run on Linux.
- **SBC-4 is unchanged.** Breaker litter is left for the runbook. C2 makes litter slightly more likely, since passed-over files stay after a non-`broken` outcome. G4 and the round-1 tests show that a stale file blocks no later start, and the C3 line names the files when they do block.

## Files over 400 lines

None of the files touched, except `src/http/brain/app.ts` at 408, which is unchanged in length (408 before and after). `src/http/brain/live_calls.ts` is 400.

## Commands (final, worktree, with real exit codes)

Load on the machine was about 78 to 94 throughout.

| Command | Exit | Counts |
|---|---|---|
| `pnpm lint` | 0 | 921 files checked, no fixes (a first run failed with exit 1 on one `useYield` error in my new test; fixed, then 0) |
| `pnpm typecheck` | 0 | |
| `pnpm boundaries` | 0 | "import boundaries: ok" |
| `pnpm exec vitest run tests/unit/adapters/spool tests/unit/cli tests/integration/cli tests/integration/http tests/unit/receptionist/sb2_alert_after_close.test.ts tests/unit/receptionist/w2_15r2_end_bound.test.ts tests/unit/receptionist/w2_15r3_late_landing.test.ts tests/security tests/e2e tests/unit/http` (the ruled set, plus `tests/unit/http` for the keeper tests) | **1** | 99 files: 98 passed, 1 failed. Tests: 1503 passed, 1 failed, 1 skipped. The failure is `tests/unit/cli/ci_local.test.ts` "F6 … timed out: resolves promptly and the grandchild holding the pipes is killed": `expected NaN to be greater than 0`. That existing test gives a child process 500 ms of wall clock to print its grandchild's pid; under this load it printed nothing in time. I did not touch it; its last commits are `681a95e` and `f497cf9`. |
| `pnpm exec vitest run tests/unit/cli/ci_local.test.ts` (that file alone, right after) | 0 | 116 passed |
| `pnpm sim:all` | 0 | fixtures: 65 passed, 0 failed |
| the C1 set before the code (red) | 1 | 5 files failed; 6 tests failed, 13 passed, and two files failed to load (`capture_work.js` missing) |
| the C1 set after the code | 0 | 5 files, 33 passed |
| the C2, C3 and C5 set before the code (red) | 1 | 3 files failed; 14 tests failed, 20 passed |
| `pnpm exec vitest run tests/unit/adapters/spool tests/unit/cli` plus the three C1 HTTP files, after the code | 0 | 22 files, 331 passed, 1 skipped |
| mutation runner `fx_mutate.py fx_spec_r2.json` (scratch copy) | 0 | 22 mutations, 21 killed, 1 survived (C1-M6, judged equivalent) |
| `fx_mutate.py fx_spec_r2_v2.json` (V2 against the C5 pin alone) | 0 | killed |

Not run, as ruled: the whole `pnpm check` and `pnpm test:pg`.
