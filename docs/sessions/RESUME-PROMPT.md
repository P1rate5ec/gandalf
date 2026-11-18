# Resume prompt (rewritten 2026-11-18, wave 2 closed; paste this to start the next session)

Continue the Nick AI OS build (repo `gandalf`, branch `k1/kernel`) as coordinator: you plan,
dispatch, rule and commit; you write no code yourself.

Read first, in order:
1. `~/Documents/wiki/agent_os/handoff.md`.
2. `docs/sessions/2026-11-16-rebuild-stranded-wave2.md`, from "Continued in a new session
   (2026-11-17, from the hand-over)" to the end (the three lanes, every ruling, with evidence).
3. `knowledge/decisions.md` from D-064 to the end (D-064 to D-070).
4. `docs/limitations.md`: the section "2026-11-18: wave 2 closed" and the sweep list.
5. `docs/runbooks/operations.md`, sections 5 and 5a (the spool and the brain's start-up lock).

## Where things stand (2026-11-18)

- **Read the gate's own record first:** `docs/status/gate_runs.jsonl` (written by
  `pnpm ci:local --record`, never by hand). Last passing line: commit `0590587`, complete: 459
  files, 7,755 tests passed and 1 skipped, 65 fixtures, 348 commits scanned with no leaks, audit
  passed, 26 files and 111 PostgreSQL proofs. Run it as
  `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm ci:local --record`, alone
  (nothing else running tests on the machine) and with the main tree clean.
- **Wave 2 is CLOSED (D-070, under D-022), at one layer only: tested in simulation on this
  computer.** Never a real model, a real call, hosted CI, a deployed database, a container or
  Linux. HR-1, the High finding it was held open for, is closed and merged.
- **Merged and pushed on `k1/kernel` on 2026-11-18:** sweep A (`840e3ce`: a tool name that is not
  a string, every field of a model event read once, the unusable reason as a closed set, the fixed
  line for a silent turn), sweep B (`ae24be2`: the brain's start-up lock `brain.lock` on its spool
  directory, the chat's own spool directory, the alert pins, the checker's files split), the HR
  lane (`0590587`: the line-owner move in five cases with its locks, the replay order of attempts,
  digit words from own keys, the withdrawn sentence, the bounded need line), and the closing
  documents pass (`7b4bd3d`). The lanes' worktrees under the git-ignored `var/wt/` and their local
  branches `rebuild/*` are still there, merged; nothing depends on them.
- **Another lane exists that this record does not cover:** `rebuild/ui` in `var/wt/ui` (the
  inspection UI's redesign), coordinated by another session, to be merged into `k1/kernel` by that
  session after this one reported the main tree free. Read its own records before touching it.
- **The PostgreSQL 17 test cluster under `var/pg17` (port 54329) was left RUNNING** for that lane's
  gate, at that session's request; it stops it. Check with
  `/opt/homebrew/opt/postgresql@17/bin/pg_ctl -D var/pg17 status`; start it if needed with
  `LC_ALL=en_US.UTF-8 /opt/homebrew/opt/postgresql@17/bin/pg_ctl -D var/pg17 -l var/pg17/server.log -o "-p 54329 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" -w start`;
  stop it with `pg_ctl -D var/pg17 -m fast stop` when no lane needs it.
- **Registered, not fixed (the sweep list in `docs/limitations.md` has each with its place):**
  N1 (the card redaction slows with the square of a long run of spaced digits); SBD-1 (a start
  stream closed before it is read keeps the lock at every later shutdown: a one-line fix with a
  pin), SBD-2, SBD-3; SAC-1 (a text delta's text is not type-checked), SAC-2, SAC-3; the tests
  that machine load alone can fail (`client_close.test.ts`, the database client tests' short
  bounds, `run_cli.ts`'s 45 s wait, two `spawnSync` bounds, the "grandchild" test's 500 ms, a 2 s
  wall-clock assertion, CAP-7 and CAP-12 (b)); the deadlock cycles of the number's lock (one side
  is aborted whole, no retry); H1R-7, H1R-8; SBR-7 (no test runs the brain's own start-up
  sequence); the lock in a container (a person removes `brain.lock` after every unclean stop);
  and, from before, booking re-checking slots on lock contention, offline commands committing in
  small chunks, the simulator's template handles and boot time, the invalid-clock `RangeError`.
- **After wave 2:** the council's order (D-050): the first real-model run through the harness as
  soon as a key exists; wave 3 cut to what a first live call needs; the voice spike; the
  operations layer; the owner tool server and approvals inbox; the follow-up engine's queue and
  sender (E-21 to E-27).

## Process, sized by risk (D-032, D-045; every code, test and review agent on opus, D-028)

- Authority, money, personal data, emergency paths, auth, migrations: test author (frozen RED
  commit), a different implementer who may not touch tests, a security reviewer.
- Adapters, CI, measurement, tooling: implementer writes tests first, one reviewer, at most two
  fix rounds.
- Docs and gate runs: one sonnet writer or runner, spot-checked.
- Rules learnt (D-058, D-063, D-069): a lane is not called approved before its whole gate has run
  on it; per lane the order is review, fix round, then the whole gate ALONE, then the merge (a
  gate run beside reviewers' mutation sweeps fails from load and proves nothing); a test that can
  fail from machine load alone is a defect, and a per-test bound is a hang guard, never an
  assertion and never below the project's default; a refinement or an implementer's unproven
  change gets its pins before the merge; mutation survivors of a review go to a test author as
  pins, each shown to fail under its mutation; agents work only inside their worktree, make no
  git state change, use real copies for scratch work, absolute paths and a guarded `cd` for
  anything destructive, and never stop or signal a process by name or pattern; the coordinator
  commits with explicit paths, keeps the main tree clean while a recorded gate runs, and merges a
  lane only after bringing it up to date with `k1/kernel`. Keep the computer on mains and awake
  for long runs: a 21-hour sleep voided a gate on 2026-11-17.

## Still open with Bobby (do not assume answers)

1. Hosted CI: the GitHub account's Actions billing refused every job on 2026-11-15; no step of
   `.github/workflows/ci.yml` has ever run on GitHub. The local stand-in is the gate until then.
2. A spend-capped model key that no agent reads; voice and messaging accounts with two test
   numbers; a bounded standing grant in his own words in `CLAUDE.md` (the council's "one
   sitting", `docs/council/2026-11-15-direction/README.md`).
3. Every decision marked "FOR BOBBY TO CHECK": D-022 to D-027, D-030, D-031, D-033 to D-044,
   D-046, D-047's reading, D-049 to D-070. Of the newest: D-068 (the lock merged after two fix
   rounds with three Low findings registered; the seal removed; the chat's own spool directory),
   D-067 (sweep A got no second fix round), D-065 (the withdrawn sentence only for a captured
   number; N1 registered, not fixed), D-062 (the loop continued past three failed rounds).
4. `.env.example` is stale (no agent opens it): the README lists the variable names the code
   reads that it lacks. This wave added no variable.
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
