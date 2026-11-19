# Sweep B, fix round 1: reviewer's check

Reviewer: the agent that wrote the first sweep-b review (`scratchpad/review-sweep-b.md`); it wrote none of the code under test.
Date: 2026-11-17. Diff: `a38562f..912384e` (tests `82a286d`, code `912384e`) on `rebuild/sweep-b`.
The worktree was only read. Everything ran in two real copies: `scratchpad/rv2-sweep-b` (tests, scratch tests, races) and `scratchpad/rv3-sweep-b` (mutations). Neither copy is a symlink, and `node_modules` was copied with each.

**Verdict: approved with fixes.** SBC-1 (High) and SBC-2 (High by the project's rule, with narrow preconditions) must be fixed before merge. The rest is Low.

## Findings of the first review

| Id | Status | Evidence |
|---|---|---|
| SBR-1 take-over race, two holders | **closed** for the race as reported (see SBC-2 for a fault-driven variant) | My three reproductions re-run on the new code, all exit 0. `race_inproc 6 2500 dead`: 0 rounds with more than one holder, 0 with none, 0 with leftover files (12,500 `live` refusals). `race_inproc 3 1000 dead`: 0 / 0 / 0. `race_procs 6 45 dead` (6 real processes, 45 rounds): 0 / 0 / 0. `race_procs 6 20 fresh`: 0 / 0 / 0. The gated P/Q/R reproduction, adapted (G1: Q paused before its read while P takes over and R starts): P holds, R is refused `live`, Q's break says `changed`, only `brain.lock` is left. G2 (Q paused between its verified read and its unlink, two more takers start): exactly one holder. G3 (a crashed breaker's file, 6 takers, 50 rounds): one holder every round, no breaker file left. G7 (300 rounds, 4 stale breaker files against a live holder): the live lock was never removed. |
| SBR-2 lock released before the last spool write | **not closed** | The release now waits for the spool's own queue and seals it. That holds for writes already queued in `FileLeadSpool`. It does not hold for a capture try still running upstream of the spool. Such a try's write is now refused by the seal, and words the pre-fix code saved are lost. See SBC-1. The kept-lock branch is correct: when the bound passes, the loop breaks before `sealWrites()`, so nothing is sealed and the lock stays. This is pinned by the implementer's test, and mutations Q2, V10 and V5 confirm it (see the table). |
| SBR-3 chat writes the brain's spool | **closed** | `src/cli/chat.ts` uses `new FileLeadSpool(CHAT_SPOOL_DIR)`. A grep finds no `SPOOL_DIR` read in chat. `FileLeadSpool` touches no disk until a write, and chat takes no lock and runs no start-up check. `sb1r1_chat_own_spool` passes, and C1 is killed (the implementer's run). |
| SBR-4 "live" line wording | **closed** (Low wording residue, SBC-3) | The live line now says the pid may be a brain or a reused pid, tells the operator to check before stopping it, and says what to do if it is not a brain. I read the five lines as an operator; see the B4/B5 notes below. |
| SBR-5 host printed | **closed** | The host is printed only for `unprovable` on another host, and the line stays sanitised. `unprovable` on this host says "in another pid namespace on this host" with no host name. H1 is killed (the implementer's run). |
| SBR-6 staged file left after a failed write | **closed** | `tryCreate` unlinks the staged file in an outer `finally`. Pinned by `sb1r1_fs_faults`; P6 killed (the implementer's run). |
| SBR-7 brain_server sequence untested | **not closed: registered as a limit** (ruling) | `docs/limitations.md` is not yet updated; the record leaves that to the coordinator's documents pass. |
| SBR-8 rewrite lock honours `start_marker` | **closed** | `rewrite_lock.ts` passes `PID_ONLY` to both `provablyDead` and `breakDead`. `sb1r1_rewrite_pid_only` passes; P7 killed (the implementer's run). |
| SBR-9 contended paths untested | **closed** | `sb1r1_break_serialised`, `sb1r1_lock_file_pins` and `sb1r1_fs_faults` pin the contended paths. I re-ran P5 myself (killed, see the table). |

## New findings

### SBC-1 (High): the seal throws away words the pre-fix code saved; the lock is released while a capture try is still running

**Where:**
- `src/http/brain/spool_lock_release.ts`: `releaseAfterLastWrite` with `sealWrites()`;
- `src/adapters/spool/file_spool.ts`: `serialize` refuses when sealed;
- `src/http/brain/app.ts` onClose.

**What:** `idle()` sees only writes already queued in the spool. Some capture tries are still running upstream. One example is the keeper's last try at shutdown, which lost its bound while its inner database attempt (`captureThroughDatabase`, a separate, later bound) is still pending. Such a try has not reached `append` yet, so the spool is idle. The release seals the spool and frees the lock. When that try later falls back to `appendRecord`, the write is refused ("the spool takes no more writes (sealed at shutdown)"). The words are lost, and only `spool_capture_abandoned` and then `spool_write_failed` are logged. The pre-fix code let the same write land.

**Reproduction (run):** `tests/integration/http/zz_rv2_seal_refuses_capture.test.ts` in `rv2-sweep-b`.
- Setup:
  - The call ends while the spool refuses (ENOSPC), so the capture is unwritten and the keeper holds an entry.
  - Then the spool comes up and the database hangs.
  - `app.close()` runs. Only the keeper's bound (timer A) fires before close returns; then the inner database bound (B) fires.
- New code: `["ended","timers_pending:2","lock_released","after_A:closed=false","close_returned","append_called","append_refused:the spool takes no more writes (sealed at shutdown)"]`, `SPOOL_HAS_WORDS false`.
- Pre-fix behaviour (app.ts mutated to `await deps.spool_lock?.release()`, then restored by `cp`; `cmp` says identical): `[…,"close_returned","append_called","append_landed"]`, `SPOOL_HAS_WORDS true`.
- Both runs exit 0.

**Judgement on the trade (item 3):** under invariant 7, "lost and logged" is the wrong side of the trade.
- A late append that lands after the release is tolerated by design. The spool already accepts appends beside other processes: `spool:replay` and `retention:purge` run beside a live brain. Appends retry when the file was replaced, and rewrites take the rewrite lock.
- So the seal turns a narrow risk (one late line landing beside a successor brain) into a certain loss of a lead.

**Other writers that can reach the spool after `endAll()` (read, not run):**
- a sweep tick already running when `stopSweeping()` is called;
- a session-queue item behind a stuck try, for example a late-input respool.

In-flight HTTP requests finish before onClose (Fastify 5's `server.close` handler runs before the app's onClose hooks), so they are not among them.

**Smallest fix:** keep the lock and do not seal when any capture try is still outstanding at close. Outstanding means:
- the keeper has a busy entry, or its last try lost its bound;
- or a session queue is not empty.

The late write then lands while this live process still holds the lock, and the next start takes over once the process is gone. The alternative is for the release to wait, under the same bound, on the keeper's busy tries and the session queues as well as on `idle()`, and to keep the lock (unsealed) when the bound passes. In either case, add the reproduction above as a pin.

**Choice 6 (the second guarded release in the failed-start catch):** it is safe for writes queued in the spool. It is idempotent after a release, and it gives a kept lock one more bounded chance. It has the same upstream gap as SBC-1.

### SBC-2 (High by the project's rule; narrow preconditions): one transient read error in a breaker lets two takers hold `brain.lock`

**Where:** `src/adapters/spool/lock_file.ts`, the `finally` of `breakDead`, which unlinks the passed-over breaker files by name whatever the outcome. `removeIfStill` returns `changed` when `brain.lock` reads as `unreadable`.

**What:** the sequence takes four steps.
1. X passes over a crashed breaker's level-0 file and holds level 1.
2. One `lstat` (or `readFile`) of `brain.lock` fails with a non-ENOENT error. X's `removeIfStill` says `changed`, so the dead lock is not removed. X's `finally` then removes the level-0 and level-1 files.
3. W read the level-0 file before X removed it (a stale read), and now holds level 1. At the same time a fresh taker Z holds level 0.
4. Both read the dead lock and both unlink. Z unlinks the dead lock and creates its own. W then unlinks Z's live lock and creates its own.

**Reproduction (run):** `tests/unit/adapters/spool/zz_rv2_fault_attack.test.ts` (G8), in `rv2-sweep-b`. It uses gates on the real fs and one injected EIO on `lstat(brain.lock)`.
- Output: `G8 X {"kind":"changed"}`, then `G8 Z held W held disk after Z = Z: true disk now = W: true`.
- Two takers report `held`. Exit 0.

**Preconditions:** a breaker that crashed while holding its file, a transient filesystem error on the lock's read (EIO, EMFILE and the like), and three takers in a narrow window. Far less likely than SBR-1. The outcome is the same as SBR-1's, two brains on one spool, so it is High by the project's rule. The rewrite lock shares `breakDead`, so it has the same gap. For the rewrite lock the impact is lower, because a rewriter re-checks that it still holds the lock before it commits (not run).

**Smallest fix:** in `breakDead`'s `finally`, unlink the passed-over files only when the outcome is `broken` (the dead lock is gone, so they guard nothing). On `changed`, on `contended` or on a throw, remove only this breaker's own file. Alternatively, `removeIfStill` returns `contended` on `unreadable` and the passed files are kept. Add G8 as a pin.

### SBC-3 (Low): two refusal lines point the operator at the wrong file

- After three crashed breaker levels (G5), and for a breaker file that is a symlink or a directory (G6), the refusal is `unreadable` and its line says `brain.lock` cannot be read. But `brain.lock` reads fine; the breaker files `brain.lock.<token>.break…` block the start. Removing `brain.lock` as the line suggests does recover start-up (G5, G6 observed), but the breaker files stay as litter (3 files in G5).
- A contended break is refused `live`/`unprovable` with "brain.lock names pid N", but N is the breaker file's holder, not the lock's.

Smallest fix: a refusal reason or wording for "a breaker file blocks", naming the breaker file. Otherwise, document both cases in the runbook.

### SBC-4 (Low): breaker litter is never cleaned except by a later breaker of the same token

A crashed breaker's `brain.lock.<T>.break` stays until the operator removes it. I checked, by running it (`zz_rv2_litter_tolerated`, exit 0), that no other reader minds such files. With `brain.lock.<t>.break`, `brain.lock.<t>.break.<t>`, `brain.lock.<t>.new`, `leads.lock.<t>.break` and `leads.lock.<t>.new` in the spool directory:
- `startupProblem`, `append`, `readPending`, `markReplayed`, `compact` and `purgeOlderThan` all behave normally;
- the start lock and the rewrite lock are both taken;
- the litter is left untouched, and none of it matches `foldLeftovers`' prefixes (`leads.rewrite.`, `leads.held.`).

G4 shows the litter blocks no later start, even when a new dead lock reuses its token. Runbook item only.

### SBC-5 (Low): `removeIfStill`'s link check is unpinned

Mutation V2 survived: `readRegular` was replaced by the link-following `readLock` under the breaker. It is harmless today, because `inspect` refuses a symlink first and `unlink` does not follow one. Smallest fix: add a pin that places a symlink at `brain.lock` between a taker's inspect and its break, and expect `changed` with nothing removed.

## Answers to the brief's questions

1. **Breaker files and levels:**
   - Two holders under the race: never, in 2,500 + 1,000 in-process rounds and 65 multi-process rounds.
   - Can a live lock be removed? Never by the race (G1, G2, G7). Yes after one injected read error (SBC-2).
   - Can leftover breaker files block start-up? Three dead levels, or a non-file at a level, block it as `unreadable`. The operator recovers by removing `brain.lock` (G5, G6); the wording is SBC-3. A single stale file blocks nothing (G3, G4).
   - Other spool readers tolerate `.break` and staged files (SBC-4 run).
2. **Rewrite lock:** acquire-or-skip is unchanged. Anything other than `broken` is a skip, as before, and the proof is pid-only. `w2_13r_rewrite_lock`, `w2_13r2_lock_identity`, `w2_13r4_supersede_pins`, `w2_13r_spool_lines` and `sb1_replay_beside_brain` all pass. Beside a brain, replay never touches `brain.lock`, and `leads.lock.<t>.break` matches no rewrite prefix. It is safe, apart from the shared SBC-2 gap.
3. **Release:** see SBR-2 and SBC-1. The bound passing keeps the lock, seals nothing and logs one line `{event:"spool_start_lock_kept"}` with no caller data (read, and pinned by the implementer's test). Choice 6 is acceptable (see SBC-1).
4. **`spool_replay.ts` and `port.ts`:**
   - `spool_replay.ts` only gains `CHAT_SPOOL_DIR = "var/spool-chat"`.
   - `port.ts` only gains the optional `idle?()` and `sealWrites?()`.
   - `runSpoolReplay` and `replaySpool` are unchanged (diff read).
5. **Chat and the refusal lines:**
   - Chat does not touch `SPOOL_DIR` anywhere (grep, and `sb1r1_chat_own_spool`).
   - Live: clear. It says check the pid is a brain before stopping it, and says what to do when it is not.
   - Unprovable on this host: clear, with no host name.
   - Unprovable on another host: names the host, which the operator needs.
   - Unreadable: misleading when breaker files are the cause (SBC-3).
   - Symlink: unchanged and clear.
6. **Mutations:** see the table. N7: I agree it is near-equivalent. A vanished breaker counted as `broken` only changes whether `took_over` is reported. Who holds the lock is still decided by the exclusive `link()`, and a live token is never a dead token, so no removal follows.
7. **The changed assertions:** all four are justified, and none is weakened.
   - The live line in `sb1_brain_spool_lock` and the regex in `sb1_spool_lock_processes`: new wording (B4/B5).
   - The sanitiser test moved from `live` to `unprovable` on another host, which is the only line that still prints a host. The asserted sanitised text is unchanged.
   - The catch pin regex now names `releaseAfterLastWrite` (B2).
   - The edits in `w2_15r2_end_bound` and `w2_15r2_keeper_bound_http` are comment-only. The R4 `test.each` adds cases.
8. **Load-only failures:**
   - The race tests have only a 900 s hang guard; they count holders and never time anything.
   - The release test orders by gates and an injected timer, with no wall clock.
   - In `sb1r1_chat_own_spool`, `timeout_ms: 2_000` and `reply_judge_timeout_ms: 1_500` are only the scripted model's configuration. The input is `/end` alone, so no model turn runs.
   - None of the new tests can fail from machine load alone, except by exceeding vitest's own test timeout, which applies to every test (not run under load).

## Mutation rows

How the mutations were run:
- Runner `scratchpad/mutate_rv3.py`, spec `scratchpad/rv3_spec.json` (made by `rv3_spec.py`), results in `scratchpad/rv3_mut_results.jsonl`.
- Copy `rv3-sweep-b`. Each file was restored from the worktree by an absolute-path `cp`.
- The final comparison found 0 `restore_mismatch`, and `cmp` of the five touched files in both copies against the worktree found them identical.
- Test sets are the record's: B1 = `sb1r1_break_serialised`, `sb1_start_lock`, `sb1r1_fs_faults`, `sb1r1_lock_file_pins`, `sb1r1_rewrite_pid_only`, `w2_13r_rewrite_lock`, `w2_13r2_lock_identity`; B2 = `sb1r1_spool_idle`, `sb1r1_release_after_last_write_http`, `sb1_close_releases_lock_http`, `sb1_brain_spool_lock`.

Result: 17 mutations, 15 killed, 2 survived (both judged harmless below).

| Id | Mutation | Result | First failing test |
|---|---|---|---|
| N1 | `removeIfStill` drops the token comparison | killed | `sb1r1_break_serialised` › the reviewer's scenario: Q judged the dead lock dead, P takes it over, Q goes on while R starts |
| N2 | break without holding the breaker file (`tryCreate(...) \|\| true`) | killed | `sb1r1_break_serialised` › a taker that finds another taker breaking the same dead lock is refused (5 tests failed) |
| P5 | after the rounds, taken without the lock file (`tryCreate(...) \|\| true`) | killed | `sb1r1_fs_faults` › a lock that keeps vanishing and reappearing … refused as unreadable, never taken |
| Q1 | release at once, without waiting for the spool | killed | `sb1r1_release_after_last_write_http` › a spool write still in flight at close: the release waits (5 tests failed) |
| Q2 | release although the bound passed | killed | same file › a spool write that never lands before the bound: close returns … |
| Q3 | release although `sealWrites()` refused | killed | same file › a write queued between idle() and the seal … |
| Q8 | the app's close calls `deps.spool_lock?.release()` directly | killed | same file › a spool write still in flight at close … |
| V1 | the breaker's `finally` removes only its own file, not the passed-over ones | killed | `sb1r1_break_serialised` › its holder provably dead: passed over by one level … both breaker files removed |
| V2 | `removeIfStill` reads the lock with `readLock` (follows a link) instead of `readRegular` | **survived** | Harmless in practice: `start_lock`'s `inspect` refuses a symlink at `brain.lock` before any break, and `unlink` never follows a link. It is unpinned, so a later change could reintroduce link-following under the breaker (Low; pin it by putting a symlink at `brain.lock` between the taker's inspect and its break). |
| V3 | `BREAKER_LEVELS = 1` | killed | `sb1r1_break_serialised` › passed over by one level … |
| V4 | `sealWrites()` seals although a write is queued | killed | `sb1r1_spool_idle` › idle() waits for a write held in flight and for one queued meanwhile; sealWrites … |
| V5 | the release loop gives up (keeps the lock) after the first refused seal | killed | `sb1r1_release_after_last_write_http` › a write queued between idle() and the seal … |
| V6 | `idle()` returns at once | killed | `sb1r1_spool_idle` › idle() waits … |
| V7 | a vanished breaker file goes on to the next level instead of `changed` | **survived** | Near-equivalent, like N7: the next level re-creates the same name exclusively and `removeIfStill` still compares the token, so no live lock can be removed. |
| V8 | a live breaker counts as `changed` (look again) instead of `contended` | killed | `sb1r1_break_serialised` › a taker that finds another taker breaking the same dead lock is refused |
| V9 | `start_lock` retries a contended break instead of refusing | killed | `sb1r1_break_serialised` › same, and › three crashed breakers in a row: refused as unreadable |
| V10 | the release's bound never fires | killed | `sb1r1_release_after_last_write_http` › a spool write that never lands before the bound … |

Neither the test sets nor the scratch tests pin SBC-1 or SBC-2. The implementer's tests pass on code that has both.

## Limits and runbook notes that changed

- **Breaker files:** `brain.lock.<dead token>.break[.<token>…]` (at most 3 levels) and `leads.lock.<dead token>.break…`. A crashed breaker leaves one. A single file blocks nothing. Three dead levels, or a non-file at a level, refuse the start as `unreadable`. The fix is to check that no brain runs, then remove `brain.lock` and the `brain.lock.*.break*` files.
- **The kept lock:** log line `{"event":"spool_start_lock_kept"}` (warn). It means a spool write had not landed within the 10 s bound at close. The lock stays, and the next start on this host takes it over once this process has stopped; no action is needed unless the process lingers.
- **Chat:** chat writes `var/spool-chat` (gitignored `var/`), never `SPOOL_DIR`. Its simulated records are replayed with `pnpm spool:replay --dir var/spool-chat`.
- **Limits still to register:** SBR-7 (brain_server's sequence not tested end to end), the container limit, and "no start marker outside Linux" (by ruling). `docs/limitations.md` and the runbook are not yet updated in this diff.

## Commands (all in a copy unless marked "worktree, read")

| Command | Exit |
|---|---|
| (worktree, read) `git diff a38562f 912384e` (stat, src, tests, the changed assertions), `git show`, `git log` | 0 |
| (worktree, read) reads and greps of `src/` and the implementer's record | 0 |
| `cp -R` worktree → `scratchpad/rv2-sweep-b` (real copy) | 0 |
| `pnpm exec vitest run tests/integration/http/zz_rv2_seal_refuses_capture.test.ts` (SBC-1, new code) | 0 |
| same with `app.ts` mutated to the pre-fix release, then `cp` restore and `cmp` (identical) | 0 |
| `pnpm exec vitest run tests/unit/adapters/spool/zz_rv2_breaker_attacks.test.ts` (G1 to G7, 7 passed) | 0 |
| `tsx scratch_review/race_inproc.ts 6 2500 dead` | 0 |
| `tsx scratch_review/race_inproc.ts 3 1000 dead` | 0 |
| `tsx scratch_review/race_procs.ts 6 45 dead` (6 real processes) | 0 |
| `tsx scratch_review/race_procs.ts 6 20 fresh` | 0 |
| `pnpm exec vitest run` on 11 unit files: `sb1_start_lock`, `sb1r1_break_race_rounds`, `sb1r1_break_serialised`, `sb1r1_fs_faults`, `sb1r1_lock_file_pins`, `sb1r1_rewrite_pid_only`, `sb1r1_spool_idle`, `w2_13r2_lock_identity`, `w2_13r4_supersede_pins`, `w2_13r_rewrite_lock`, `w2_13r_spool_lines` (60 passed, 1 skipped: Linux-only) | 0 |
| `pnpm exec vitest run` on `tests/unit/cli/sb1_brain_spool_lock`, `sb1_close_releases_lock_http`, `sb1r1_release_after_last_write_http`, `sb1r1_chat_own_spool`, `sb1_replay_beside_brain` (24 passed) | 0 |
| `pnpm exec vitest run tests/unit/adapters/spool/zz_rv2_litter_tolerated.test.ts`, first run (my typo: `appendRecord` for `append`) | 1 |
| same, corrected | 0 |
| `pnpm exec vitest run tests/unit/adapters/spool/zz_rv2_fault_attack.test.ts` (G8, SBC-2; twice, the second with `--silent=false`) | 0, 0 |
| `cp -R` worktree → `scratchpad/rv3-sweep-b` (real copy) | 0 |
| `python3 scratchpad/mutate_rv3.py rv3_spec.json rv3_mut_results.jsonl` (17 mutations) | 0 |
| `cmp` of the five mutated sources in both copies against the worktree | 0 (all identical) |

Not run: the multi-process vitest files `sb1r1_break_race_processes` and `sb1_spool_lock_processes` (my own `race_procs` covered the same ground with more rounds); the full `pnpm check` (the coordinator's).

No scratch database was created: nothing in this check used the PostgreSQL cluster. No process was signalled. No git state was changed (git `diff`/`show`/`log` in the worktree only; one `git status --short` printed nothing).
