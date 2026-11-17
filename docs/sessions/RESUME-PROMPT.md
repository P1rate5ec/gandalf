# Resume prompt (rewritten 2026-11-17 at the hand-over, with three lanes open; paste this to start the next session)

Continue the Nick AI OS build (repo `gandalf`, branch `k1/kernel`) as coordinator: you plan,
dispatch, rule and commit; you write no code yourself.

Read first, in order:
1. `~/Documents/wiki/agent_os/handoff.md`.
2. `docs/sessions/2026-11-16-rebuild-stranded-wave2.md` (this state, with evidence, in order).
3. `knowledge/decisions.md` from D-053 to the end.
4. `docs/limitations.md`, the two sections dated 2026-11-17 (the stranded work rebuilt; the
   call path rebuilt) and the sweep list.
5. The proofs record of each open lane (see "Where things stand").

## Where things stand (2026-11-17, written at the hand-over to a new session)

- **Read the gate's own record first:** `docs/status/gate_runs.jsonl` (written by
  `pnpm ci:local --record`, never by hand). Last passing line: commit `051762b`, complete: 417
  files, 7,250 tests passed and 1 skipped, 65 fixtures, 290 commits scanned with no leaks, audit
  passed, 19 files and 90 PostgreSQL proofs. The PostgreSQL 17 test cluster under `var/pg17`
  (port 54329) was left RUNNING for the lanes; check with
  `/opt/homebrew/opt/postgresql@17/bin/pg_ctl -D var/pg17 status`, start it if needed with
  `LC_ALL=en_US.UTF-8 /opt/homebrew/opt/postgresql@17/bin/pg_ctl -D var/pg17 -l var/pg17/server.log -o "-p 54329 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" -w start`,
  run the gate as `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm ci:local --record`
  (the main tree must stay clean while it records), and **stop the cluster at the end**
  (`pg_ctl -D var/pg17 -m fast stop`).
- **Merged and pushed on `k1/kernel`:** the model edge, the database edge, the import-boundary
  check, the call caps, and the call path (lane D: task 13c with F1 and task 15; merge
  `b8ac220`), with their documents (decisions D-053 to D-063; `docs/limitations.md` has a dated
  section per lane). Tested in simulation on this computer only: never a real model, a real
  call, hosted CI or a deployed database.
- **Wave 2 is NOT closed.** One High finding (HR-1) is open until its lane lands. Three lanes
  are open, each in its own worktree under the git-ignored `var/wt/`, each with its proofs
  frozen and an implementer's work UNCOMMITTED in the worktree:

  | Lane (branch, worktree) | Roles | Frozen proofs | What it does | Implementer's report |
  |---|---|---|---|---|
  | `rebuild/hr1`, `var/wt/hr1` | three | `64caa3f`; record `stages/04_failing_proof/output/2026-11-17-w2-hr1-line-owner-move-proofs.md` | HR-1 the line-owner move never drops a confirmed number (five cases), HR-2 the start-up refusal names what is missing, HR-3 a fallback name carries no spoken digits, HR-4 a withdrawn number is mentioned in the callback task, HR-5 the need line's long-number rule joins across punctuation and "and" | `stages/05_implement/output/2026-11-17-w2-hr1.md` in the worktree |
  | `rebuild/sweep-a`, `var/wt/sweep-a` | three | `bfb018d`; record `...2026-11-17-sweep-a-proofs.md` | SA-1/SA-5 a tool name that is not a string never throws, SA-2 the unusable-response reason in the fallback's audit row, SA-3 (MR-14), SA-4 a turn code handled never ends silent (one fixed line; two fixtures superseded by ruling) | `stages/05_implement/output/2026-11-17-sweep-a.md` |
  | `rebuild/sweep-b`, `var/wt/sweep-b` | two (the implementer wrote tests first; nothing committed yet) | none frozen | SB-1 an exclusive start-up lock on the brain's spool directory, SB-2 the owner alert's check after its audit insert and the missing pins (CR3-1, CR3-2), SB-3 the checker's files over 400 lines split with no change of behaviour | `stages/05_implement/output/2026-11-17-sweep-b.md` |

  The three implementers were started by the previous session and may still be running when
  you read this. **Do not touch a lane's worktree until that lane's final report has reached
  you** (the previous session forwards each one by message and makes no git change of its own
  from the hand-over on). Then, per lane, in this order:
  1. Check the rule for three-role lanes: `git -C var/wt/<lane> diff <frozen commit> -- tests`
     prints nothing. Read the implementer's report for anything it decided that no test covers.
  2. Commit the lane's work in its worktree with explicit paths (you are the only one who
     commits).
  3. Run the lane's whole gate yourself inside the worktree (`pnpm check`, `pnpm sim:all`,
     `pnpm boundaries`, `pnpm test:pg`): a lane is not called approved before that.
  4. Dispatch the review: a security reviewer (opus) who wrote none of it for `hr1` (personal
     data, High) and for `sweep-a`; one reviewer (opus) for `sweep-b`. At most two fix rounds;
     fixes go back to an implementer (a new agent is fine: brief it from the records), new
     proofs to a test author first when a finding needs one.
  5. File the review under `stages/07_review/output/`, bring the lane up to date with
     `k1/kernel` (`git -C var/wt/<lane> merge k1/kernel`), merge it into `k1/kernel` with
     `--no-ff`, run `pnpm boundaries` on the merged tree. Merge the lanes ONE AT A TIME:
     `hr1` and `sweep-a` both change `src/receptionist/session_core.ts`, and `hr1` and
     `sweep-b` both change files under `src/adapters/spool/`; a clean automatic merge is not
     a correct one (re-run the touched suites after each).
  6. `pnpm ci:local --record` on the merged tree, commit the gate line, fast-forward push
     `k1/kernel` (D-047).
  7. One sonnet documents pass: `docs/limitations.md` (HR-1 to HR-4 closed, HR-5 and the
     accepted over-masking registered, the sweep items taken off the sweep list, the new
     limits each review registers), `docs/runbooks/operations.md` (the spool directory lock;
     the refusal that names missing columns), `README.md`, decisions D-064 onward (the HR-1
     five-case rule; the seven superseded pins and two superseded fixtures; the fixed line for
     a silent turn), `CONTEXT.md`. **Only then call wave 2 closed** (D-022), and say at which
     layer.
