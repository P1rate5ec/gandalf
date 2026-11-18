# Sweep B, fix round 2: reviewer's check

**Reviewer:** the agent that wrote the first review of sweep-b and the check of fix round 1. It wrote none of the code under test.

**Date:** 2026-11-18. All runs happened after 12:15 today.

**Diff:** `490e34c..9110cf6` on `rebuild/sweep-b`; tests in `dd770d9`, code in `9110cf6`. Implementer's record: `stages/05_implement/output/2026-11-17-sweep-b-round2-fixes.md`.

**Where things ran:** the worktree was only read. Everything ran in two fresh real copies made with `cp -R` from the worktree, both with real `node_modules` directories, not symlinks:
- `scratchpad/rv4-sweep-b`: suites, scratch tests and races;
- `scratchpad/rv5-sweep-b`: mutations.

## Verdict: approved with fixes

C1 and C2 both hold. The seal is gone. A late capture now lands, and the lock is kept while that capture is still on its way. One read error no longer lets two takers hold the lock.

Three Low findings remain. None loses a lead, and every one of them fails closed on the lock:
- **SBD-1:** one route leaves the capture count stuck above zero.
- **SBD-2:** one refusal line does not name the file that blocks.
- **SBD-3:** a missing pin.

**My advice: merge the start-up lock in this wave.** I would like the one-line fix for SBD-1 made before the merge. If there is no room for it, merge with SBD-1 registered as a limit (see "Merge or hold" at the end).

## Final status of every finding

| Id | Final status | Evidence |
|---|---|---|
| SBR-1 take-over race, two holders | **closed** | Races on round 2 (see "Commands" below), all exit 0. In-process, 6 takers, dead holder, 2,000 rounds: 0 rounds with two holders, 0 with no holder, 0 with leftover files. Refusals were 6,287 `live` and 3,713 `starting`. With a crashed breaker's file present each round, 2,000 rounds: 0 / 0 / 0 (refusals 4,807 `starting`, 5,193 `live`). Six real processes, dead holder, 30 rounds: 0 / 0 / 0. My gated attacks G1, G2, G3, G4 and G7 pass on round 2: one holder, and a live lock is never removed. |
| SBR-2 lock released before the last spool write | **closed** | Two runs, both exit 0. (a) My round-1 scenario, with the inner attempt finishing first (`zz_rv4_late_capture_lands`, R4b): `append_called, append_landed, lock_released, close_returned:lock_on_disk=false`, and no kept line. With nothing outstanding, the lock is released after the last write has landed. (b) My original first-review late write, re-run with the gate inside the real spool queue (`zz_rv4_late_write_in_queue`): the bound passes while the write is in the queue, so the lock is **kept** and both writes land after close returns. The implementer's `sb1r1` test "a spool write still in flight at close: the release waits for it to land" passes. |
| SBR-3 chat writes the brain's spool | **closed** | Unchanged since round 1. `sb1r1_chat_own_spool` passes. |
| SBR-4 "live" line wording | **closed** | See item 4. |
| SBR-5 host printed | **closed** | See item 4. The host is printed only for another host, and it is cleaned (control bytes become `?`, cut to 64 characters). |
| SBR-6 staged file left after a failed write | **closed** | Unchanged since round 1. `sb1r1_fs_faults` passes. |
| SBR-7 brain_server sequence not tested | **not closed: register it as a limit** | The ruling registers it. It is still not in `docs/limitations.md`. |
| SBR-8 rewrite lock honours a start marker | **closed** | `sb1r1_rewrite_pid_only` passes. |
| SBR-9 contended paths not tested | **closed** | Pinned since round 1. C2-N1 and C2-N2 are killed. |
| SBC-1 the seal lost words | **closed** | See item 1. |
| SBC-2 one read error, two holders | **closed** | See item 3. |
| SBC-3 refusal lines name the wrong file | **closed** | The new lines are `starting` and `breaker_files`. Following the `breaker_files` line recovers start-up (run). The `starting` line has one residual case: SBD-2. |
| SBC-4 breaker leftovers never cleaned | **closed as a runbook item** | Breaker leftovers are still tolerated: `zz_rv2_litter_tolerated` passes on round 2. G4 shows that a stale breaker file does not block a later start. The runbook note is below. |
| SBC-5 the symlink check during a break has no test | **closed** | The C5 pin exists. The implementer reports V2 killed by it. I did not re-run V2. |

