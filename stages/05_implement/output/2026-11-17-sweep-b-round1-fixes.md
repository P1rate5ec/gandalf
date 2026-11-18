# Sweep B, fix round 1: implementer's record (2026-11-17)

Branch `rebuild/sweep-b`, worktree `var/wt/sweep-b`, base `f9b9688` (the final review `a38562f` was
filed by the coordinator during the round). Two roles: each test was written first and shown red,
then the code. The implementer made no git state change; the coordinator commits. What is claimed
here is "implemented and tested in simulation" only. Nothing is deployed, and nothing was run on Linux.

Inputs: the coordinator's rulings B1 to B8 and the housekeeping item; the review's findings SBR-1
to SBR-9 and its mutation table; and the coordinator's later message, which added SBR-9/B10, B6
(rounds), the new-code equivalents of B5/B21, B3 (`wx`), and SB-2/R4.

## Correction to the first record

The first record (`2026-11-17-sweep-b.md`, SB-3) named only the `tokenize` closures. The SB-3
split also moved a second group: eleven closures of `extract` in `scan.ts` went into
`tokenReader(tokens)` in `scan_tokens.ts`. They are textually identical, and the reviewer proved
there is no behaviour change.

## B1 (SBR-1, High): exactly one brain ever holds `brain.lock`

### Tests, with their red lines (run against `f9b9688`, before the code)

All three ruled tests are in place.

| Test | Red line |
|---|---|
| (a) `tests/unit/adapters/spool/sb1r1_break_serialised.test.ts`, "the reviewer's scenario" (P, Q, R; gated through `vi.mock` of `node:fs/promises`: Q held right after its read of the dead lock, then a gate at the old rename-aside) | `AssertionError: exactly one holder: expected [ 'held', 'refused', 'held' ] to deeply equal [ 'held', 'refused', 'refused' ]` |
| same file: a taker meeting another taker's breaker file is refused and names that taker | `AssertionError: X holds the breaker: expected false to be true` |
| same file: under its breaker file, a breaker that finds the lock changed removes nothing | `expected { Object (status, lock, ...) } to match object { status: 'refused', …(2) }` |
| same file: four crashed-breaker cases (one level or two levels passed over; three levels used up; a live breaker holder) plus an unreadable breaker file | `expected [ 'brain.lock', …(1) ] to deeply equal [ 'brain.lock' ]` (old code left `.broken`/breaker files), and `expected { Object (status, lock, ...) } to deeply equal { status: 'refused', …}` for the others. 8 of 9 failed. The ninth (a stale breaker file of a lock that is already gone blocks nothing) passed on the old code, by design. |
| (b) `tests/unit/adapters/spool/sb1r1_break_race_rounds.test.ts`: 400 rounds of 6 concurrent in-process takers on a dead pid's lock | `AssertionError: expected [ …(2) ] to deeply equal []`: `"round 19: 2 held"`, `"round 86: 2 held"` |
| (c) `tests/integration/cli/sb1r1_break_race_processes.test.ts` (child `sb1r1_take_child.ts`): 12 rounds of 6 real child processes, started once and reused | `AssertionError: expected [ 'round 11: 2 held' ] to deeply equal []` |

Tests (b) and (c) can catch the bug only by chance. They assert no time, and they cannot fail on correct code. Their timeouts are 900 s hang guards. The children are stopped only by ending their stdin, or by SIGKILL to the handle held for them.

The gate in (a) was first written to hold a read after it happened. For the "changed under the breaker" test, that let the test replace the lock between X's read and X's unlink, which no real taker can do while X holds the breaker file. The gate now holds that read before it happens. The scenario test still gates after the read, as the reviewer did.

### Code

`lock_file.ts` `breakDead` now serialises breakers:
- A taker that judged the holder dead first creates an exclusive breaker file, `<lock>.<dead token>.break`. It is written whole by `tryCreate`: staged with `wx`, then `link()`ed.
- Only the holder of that file re-reads `brain.lock` (only if it is a regular file), checks that it still carries the dead token, and unlinks it. Nothing renames a lock any more, and nothing links one back.
- The result is `broken`, `changed` (look again, within the existing three rounds) or `contended`.
- `start_lock.ts` handles `contended` at once, without waiting. The refusal names the breaker file's holder (`live`, or `unprovable` on another host). A breaker file that cannot be judged gives `unreadable`.