- **Left on the sweep list on purpose:** booking re-checking slots on lock contention; offline
  commands committing in small chunks; the simulator's template handles and boot time; the
  invalid-clock `RangeError` in `src/receptionist/finalize.ts`.
- **Housekeeping at the end:** four scratch databases left on the test cluster by interrupted
  runs (`dbedge_084a7836812adeb5`, `dbedge_410adace0df8aa97`, `w1_39c9706eaaf1b77d`,
  `w1_85765d254772426e`) may be dropped once no lane uses the cluster; stop the cluster; final
  entries and a status block in the session log; rewrite this file; append the closing entry to
  `~/Documents/wiki/knowledge/log.md`, update the project page with lessons learned, and run
  `python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.
- **After wave 2:** the council's order (D-050): the first real-model run through the harness
  as soon as a key exists; wave 3 cut to what a first live call needs; the voice spike; the
  operations layer; the owner tool server and approvals inbox; the follow-up engine's queue
  and sender (E-21 to E-27).

## Process, sized by risk (D-032, D-045; every code, test and review agent on opus, D-028)

- Authority, money, personal data, emergency paths, auth, migrations: test author (frozen RED
  commit), a different implementer who may not touch tests, a security reviewer.
- Adapters, CI, measurement, tooling: implementer writes tests first, one reviewer, at most two
  fix rounds.
- Docs and gate runs: one sonnet writer or runner, spot-checked.
- Rules learnt in this rebuild (D-058): a lane is not called approved before the full gate has
  run on it (every lane's final commands include `tests/e2e` and `pnpm sim:all`); a test that can
  fail from machine load alone is a defect, and a per-test timeout is a hang guard, not an
  assertion; agents work only inside their worktree, make no git state change, use real copies
  for scratch work, absolute paths and a guarded `cd` for anything destructive, and never stop or
  signal a process by name or pattern; the coordinator commits with explicit paths, keeps the
  main tree clean while a recorded gate runs, and merges a lane only after bringing it up to
  date with `k1/kernel`.

## Still open with Bobby (do not assume answers)

1. Hosted CI: the GitHub account's Actions billing refused every job on 2026-11-15; no step of
   `.github/workflows/ci.yml` has ever run on GitHub. The local stand-in is the gate until then.
2. A spend-capped model key that no agent reads; voice and messaging accounts with two test
   numbers; a bounded standing grant in his own words in `CLAUDE.md` (the council's "one
   sitting", `docs/council/2026-11-15-direction/README.md`).
3. Every decision marked "FOR BOBBY TO CHECK": D-022 to D-027, D-030, D-031, D-033 to D-044,
   D-046, D-047's reading, D-049 to D-063 (D-062: the loop was continued past three failed
   rounds; he may overrule).
4. `.env.example` is stale (no agent opens it): the README lists the variable names the code now
   reads that it lacks.
5. The questions only he or the client can answer (Q-34 to Q-41, Q-W3-1, Q-W3-14, Q-W3-16,
   Q-W3-17, Q-W3-19), the opt-out wording for counsel, negotiation timing (D-017), PR 2
   (`cursor/*` branches), `wip/round2-remediation`.
6. The weekly review for 2026-W46 is due (told on 2026-11-15).

## Standing rules that did not change

No deploy, merge to `main`, force push, vendor or paid account, API key, real call or message, or
login creation without Bobby's word. Fast-forward pushes of `k1/kernel` go ahead after a recorded
green gate (D-047). No agent creates, reads or types a credential or opens any `.env*` file.
Never edit `src/domain/safety/spoken_claims_guard.ts`, `price_context.ts` or `tests/unit/safety/`.
Keep a session log current; finish with the wiki log entry and
`python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.