## New findings

### SBD-1 (Low): a start stream closed before it is read leaves the capture count stuck above zero, so every later shutdown keeps the lock

**Where:** `src/http/brain/live_calls.ts`, in `start()`. Its `events()` generator drives the counted greeting by hand (`current = await greeting.next()`), and its `finally` never calls `greeting.return()`.

**The mechanism:**
1. When the response stream is closed before it is read, `ndjson.ts` calls `release()`, and `release()` calls `events.return()`. The code's own comment names this case: "A client that disconnects before the generator starts never reaches its finally".
2. That return runs the outer `finally` only. The counted greeting stays suspended at its first `yield`.
3. So `CaptureWork` stays busy for the life of the process. `endAll()` does not clear it.

An input turn is fine, because it reaches the session through `yield*`, which passes the return on.

**Reproduction (run, in process; `tests/integration/http/zz_rv4_greeting_stream_closed.test.ts` in `rv4-sweep-b`, exit 0):**
- The test calls `LiveCalls.start()`, then `ndjsonStream(...)` on its events, then `stream.destroy()` before reading.
- Result: `{"busyBefore":true,"busyAfterDestroy":true,"busyAfterEndAll":true}`.
- Control, the same stream read to the end: `{"busyAfterRead":false}`.
- An input turn's stream destroyed before it is read: `{"busyAfterDestroy":false}`.

**Not reproduced over real HTTP.** In `zz_rv4_greeting_abandoned`, a real listener on 127.0.0.1 and three client behaviours left the count at zero:
- the client destroys the socket right after its request;
- the client destroys it after the first byte;
- the client reads everything (the control).

In each case Fastify's stream had already pulled the static greeting to its end. So the route exists in the code (the `close` handler in `ndjson.ts` exists for it), but in ordinary use it needs a start stream that is torn down before Fastify reads it. That is rare.

**Effect:**
- Every later shutdown of that process waits the full 10 s bound and keeps the lock, with one `spool_start_lock_kept` line. No write is refused and no lead is lost.
- On one host, the next start takes the dead holder's lock over at no cost.
- In a container, where the next start cannot prove the old holder dead, the operator must remove `brain.lock` by hand. That is the registered container limit, now reached after a clean stop as well.

**Smallest fix:** in `start()`'s `events()` `finally`, also close the greeting: `await greeting.return?.(undefined)` (guarded), then `release()`. Alternatively, `yield` the first event and then `yield* greeting`. Pin it with the in-process test above; it must end with `busy()` false.

### SBD-2 (Low): a crashed breaker whose pid is reused refuses every start as `starting`, and that line never names the breaker file

**Where:**
- `src/cli/brain_spool_lock.ts`: the `starting` line.
- `src/adapters/spool/start_lock.ts`: `refusedBreak`, `contended`.

**What:** on a host with no start marker (macOS: the registered "no start marker outside Linux" limit), a breaker file whose holder crashed, and whose pid now belongs to another live process, looks like a live breaker. Every start is then refused `starting` for as long as that process lives. The same happens for a breaker in another pid namespace.

The line tells the operator to "start this one again once that brain has started or stopped". It never says to check whether pid N is a brain, and never names `brain.lock.*.break*`. The `live` line does give the matching advice for `brain.lock` itself.

**Reproduction (run; `zz_rv4_operator_lines`, exit 0):** a dead `brain.lock`, plus a breaker file naming this process's parent pid. Two starts in a row are both refused `["starting","starting"]`, with the line quoted in item 4.