**What a crashed breaker leaves, and how it is recovered:**
- A breaker file whose holder is provably dead (same proof as the lock) is never removed while it matters. It is passed over by one more level, `<that file>.<its holder's token>`.
- At most `BREAKER_LEVELS = 3` levels are allowed. The files are only ever created and never replaced, so at most one live process holds the newest level.
- The breaker that succeeds removes its own file and every stale file it passed over.
- Three crashed breakers in a row on one dead lock (three levels used up) give `unreadable`. The line tells the operator to check, then remove `brain.lock`; that frees the directory, and the breaker files left behind block nothing.
- A breaker that crashes after removing the dead lock, but before removing its file, leaves `brain.lock.<dead token>.break` (holder facts only, no caller data, mode 0600). That file names a lock that is gone, so it blocks nothing. It stays until someone removes it; nothing sweeps it (pinned by a test).
- Start-up is therefore never blocked for ever on one host.

**The rewrite lock.** The same fix was applied here, for the same reason. The old rename-aside could move a live `leads.lock` that another breaker had just made. The rewrite lock's check right before its commit narrows that window but does not close it: there is still a gap between that check and the commit rename.

Its behaviour is unchanged: anything but `broken` is a skip, as before. Its existing tests pass unchanged: `w2_13r_rewrite_lock`, `w2_13r2_lock_identity` and `w2_13r2_held_tail`, all inside `tests/unit/adapters/spool` and `tests/integration/...` (see the final run). Its own breaker files are named `leads.lock.<dead token>.break`. They match neither `leads.held.` nor `leads.rewrite.`, so replay and rewrite cleanup never touch them.

## B2 (SBR-2, High): the lock is released only after this process's last spool write has landed, or not at all

### Tests and red lines

