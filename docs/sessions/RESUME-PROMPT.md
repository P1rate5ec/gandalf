# Resume prompt (rewritten 2026-11-17 during the rebuild of the stranded wave 2 work; paste this to start the next session)

Continue the Nick AI OS build (repo `gandalf`, branch `k1/kernel`) as coordinator: you plan,
dispatch, rule and commit; you write no code yourself.

Read first, in order:
1. `~/Documents/wiki/agent_os/handoff.md`.
2. `docs/sessions/2026-11-16-rebuild-stranded-wave2.md` (this state, with evidence, in order).
3. `knowledge/decisions.md` from D-053 to the end.
4. `docs/limitations.md`, the section "2026-11-17: the stranded wave 2 work rebuilt on this
   computer" and the sweep list in it.
5. The record of whatever lane is still open (see "Where things stand").

## Where things stand (2026-11-17)

- **Read the gate's own record first:** `docs/status/gate_runs.jsonl` (written by
  `pnpm ci:local --record`, never by hand). Last passing line when this was written: commit
  `4f230ff`, complete: 353 files, 6,901 tests, 65 fixtures, 269 commits scanned with no leaks,
  audit passed, 17 files and 87 PostgreSQL proofs. Run `pnpm ci:local` yourself before trusting
  anything else. Start the PostgreSQL cluster first:
  `LC_ALL=en_US.UTF-8 /opt/homebrew/opt/postgresql@17/bin/pg_ctl -D var/pg17 -l var/pg17/server.log -o "-p 54329 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" -w start`,
  then `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm ci:local`, and
  stop it when done (`pg_ctl -D var/pg17 -m fast stop`).
- **D-053:** the four `task/*` branches of the other computer never reached the remote, so their
  work was rebuilt here, test first, in lanes with their own git worktrees under the git-ignored
  `var/wt/` and local branches named `rebuild/*`. If those `task/*` branches ever arrive:
  `k1/kernel` stays the line; port any proof they hold that this line lacks as a new failing test.
- **Merged and pushed on `k1/kernel`** (each approved on a review plus a recorded green gate):
  - the model edge (`rebuild/model-edge`): the model request made valid for the current API.
    Record: `stages/07_review/output/2026-11-16-model-edge-review.md`. **Never run against the
    real API.** `pnpm eval:callers --live --dry-run` prints BLOCKED until a provider and models
    are configured, which needs a key only Bobby creates.
  - the database edge (`rebuild/db-edge`): a database fault can neither crash the brain nor hang
    a turn; a lost connection never returns to the pool. Record: `...-db-edge-review.md`.
  - the import-boundary check (`rebuild/boundaries`): two readers (esbuild as `tsx` uses it, and
    a lexer), 28 rules, only `.ts` under `src/`. Record: `...-boundary-check-review.md`.
  - the call caps and the run-time control for the two worlds (`rebuild/caps`). Record:
    `...-w2-r3-caps-and-scope-review.md`.
- **Still open: the call path** (`rebuild/callpath`, worktree `var/wt/callpath`): task 13c (the
  outage path, with F1) and task 15 (the end of a call). Proofs: `stages/04_failing_proof/output/
  2026-11-16-w2-13r-outage-proofs.md` and `...-w2-15r-end-of-call-proofs.md`. Reviews:
  `stages/07_review/output/2026-11-16-w2-13r-outage-review.md` (three sections; the last one
  lists ER-1 to ER-9 with rulings). State when this was written: round 3's proofs are frozen
  (`8fa44cd` OP-20 to OP-23; `f44b924` EC-10 to EC-16), the implementer was working on both sets,
  then: the coordinator runs the lane's whole gate, the security reviewer checks ER-2 and ER-3 and
  what the round changed, the lane is merged, `pnpm ci:local --record` on the merged tree, a
  documents pass for the call path's rows, push. **Wave 2 closes only then** (D-022).
  If the worktree or its agents are gone, the branch `rebuild/callpath` holds everything
  committed; check `git -C var/wt/callpath status` for uncommitted work before anything else.
- **After the call path:** the sweep list in `docs/limitations.md` (small items found outside
  every lane's scope), then the council's order (D-050): the first real-model run through the
  harness as soon as a key exists; wave 3 cut to what a first live call needs; the voice spike;
  the operations layer; the owner tool server and approvals inbox; the follow-up engine's queue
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
   D-046, D-047's reading, D-049 to D-058.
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