**Smallest fix:** add one sentence to the `starting` line: "If pid N is not a brain, or this refusal repeats, remove the files named brain.lock.*.break* from the spool directory." No code change in the lock.

### SBD-3 (Low): a tracked piece of work that rejects is not pinned to end its count

**Where:** `src/http/brain/capture_work.ts`, `track` (`work.then(end, end)`).

**What:** my mutation W2, `work.then(end, () => undefined)`, survived the C1 set. Under W2, a rejected piece of work (for example a failed `session.end`, which EC-8 allows) would leave the count up for ever, and every later shutdown would keep the lock. The current code is correct. Nothing stops a regression.

**Smallest fix:** one unit test in `sb1r2_capture_work`: a tracked promise that rejects leaves `busy()` false, and `quiet()` resolves.

## Answers to the brief's questions

### 1. SBC-1 and the `CaptureWork` counter

**My scenario re-run on round 2** (`zz_rv4_late_capture_lands`, written from `zz_rv2_seal_refuses_capture`; 2 passed, exit 0).

R4a: the keeper's bound fires, then the release's bound, while the inner database bound is still pending. Result: `close_returned:lock_on_disk=true`, then `append_called`, `append_landed`, `after_B:lock_on_disk=true`. Exactly one `{"event":"spool_start_lock_kept"}` was logged, with no other field. The words are in `leads.jsonl` (`SPOOL_HAS_WORDS true`).
- Do the words land? **Yes.**
- Is the lock on disk when close returns? **Yes**, and it is still there after the late write.
- One kept line? **Yes.**

R4b: the inner bound fires first. The words land, then the lock is released, then close returns, and no kept line is logged.

**Grep for refused writes:** no code path refuses a spool write any more. `seal` appears in `src/` only in two comments that say the seal was removed. `serialize` has no refusal. The only remaining throw in `file_spool.ts` is "spool file kept being replaced during the append", which existed before.

**Can the count read zero while work is still on its way to the spool?** I traced every writer in the code (read, not run exhaustively) and found no gap:
- **Keeper tries and late input after `/end`:** `onQueue` tracks the item from the moment it is queued, waiting included.
- **A try that lost its bound:** the queue item stays counted until its inner work settles (R4a above).
- **`appendRecord`'s bounded append that lost its bound:** it is already inside `FileLeadSpool`'s own queue, because `append` calls `serialize` synchronously, so `writing()` is true.
- **`finalize`:** `ending()` calls `ended.add`, which queues the shutdown try, before it settles.
- **Turns, reports and end:** they go through `watchSession`, where `during` counts synchronously at the call.
- **Sweeps:** counted.
- **An item queued during the wait:** the release loop checks `writing()` and `busy()` again, synchronously, after every quiet. W5 and C1-M9 confirm this matters.
- **Rejections:** `then(end, end)` ends the count on rejection too (SBD-3 is about the missing pin, not the code). `begin()`'s end function can run only once, and no current caller calls it twice (W1 survives as equivalent).
- **`shutdown()` clearing entries:** the count lives in `CaptureWork`, not on the entries.

One caveat, a limit rather than a finding. The rule depends on the spool adapter queuing a write synchronously when `append` is called. My first-review `SlowSpool`, which waits before calling the real `append`, does see the lock released before its write lands (`zz_rv_late_write_after_release`, exit 0). That is an artefact of the test double. It applies to any future spool adapter with async work before its queue. `FileLeadSpool`, the only adapter, queues synchronously. Note it in the port's doc comment.

**Can the count get stuck above zero for ever in ordinary use?**
- **A turn stream abandoned without being closed:** yes, by one route: the start stream closed before it is read (SBD-1). It is reproduced in process and was not reached over real HTTP in three tries. Likelihood in ordinary use: low. Input and transfer turns use `yield*` and do not stick (run).
- **A sweep waiting on a hung database:** not for ever with PostgreSQL. `src/db/bounded_client.ts` gives every query a read deadline, so a hung sweep settles once that deadline passes. Read, not run. That shutdown keeps the lock only if the deadline is longer than the 10 s release bound, and only during an outage. That is the right side to fail on. PGlite (local development) runs in process and does not hang in that way.