| Test | Red line |
|---|---|
| `tests/unit/adapters/spool/sb1r1_spool_idle.test.ts` (3: `idle()` waits for a write held at the spool file's open and for one queued meanwhile; `sealWrites()` refuses while one is pending; a sealed spool refuses `append` and `markReplayed` and writes nothing) | `TypeError: spool.idle is not a function` (3 failed) |
| `tests/integration/http/sb1r1_release_after_last_write_http.test.ts`, the reviewer's scenario (database down, the spool file's open gated, the injected `GatedTimer` fired for the call's bounds but never once the release waits for the spool): the release must see every started write landed | as a file, `Cannot find module '/src/http/brain/spool_lock_release.js'`. With the old behaviour restored as mutation Q1: `expected [ { started: 2, landed: +0 } ] to deeply equal [ { started: 2, landed: 2 } ]` |
| same file: the write never lands before the bound (`settleFiring` fires the release's bound too). Close returns, the lock file is still there with this token, one `warn` line `{ event: "spool_start_lock_kept" }` with no other field, and no caller data in any log line | same "Cannot find module". Under Q2 (release although the bound passed), red as shown in the table below |
| same file, `releaseAfterLastWrite` on its own: no lock does nothing; a spool without `idle`/`sealWrites` keeps the lock with one line; a write queued between `idle()` and the seal makes it wait again and release only once the seal holds (added after mutation Q3 survived); an idle file spool is released at once and sealed by the release | same (the queued-write pin was added after the code, as a mutation pin: its red is Q3's, in the table below) |
| `tests/unit/cli/sb1_brain_spool_lock.test.ts`, the brain_server catch pin (changed, see below) | `expected 'import { readFileSync } from "node:fs…' to match /catch \(error\) \{(?:\s*\/\/[^\n]*)*…/` |

### Code

`FileLeadSpool` changes:
- `idle()` resolves once no write is queued or running. Writes queued while it waits are included, through a counter kept by `serialize`.
- `sealWrites()` checks and seals in one synchronous step. When nothing is queued or running, it seals the spool and returns true: every later `serialize` (append, markReplayed, compact, purge) is rejected. Otherwise it changes nothing and returns false.
- The port `LeadSpool` gains both as optional members.

A new module, `src/http/brain/spool_lock_release.ts` (`releaseAfterLastWrite`), works like this:
- It races `idle()` against one bound from the injected `io_timer`: `IO_BOUND_MS`, the bound endAll's capture tries use, with the real unref'd timer by default.
- On idle, it calls `sealWrites()`. If that returns true, it releases; if false, it waits again under the same bound.
- If the bound passes first, it does not release and logs one line with no caller data.

The app's onClose still releases last, after `ownerAlerts.close()`, now through this function. `pnpm brain`'s failed-start catch calls the same function instead of `spoolLock.release()`, so it can no longer release a lock the app's close withheld.

`app.ts` went from 416 to 408 lines. The extra import paid for itself, and `ndjsonReply` (with its `NDJSON` constant) moved unchanged into `ndjson.ts`, where it belongs.

Every other path that releases was checked:
- The signal path (SIGINT/SIGTERM) goes through `started.close()`, the same onClose.
- The child script `sb1_brain_child.ts` goes through the fixture's app close.
- A refusal releases nothing.
- `closeAfterFailedStart` closes the app (onClose), and then the catch's guarded call either does nothing (already released) or waits again under a fresh bound.

## B3 (SBR-3, Medium): `pnpm chat` never opens the brain's spool directory

- Test: `tests/integration/cli/sb1r1_chat_own_spool.test.ts`. The real `runChatCli` runs with `SPOOL_DIR` = an existing empty directory X and its own `PGLITE_DATA_DIR` in a temp dir. `vi.mock` replaces only `resolveLiveModel`, which returns a scripted model (no real model, no credential), and wraps `FileLeadSpool` to record the directory it is built for. The test asserts that the spool built is `[CHAT_SPOOL_DIR]`, never X, and that X is still empty. A second test pins the constant.
- Red: `expected [ Array(1) ] to deeply equal [ undefined ]`. Received: X's path. Also `expected undefined to be 'var/spool-chat'`.
- Code: a new constant, `CHAT_SPOOL_DIR = "var/spool-chat"`, in `src/cli/spool_replay.ts` beside `DEFAULT_SPOOL_DIR`. `chat.ts` builds `new FileLeadSpool(CHAT_SPOOL_DIR)`, ignores `SPOOL_DIR` and takes no lock. Its header says so, and that chat records are replayed with `--dir var/spool-chat`.
- Superseded assertions: none. No test asserted that chat uses `SPOOL_DIR` (searched `tests/` for `SPOOL_DIR` and `runChatCli`).

## B4 and B5 (SBR-4, SBR-5, Low): the refusal lines

- Tests in `tests/unit/cli/sb1_brain_spool_lock.test.ts`:
  - live: the host is never printed, whether it is this host's name or another name;
  - live: the line says the pid may have been reused, to check that it is a brain before stopping it, and to remove `brain.lock` if it is not; and it never says "Another brain process" or "Stop that process";
  - unprovable on this very host (another pid namespace): a new line, with no host.
- Red: 4 failed. Among them: `expected 'brain: refusing to start. Another bra…' not to contain '<this machine's host name>'` (the real name, which carries a person's name, is left out of this record on purpose), and `... to contain 'or that pid was reused by another pro…'`.
- Code: `spoolStartLockRefusal(result, thisHost = hostname())`. The live line is now:
  "The spool directory's start-up lock (brain.lock) names pid N, a process on this host: a brain holds it, or that pid was reused by another process. Check that pid N is a brain before stopping it; if it is not a brain, remove brain.lock from the spool directory. Two brains must never share one spool directory (give a second brain a spool directory of its own: SPOOL_DIR)."
- Unprovable prints the host (cleaned, cut at 64) only when it differs from this host.

## B6 (SBR-6, Low): a failed staged write leaves no staged file

- Test: `tests/unit/adapters/spool/sb1r1_fs_faults.test.ts`. No code seam exists, so none was added; the fault is injected through `vi.mock` of `node:fs/promises`, where the staged file's handle `writeFile` rejects with ENOSPC. The take rejects with ENOSPC, and the directory is empty.
- Red: `expected [ Array(1) ] to deeply equal []`, with the leftover `brain.lock.<token>.new`.
- Code: `tryCreate` unlinks the staged file in an outer `finally` that covers the write, the sync and the link. It runs only once the exclusive open has succeeded, so a file someone else put at the staged name is never removed (pinned).

## B8 (SBR-8, Low): the rewrite lock's proof stays pid-only

- Test: `tests/unit/adapters/spool/sb1r1_rewrite_pid_only.test.ts`. The lock is a `leads.lock` with a string `start_marker` and a live pid (1).
  - This machine has no start markers, so `vi.mock` replaces lock_file's default marker reader with one that reports a different marker for every pid, as Linux would for a reused pid.
  - The rewriter must skip and leave the lock unchanged.
- Red: `expected { …(2) } to be undefined` (the old code broke the lock and took it).
- Code: `rewrite_lock.ts` passes `PID_ONLY` (a reader that always returns undefined) to `provablyDead` and to `breakDead` (whose breaker-file proof is then pid-only as well).

## Pins for the review's survivors and the coordinator's added items (tests only)

- **B3 (`wx`).** `tests/unit/adapters/spool/sb1r1_lock_file_pins.test.ts`. `tryCreate` is called directly with a known token, so the staged name can be planted:
  - a symlink there: rejected with EEXIST, with the link and its target unchanged and no lock made;
  - an existing file there: rejected, the file neither written nor removed.
  - Killed P1.
- **SBR-9/B10 and B6 (rounds).** `sb1r1_fs_faults.test.ts`. The competition is real:
  - Right before each of this taker's links, a competitor's lock file is written at `brain.lock`, so the real `link()` fails with EEXIST.
  - It is removed right before the next `lstat`, so the real `lstat` finds nothing.
  - Contended for good: four creates (three rounds plus the last one), then `refused/unreadable`, and nothing of this taker on disk.
  - Contended for 1, 2 or 3 creates: taken on the next create, and the lock on disk is this taker's.
  - Killed P2 to P5.
- **The new-code equivalents of B5/B21.** N1 (remove without re-reading and comparing the token) and N2 (break without holding the breaker file) are both killed by `sb1r1_break_serialised` (table below).
- **SB-2/R4.** In `tests/unit/receptionist/sb2_alert_after_close.test.ts`, a new `test.each(["per_day", "per_number"])` aborts the alert at the audit insert. The outcome must be `abandoned`, nothing may be written, and the next capped call must write exactly one alert. Green on the current code; killed R4 (red line in the table).
- **Not pinned, as instructed:** B2 (fsync), B13 (Linux only), B26 (equivalent).

## Housekeeping

- `tests/unit/receptionist/w2_15r2_end_bound.test.ts:7`: "(30 s here; …" became "(300 s here; …".
- `tests/integration/http/w2_15r2_keeper_bound_http.test.ts:12`: "(30 s)" became "(300 s)".
- Comments only.

## Existing assertions changed

| File:line (now) | Was | Now | Ruling |
|---|---|---|---|
| `tests/unit/cli/sb1_brain_spool_lock.test.ts:78` | the live line "Another brain process (pid 4242 on host box-1) holds … Stop that process, or give this brain a spool directory of its own (SPOOL_DIR)." | the new live line (above): no host; check that the pid is a brain | B4, B5 |
| `tests/unit/cli/sb1_brain_spool_lock.test.ts:111-115` | sanitiser test built with `reason: "live"` | `reason: "unprovable"` (the host is printed only for another host). The asserted text `pid 7 on host evil?brain:?started?[2J` and the no-control-character check are unchanged | B5 |
| `tests/unit/cli/sb1_brain_spool_lock.test.ts:207-209` | catch pin `await spoolLock\.release\(\);` | `await releaseAfterLastWrite\(\{ spool, spool_lock: spoolLock \}, logger\);` | B2 |
| `tests/integration/cli/sb1_spool_lock_processes.test.ts:116-117` | regex `^brain: refusing to start\. Another brain process \(pid N on host [^ ]+\) holds the spool directory's start-up lock` | regex for the new live line, naming pid N twice, with no host | B4, B5 |

No assertion was deleted or weakened, and no test import path changed.

## Choices no ruling covers (flagged)

1. **Breaker files keyed by the dead token, with levels for crashed breakers.** A stale breaker file is never removed or replaced before the break: doing so would reopen the same race one level up. It is passed over by a deterministic next name, up to 3 levels, and removed after.
2. **Contended means refused at once**, naming the breaker file's holder as `live`/`unprovable`. An unreadable breaker file, or levels used up, gives `unreadable`. A breaker file that vanished between the create and the read gives `changed` (look again).
3. **The serialised break applied to the rewrite lock too** (reason under B1). Its outcomes, acquire or skip, are unchanged.
4. **B2 seals the spool**, which the ruling did not name. Waiting for the queue alone is not enough. A capture try that lost its bound can still be waiting elsewhere (on the session queue, or on the database in `retryCapture`) and reach the spool after the queue emptied; without the seal it could land after the release. With the seal it is refused instead.
5. **A spool without `idle`/`sealWrites` keeps the lock** (fail closed), with the same log line.
6. **A second guarded release can still release.** If the app's close withheld the lock, the failed-start catch waits again under a fresh bound and may then release; the seal still guarantees no later write.
7. **`ndjsonReply` moved to `ndjson.ts`** to keep `app.ts` from growing.
8. **The B4 live wording and the new same-host `unprovable` line**, and `CHAT_SPOOL_DIR` placed in `spool_replay.ts`.

## Known weaknesses, stated plainly

- **A sealed spool refuses late captures.** A capture whose last try lost its bound at shutdown, and that reaches the spool only after the seal, is refused, and its words are lost. That capture was already given up and logged by the keeper (`spool_capture_abandoned`, reason `shutdown`). Before this fix it could land, but after the lock was released.
- **Breaker litter.** A breaker that crashes after removing the dead lock leaves one breaker file, which nothing sweeps. Three crashed breakers in a row on one lock need the operator, as the `unreadable` line already says.
- **Races caught by chance.** (b) and (c) can catch the old race only by chance. The deterministic proof is (a) and the gated breaker tests.
- **B8's red needed a mock.** This machine has no start markers, so the default marker reader was replaced with `vi.mock`; the Linux reading itself was not run.
- **Not run here:** containers (registered by the coordinator), no start marker outside Linux, and SBR-7 (the brain_server sequence is still not executed by a test). None of these is in this round.
- **N7 survives** (see the mutation table): judged near-equivalent.
- **`docs/limitations.md` and the runbook were not updated.** The coordinator's documents pass should add these: breaker files `brain.lock.<token>.break…` and `leads.lock.<token>.break…`, the new refusal wording, `var/spool-chat`, and the `spool_start_lock_kept` log line.

## Mutation table (my own)

How the mutations were run:
- Each mutation was applied in a real copy, `scratchpad/fx-sweep-b`, never in the worktree.
- Its tests were run, and then the file was restored from the worktree by an absolute-path `cp`. A final comparison found no mismatch (0 `restore_mismatch`).
- Runner: `scratchpad/fx_mutate.py`. Specs: `fx_spec.json` and `fx_spec2.json`. Results: `fx_mut_results.jsonl` and `fx_mut_results2.jsonl`.
- The B1 set is `sb1r1_break_serialised`, `sb1_start_lock`, `sb1r1_fs_faults`, `sb1r1_lock_file_pins`, `sb1r1_rewrite_pid_only`, `w2_13r_rewrite_lock` and `w2_13r2_lock_identity`. The race rounds tests (b) and (c) were not part of it, so every kill below is deterministic.
- The B2 set is `sb1r1_spool_idle`, `sb1r1_release_after_last_write_http`, `sb1_close_releases_lock_http` and `sb1_brain_spool_lock`.

Result: 31 mutations, 30 killed, 1 survived.

| Id | Mutation | Result | First failure |
|---|---|---|---|
| N1 | (B5 equivalent) the breaker removes `brain.lock` without re-reading and comparing the dead token | killed | `exactly one holder: expected [ 'held', 'held', 'refused' ] to deeply equal [ 'held', 'refused', 'refused' ]` |
| N2 | (B21 equivalent) a taker breaks without holding the breaker file | killed | `X holds the breaker: expected false to be true` (and Y is not refused) |
| N3 | a contended break is retried instead of refused | killed | `expected { status: 'refused', …(2) } to deeply equal { status: 'refused', …(2) }` (wrong holder or reason) |
| N4 | a crashed breaker's file (holder dead) is never passed over | killed | `expected 'refused' to be 'held'` |
| N5 | four breaker levels instead of three | killed | `expected { Object (status, lock, ...) } to deeply equal { status: 'refused', …(1) }` |
| N6 | the stale breaker files passed over are not removed | killed | `expected [ 'brain.lock', …(1) ] to deeply equal [ 'brain.lock' ]` |
| N7 | a breaker file that vanished counts as `broken` instead of `changed` | **survived** | Judged near-equivalent: it changes only whether `took_over` (one log line) is reported when this taker then creates the lock freed by another breaker. It never changes who holds the lock (the next round still creates exclusively by `link()`). Not pinned. |
| N8 | an unreadable breaker file is treated as changed (look again) | killed | `expected { status: 'refused', …(2) } to deeply equal { status: 'refused', …(1) }` |
| N9 | the breaker never removes its own breaker file | killed | `expected [ 'brain.lock', …(1) ] to deeply equal [ 'brain.lock' ]` |
| P1 | (review B3) the staged file opened with `w`, not `wx` | killed | `promise resolved "true" instead of rejecting` |
| P2 | (review B6) one contested round | killed | `expected 2 to be 4` |
| P3 | two contested rounds | killed | `expected 3 to be 4` |
| P4 | four contested rounds | killed | `expected 5 to be 4` |
| P5 | (review B10) after the rounds, taken anyway without the lock file | killed | `expected { status: 'held', lock: { …(3) } } to deeply equal { status: 'refused', …(1) }` |
| P6 | (SBR-6) no unlink of the staged file in the outer `finally` | killed | `expected [ 'brain.lock', …(1) ] to deeply equal [ 'brain.lock' ]` |
| P7 | (SBR-8) the rewrite lock honours a start marker again | killed | `expected { …(2) } to be undefined` |
| Q1 | release without waiting for the spool (the old behaviour) | killed | `expected [ { started: 2, landed: +0 } ] to deeply equal [ { started: 2, landed: 2 } ]` |
| Q2 | release although the bound passed | killed | `expected [ { started: 2, landed: +0 } ] to deeply equal []` |
| Q3 | release although `sealWrites()` refused (a write queued meanwhile) | killed (second run) | `expected [ 'idle', 'seal false', 'released' ] to deeply equal [ 'idle', 'seal false', 'idle', …(2) ]`. In the first run, Q3 **survived**; I then added the pin "a write queued between idle() and the seal" and ran it again. |
| Q3b | release without sealing at all | killed | `expected [ 'idle', 'released' ] to deeply equal [ … ]` |
| Q4 | `idle()` does not wait for a write queued meanwhile | killed | `both writes landed before idle(): expected [ Array(1) ] to have a length of 2 but got 1` |
| Q5 | `sealWrites()` seals although a write is pending | killed | `a write is pending: expected true to be false` |
| Q6 | a sealed spool still writes | killed | `promise resolved "undefined" instead of rejecting` |
| Q7 | release also when the spool cannot say (and when the bound passed) | killed | `expected [ { started: 2, landed: +0 } ] to deeply equal []` |
| Q8 | the app's close releases directly, as before the fix | killed | `expected [ { started: 2, landed: +0 } ] to deeply equal [ { started: 2, landed: 2 } ]` |
| Q9 | `brain_server`'s failed start releases directly | killed | the catch pin regex no longer matches |
| Q10 | the "kept" line is not logged | killed | `expected [] to have a length of 1 but got +0` |
| C1 | (B3) chat uses `SPOOL_DIR` again | killed | `expected [ Array(1) ] to deeply equal [ 'var/spool-chat' ]` |
| H1 | (B5) `unprovable` on this host prints the host | killed | `expected 'brain: refusing to start. The spool d…' to be '…'` |
| R4 | (review R4) the CR3-1 check only for the withheld cap | killed | `expected 'returned {"raised":true,"task_id":"00…' to be 'abandoned'` |

For B1 and B2, the ruling's examples are all killed:
- drop the breaker: N2;
- drop the token re-check: N1;
- release without waiting: Q1 and Q8;
- release although the bound passed: Q2.

## Files over 400 lines

- `src/http/brain/app.ts`: 408. It was 416, and is now smaller.
- `tests/integration/http/w2_15r2_keeper_bound_http.test.ts`: 448, unchanged in length; only its comment was corrected, as the brief asked.
- Every other file touched or created is at or under 400 lines; the largest is `src/adapters/spool/file_spool.ts` at 358.

## Final commands (in the worktree)

The load average was about 50 to 120 during the runs. Nothing was weakened, and no hang guard was hit.

| Command | Exit | Counts |
|---|---|---|
| `pnpm lint` | 0 | 917 files checked, no fixes (re-run after the last test edit) |
| `pnpm typecheck` | 0 | `tsc --noEmit` |
| `pnpm boundaries` | 0 | `import boundaries: ok` |
| `pnpm exec vitest run tests/unit/adapters/spool tests/unit/cli tests/integration/cli tests/integration/http tests/unit/receptionist/sb2_alert_after_close.test.ts tests/unit/receptionist/w2_15r2_end_bound.test.ts tests/unit/receptionist/w2_15r3_late_landing.test.ts tests/security tests/e2e` | 0 | 92 files passed; 1,458 tests passed, 1 skipped (Linux-only), 0 failed; 450 s |
| `pnpm sim:all` | 0 | fixtures: 65 passed, 0 failed. The background shell reported exit 1 only because an `ls var` I chained after it found no `var` directory: neither the chat test nor the simulator created one in the worktree. |

`pnpm check` and `pnpm test:pg` were not run, as instructed. In particular, the new R4 pins run on the embedded database only.

## Files

Created:
- `src/http/brain/spool_lock_release.ts`
- `tests/unit/adapters/spool/sb1r1_break_serialised.test.ts`
- `tests/unit/adapters/spool/sb1r1_break_race_rounds.test.ts`
- `tests/unit/adapters/spool/sb1r1_fs_faults.test.ts`
- `tests/unit/adapters/spool/sb1r1_lock_file_pins.test.ts`
- `tests/unit/adapters/spool/sb1r1_rewrite_pid_only.test.ts`
- `tests/unit/adapters/spool/sb1r1_spool_idle.test.ts`
- `tests/integration/cli/sb1r1_break_race_processes.test.ts`
- `tests/integration/cli/sb1r1_take_child.ts`
- `tests/integration/cli/sb1r1_chat_own_spool.test.ts`
- `tests/integration/http/sb1r1_release_after_last_write_http.test.ts`
- `stages/05_implement/output/2026-11-17-sweep-b-round1-fixes.md` (this record)

Modified:
- `src/adapters/spool/lock_file.ts`
- `src/adapters/spool/start_lock.ts`
- `src/adapters/spool/rewrite_lock.ts`
- `src/adapters/spool/file_spool.ts`
- `src/adapters/spool/port.ts`
- `src/cli/brain_server.ts`
- `src/cli/brain_spool_lock.ts`
- `src/cli/chat.ts`
- `src/cli/spool_replay.ts`
- `src/http/brain/app.ts`
- `src/http/brain/ndjson.ts`
- `tests/unit/cli/sb1_brain_spool_lock.test.ts`
- `tests/integration/cli/sb1_spool_lock_processes.test.ts`
- `tests/unit/receptionist/sb2_alert_after_close.test.ts`
- `tests/unit/receptionist/w2_15r2_end_bound.test.ts` (comment only)
- `tests/integration/http/w2_15r2_keeper_bound_http.test.ts` (comment only)