**Is that acceptable as a registered limit?** Yes:
- On one host a kept lock costs a 10 s wait at shutdown and one log line; the next start takes it over.
- In a container it costs a manual removal, the existing container limit.
- SBD-1 is the only case that could make this repeat on every stop, and it has a one-line fix.

### 2. SBR-2

**Closed** (see the table).

### 3. SBC-2 and the breaker files

**G8 on round 2** (`zz_rv4_g8`, exit 0), with the EIO on `lstat` and with it on `readFile`. Both give the same result:
- X's break ends `unreadable`, not `changed`.
- The passed-over file `brain.lock.T.break` is kept, and X's own level-1 file is removed.
- Z holds the lock; W is refused `starting`.
- The lock on disk is Z's, and one file is left after Z releases.

So never two holders.

**Races on round 2:**
- `race_inproc 6 2000 dead`: 0 / 0 / 0 (two holders / no holder / leftover files).
- `race_inproc 6 2000 breaker` (a crashed breaker's file present each round): 0 / 0 / 0.
- `race_procs 6 30 dead`: 0 / 0 / 0.

**Can the new `unreadable` outcome, or the kept passed-over files on `changed`, block start-up for ever without a line that names the right file?**
- **`unreadable` outcome:** it removes nothing and re-inspects the lock.
  - A transient read error clears on the next start, because the passed-over files are dead and get passed over again.
  - A persistent one is a `brain.lock` that really cannot be read. Its line says so, which is right.
- **Kept passed-over files:** they are dead breakers of one dead token, and later breakers pass over them. A breaker that does not end `broken` removes only its own file, so levels grow only when breakers crash.
  - Blocking takes three crashes under the same dead token, or a breaker file that is not a regular file.
  - In both cases the refusal is `breaker_files`. G5 and G6 on round 2 give `refused:breaker_files`, the line names `brain.lock.*.break*`, and removing those files as the line says lets the next start take over (`OP breaker_files then held took_over`).
  - My G5 scratch assertion still expected round 1's `unreadable`, so it failed (exit 1). That failure is the intended C3 change, not a regression.
- **The one block without the right line:** SBD-2.

**The rewrite lock:**
- `w2_13r_rewrite_lock`, `w2_13r2_lock_identity`, `w2_13r4_supersede_pins` and `w2_13r_spool_lines` pass.
- `sb1_replay_beside_brain` passes.
- Its behaviour is unchanged: it still skips on anything but `broken`, and it gets the C2 rule through the shared code (the implementer's `leads.lock` EIO test passes).

### 4. C3 and privacy

All seven refusal lines were printed with `spoolStartLockRefusal(c, "this-host")` (`zz_rv4_operator_lines`, "all seven lines", exit 0). The lines are: `live`, `unprovable` on this host, `unprovable` on another host, `unreadable`, `symlink`, `starting` and `breaker_files`.

The test asserted that no line contains this host's name or a `/`. None names a path; they name only `brain.lock`, the pattern `brain.lock.*.break*`, the spool directory in words, and the variable name `SPOOL_DIR`. None names a user.

`starting` with a hostile host `bob\x1b[2Jsmith-laptop\nX` prints `bob?[2Jsmith-laptop?X`. The escape byte and the line feed become `?`, so it cannot add a line or a control sequence.

Read as an operator:
- `live`, `unprovable`, `unreadable` and `symlink` each say what to check and what to remove.
- `breaker_files` names the right files, and following it recovers start-up (run).
- `starting` is right for a brain that really is starting. For a crashed breaker it is wrong (SBD-2).

### 5. The tests the implementer replaced

All are justified, and nothing else is weakened (diffs read):
- `sb1r1_spool_idle`: `sealWrites` became `writing()` with the inverted expectations. "Every write is refused" became "a later write lands", and the test also checks that no `sealWrites` exists.
- `sb1r1_release_after_last_write_http`: the two seal tests are replaced by `writing true, idle, writing false, released`, and by "a later write still lands". The other four tests are unchanged.
- `sb1r1_break_serialised`: four reasons changed, `live` → `starting` twice and `unreadable` → `breaker_files` twice. Each holder and the "nothing removed" checks are unchanged.
- `sb1_brain_spool_lock`: the regex now also requires `capture_work: work`. That is stricter.

### 6. Mutations

See the table.

**M6:** I agree it is equivalent at the release:
- The release runs only after `endAll()` resolves.
- `endAll()` awaits every pending `finalize`, because a live call stays in `byId` until its end resolves, and `live.ending ??=` hands back the same promise.
- Inside `finalize`, the watched `session.end` is counted, and `ended.add` queues the counted shutdown try in the same continuation.
- An uncounted `finalize` could only matter if the release's synchronous check ran between those two microtasks. That needs a release running beside an un-awaited `finalize`, and I found none.

### 7. Load

The new tests use no wall-clock bound:
- `until()` polls every 5 ms with no deadline;
- ordering comes from gates and the injected timer;
- the only limit is vitest's global 90 s test timeout.

They can fail from load only by exceeding that limit. On today's lighter machine, the five C1 and C2 HTTP files plus the 400-round race file took 86.7 s together.

## Mutation rows

**How they ran:** runner `scratchpad/mutate_rv5.py`, spec `scratchpad/rv5_spec.json` (built by `rv5_spec.py`), results `scratchpad/rv5_mut_results.jsonl`, all in the copy `rv5-sweep-b`. Each file was restored by an absolute-path `cp` from the worktree. There were 0 `restore_mismatch`, and `cmp` of all five touched files against the worktree shows them identical.

**Test sets:**
- **C1 set:** `sb1r2_release_upstream_quiet_http`, `sb1r2_capture_work`, `sb1r1_release_after_last_write_http`, `sb1r1_spool_idle`, `sb1_close_releases_lock_http`.
- **C2 set:** `sb1r2_break_fault`, `sb1r1_break_serialised`, `sb1r1_fs_faults`, `sb1r1_lock_file_pins`, `sb1_start_lock`, `w2_13r_rewrite_lock`.

**Result:** 12 mutations, 9 killed, 3 survived. W1 and W4 are equivalent; W2 is unpinned (SBD-3).

| Id | Mutation | Result | First failing test |
|---|---|---|---|
| C1-M1 | the keeper's try is not counted (`onQueue(..., undefined)` in `tryOnce`) | killed | `sb1r2_capture_work` › a keeper's last try at shutdown that lost its bound, its inner attempt still pending … |
| C1-M2 | late input's queue item is not counted | killed | `sb1r2_capture_work` › a session queue item (late input after /end) is outstanding while it waits … |
| C1-M3 | release although the bound passed | killed | `sb1r1_release_after_last_write_http` › a spool write that never lands before the bound … (4 tests failed) |
| C1-M5 | a sweep is not counted | killed | `sb1r2_release_upstream_quiet_http` › a sweep still running at close … |
| C2-N1 | passed-over files also removed on `changed` | killed | `sb1r2_break_fault` › a breaker whose outcome is 'changed' … |
| C2-N2 | an unreadable lock under the breaker is `changed` | killed | `sb1r2_break_fault` › the reviewer's G8 with one EIO on the lock's lstat … (3 tests failed) |
| W1 (mine) | `begin()`'s end function can run twice (not idempotent) | survived: **equivalent** | No current caller calls it twice: `counted`'s `finally` runs once, and only one branch of `then(end, end)` runs. |
| W2 (mine) | a tracked piece of work that rejects never ends its count | **survived** | SBD-3. |
| W3 (mine) | the release ignores `writing()` (round 1's SBR-2 back) | killed | `sb1r1_release_after_last_write_http` › a spool write still in flight at close … (4 tests failed) |
| W4 (mine) | `watchSession.retryCapture` is not counted | survived: **equivalent** | Its only caller is the keeper's `tryOnce`, whose queue item is counted for the whole try (`onQueue`). |
| W5 (mine) | `quiet()` resolves at once | killed | 2 of the 5 files failed (11 of 22 tests did not pass) |
| W6 (mine) | a turn stream is counted only after it has run | killed | `sb1r2_capture_work` › a watched session's end and its turns are outstanding while they run |

The implementer's other rows were not re-run: C1-M4, M4b, M6 to M12, N3 to N6, C5-V2, O1 and O2.

## Limits to register (final list)

1. **SBR-7:** `brain_server`'s start and stop sequence is not tested end to end in a real process. Nothing has been run on Linux.
2. **Container:** a new pid namespace or host on each start cannot prove the old holder dead. After a kept lock, or after a crash, the operator removes `brain.lock` by hand.
3. **No start marker outside Linux:** a reused pid looks alive. The `live` line says what to do. For a breaker file, see SBD-2 until its line is fixed.
4. **A kept lock at shutdown:** while a capture is still on its way at close, for up to the 10 s bound, the lock is kept. One `spool_start_lock_kept` line is logged, and the late write lands. This needs no action on one host; in a container it falls under limit 2.
5. **The release depends on the spool adapter:** it relies on the adapter queuing a write synchronously when `append` is called (`FileLeadSpool` does). A new adapter must keep that, or the lock may be released before its write lands.
6. **SBD-1, if not fixed in this wave:** a start stream closed before it is read leaves the count up, and every later stop of that process keeps the lock.

## Runbook notes

- **`brain.lock`** (in the spool directory, mode 0600). It records one brain's pid, host and token. A start refused `live`, `unprovable`, `unreadable` or `symlink` prints what to check. Remove `brain.lock` only after checking that no brain uses that spool directory. Offline commands (`spool:replay`, `retention:purge`) neither take it nor need it.
- **Breaker files** `brain.lock.<dead token>.break[.<token>…]` and `leads.lock.<dead token>.break…`.
  - A brain that crashed while taking a lock over leaves one. A single file blocks nothing, and every spool reader ignores them.
  - If start-up is refused `breaker_files`, check that no brain is starting on that spool directory, then remove the files named `brain.lock.*.break*`. The next start takes over a dead holder's lock.
  - If it is refused `starting` again and again, and pid N is not a brain (SBD-2), remove the same files.
- **The kept lock:** a warn line `{"event":"spool_start_lock_kept"}` means a spool write could still have been on its way at close.
  - The lock stays on disk and the late write still lands; no words are dropped.
  - On the same host the next start takes the lock over once the old process has stopped.
  - In a container, remove `brain.lock` by hand after checking that no brain uses the directory.
  - If the line appears at every stop, suspect SBD-1.
- **`var/spool-chat`:** `pnpm chat` writes its simulated records there, never to `SPOOL_DIR`, and takes no lock. Replay them with `pnpm spool:replay --dir var/spool-chat`.

## Merge or hold

**Merge the spool start-up lock in this wave.** SBC-1 and SBC-2, the two Highs, are closed. Both were reproduced on round 1 and both pass on round 2.

All three open findings are Low. None loses or corrupts a spooled call, and each fails closed on the lock, never on the words:
- SBD-1 is a one-line fix with a ready reproduction. I would make it before the merge.
- SBD-2 is one sentence in a refusal line.
- SBD-3 is one unit test.

If the wave has no room for them, merge with limits 1 to 6 registered and the three findings on the lane's list. Holding the lock out of this wave would leave two brains able to share a spool directory, which is worse than any of these.

## Commands (run in a copy unless marked "worktree, read")

| Command | Exit |
|---|---|
| (worktree, read) `git log`, `git diff --stat 490e34c 9110cf6`, `git diff 490e34c 9110cf6 -- <src files>`, `git diff 490e34c dd770d9 -- <changed tests>`; reads and greps of `src/`, the tests and the record | 0 |
| `cp -R` worktree → `scratchpad/rv4-sweep-b` | 0 |
| copied my round-1 scratch tests and race drivers into `rv4` | 0 |
| `pnpm exec vitest run tests/integration/http/zz_rv4_late_capture_lands.test.ts` (R4a, R4b) | 0 |
| a first attempt at that run used `timeout`, which macOS does not have | 127 (not run) |
| `pnpm exec vitest run tests/integration/http/zz_rv4_greeting_abandoned.test.ts` (3 real-HTTP abort variants) | 0 |
| same, `-t spool_greeting_abort`: the gate was never reached; the lock was kept only because my loop fired the release's own bound (artefact, not evidence) | 0 |
| `pnpm exec vitest run tests/integration/http/zz_rv4_greeting_stream_closed.test.ts` (SBD-1) | 0 |
| `pnpm exec vitest run tests/unit/adapters/spool/zz_rv4_g8.test.ts zz_rv2_breaker_attacks.test.ts zz_rv2_litter_tolerated.test.ts`: G5's round-1 expectation `unreadable` is now `breaker_files` (the intended C3 change); 9 passed | 1 |
| `pnpm exec vitest run tests/unit/adapters/spool/zz_rv4_operator_lines.test.ts` | 0 |
| `pnpm exec vitest run` 12 files: `sb1r2_break_fault`, `sb1r1_break_serialised`, `sb1r1_fs_faults`, `sb1r1_lock_file_pins`, `sb1r1_rewrite_pid_only`, `sb1r1_spool_idle`, `sb1_start_lock`, `w2_13r_rewrite_lock`, `w2_13r2_lock_identity`, `w2_13r4_supersede_pins`, `w2_13r_spool_lines`, `tests/unit/cli/sb1_brain_spool_lock` (84 passed, 1 skipped: Linux only) | 0 |
| `pnpm exec vitest run` 7 files: `sb1r2_capture_work`, `sb1r2_release_upstream_quiet_http`, `sb1r1_release_after_last_write_http`, `sb1_close_releases_lock_http`, `sb1r1_chat_own_spool`, `sb1_replay_beside_brain`, `sb1r1_break_race_rounds` (23 passed) | 0 |
| `pnpm exec vitest run tests/integration/http/zz_rv_late_write_after_release.test.ts` (first-review `SlowSpool`: a test-double artefact, see item 1) | 0 |
| `pnpm exec vitest run tests/integration/http/zz_rv4_late_write_in_queue.test.ts` (gate inside the real queue) | 0 |
| `tsx scratch_review/race_inproc.ts 6 2000 dead` | 0 |
| `tsx scratch_review/race_inproc.ts 6 2000 breaker` | 0 |
| `tsx scratch_review/race_procs.ts 6 30 dead` (6 real processes) | 0 |
| `cp -R` worktree → `scratchpad/rv5-sweep-b` | 0 |
| `python3 scratchpad/mutate_rv5.py rv5_spec.json rv5_mut_results.jsonl` (12 mutations) | 0 |
| `cmp` of the five mutated sources against the worktree | 0 (identical) |

**Not run:**
- the whole `pnpm check` (the coordinator's job) and `pnpm test:pg`;
- the multi-process vitest files (my `race_procs` covers them);
- the implementer's other mutation rows;
- anything on Linux.

**Clean-up and safety:**
- No scratch database was created; nothing here used the PostgreSQL cluster.
- No process was signalled.
- No git state was changed. Only read-only git commands ran, in the worktree.
- One test listened on 127.0.0.1 port 0 inside its own vitest process and closed with the app.
