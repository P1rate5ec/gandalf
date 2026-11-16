# Resume prompt (rewritten 2026-11-15 after the two computers were merged; paste this to start the next session)

Continue the Nick AI OS build (repo `gandalf`, branch `k1/kernel`) as coordinator: you plan,
dispatch, rule and commit; you write no code yourself.

Read first, in order:
1. `~/Documents/wiki/agent_os/handoff.md`.
2. `docs/sessions/2026-11-15-two-machine-merge-and-continue.md` (this state, with evidence).
3. `docs/sessions/2026-11-14-resume-wave2-close-full-review.md` (the second computer's session:
   seven reviews, the fix tasks).
4. `knowledge/decisions.md` from D-022 to the end, and the list of overlapping pairs under the
   2026-11-15 heading.
5. `docs/limitations.md`, the section "Findings from the 2026-11-14 reviews".

## Which computer are you on? Check before anything else

Two computers work on this repository. Run `git branch -a` and `git ls-remote --heads origin`.

- **The second computer** (the one that has local branches `task/outage`, `task/model_edge`,
  `task/hanging`, `task/caps_boundaries` and a PostgreSQL cluster under `var/pg17`): those four
  branches were never pushed as of 2026-11-15. Ask Bobby for his word, push them, then pull
  `k1/kernel` (after he has pushed the merge from the first computer) and merge it into each
  task branch before continuing.
- **The first computer** (no `task/*` branches; a PostgreSQL 17 cluster under `var/pg17` since
  2026-11-15, stopped when not in use): do NOT redo tasks 13c, r1, r3 or
  15 here. Fetch; if the `task/*` branches have arrived on `origin`, continue them; if not, work
  only on what cannot collide with them (see "Safe here" below).

## Where things stand (2026-11-16)

- **Read the gate's own record first:** `docs/status/gate_runs.jsonl` (written by
  `pnpm ci:local --record`, never by hand). Last line on 2026-11-16: commit `859df65`, passed and
  complete: 302 files, 5,511 tests, 65 fixtures, 222 commits scanned with no leaks, audit passed,
  9 files and 46 PostgreSQL proofs. Run `pnpm ci:local` yourself before trusting anything else
  (start the PostgreSQL cluster first; commands below).
- **On `k1/kernel` and pushed:** both computers' lines (merge `177390c`), fix F2, the CI workflow
  (D-046), the wave 3 draft plan (reviewed twice), the council record (D-050), and the builds of
  its order so far:
  - `pnpm ci:local`, the local stand-in for hosted CI;
  - the 30 automation functions as a typed registry (`src/domain/automations/`; none fully
    built, 8 partly, 22 not built) and the follow-up engine and job-record specification;
  - the evaluation harness (`pnpm eval:callers`): 39 goal-based scenarios mapped against all 65
    fixtures (`evals/COVERAGE.md`), a regression test that plays useless receptionists against
    every scenario, real-model providers for caller and judge with a required budget
    (`--live --max-usd`, `--live --dry-run`, `--live --calibrate`). **Never run against a real
    provider.** A live run today would mostly measure refusals: both receptionist adapters still
    send `temperature` (CORE-1);
  - the owner side: specification `docs/superpowers/specs/2026-11-16-owner-tool-server-and-approvals.md`
    (D-052; reviewed, not approved by Bobby; requirements OW-01 to OW-37) and its task 1, the
    pure rules (`src/domain/approvals/`, `src/domain/jobs/`, `src/domain/safety/untrusted_text.ts`
    and `mask_contact_data.ts`, `src/cli/owner_console_render.ts`; 618 frozen tests). Its other
    tasks wait for the frozen files.
  - the follow-up engine's decision rules (`src/domain/automations/engine/`; 275 frozen tests,
    every trigger of the 30 functions exercised from the registry): send, defer, skip or needs
    approval, decided purely. **Nothing sends anything**: the queue, the sender and the audience
    queries wait for the frozen files and must give guarantees E-21 to E-27 of
    `docs/superpowers/specs/2026-11-15-follow-up-engine-and-job-record.md`. The opt-out wording
    question in that file is Bobby's and counsel's.
- **Product gaps found on 2026-11-16 and not fixed** (the files are frozen): `docs/limitations.md`
  L-13 to L-22. Fix them when the model-edge and receptionist files unfreeze.
- **Safety rule for every agent brief since 2026-11-16** (two incidents; see the session log):
  scratch work is real copies outside the repository, never symlinks into it; destructive
  commands use absolute paths and a guarded `cd`; no `rm -rf` on a relative path; never move a
  folder an agent may return to.
- **CI:** `.github/workflows/ci.yml` is written, structurally tested (37 tests) and independently
  reviewed, and was pushed on 2026-11-15, but **no step of it has ever run on GitHub**: the first
  run (43804262695) failed in seconds with all four jobs "not started because recent account
  payments have failed or your spending limit needs to be increased". That is the GitHub
  account's billing and only Bobby can settle it. After he has, re-run it (`gh run rerun <id>` or
  the next push), read it with `gh run view`, and record the result as the first "ran on GitHub"
  evidence. The first real run is also the first run of this repository under pnpm 10.33.4.
- **Wave 3 plan:** `docs/superpowers/plans/2026-11-15-k1-w3-policy.md` is a DRAFT (plan review:
  `stages/07_review/output/2026-11-15-k1-w3-plan-review.md`). Not approved by Bobby. Nothing in
  it starts before wave 2 closes; 17 places must be re-anchored after the four branches merge,
  then it gets a fresh plan review. Task 4b is HELD for Bobby (Q-W3-14). It names automation
  function 17 (types) as the one wave 3 builds.
  Simulation only: no real model, no real call. PostgreSQL proofs: 46 proofs in 9 files, green
  on the second computer (2026-11-14) and on the first (2026-11-15, at `bf18418`). To run them on
  the first: `LC_ALL=en_US.UTF-8 /opt/homebrew/opt/postgresql@17/bin/pg_ctl -D var/pg17 -l
  var/pg17/server.log -o "-p 54329 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''"
  -w start`, then `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm
  test:pg`, then `pg_ctl -D var/pg17 -m fast stop`.
- **Pushed or not:** check `git ls-remote origin refs/heads/k1/kernel` against `git rev-parse
  HEAD`. On 2026-11-15 `k1/kernel` was pushed up to `cd00519` on Bobby's word ("Yes, push it"; a
  plain fast-forward, done by the coordinating session). Later the same day he gave his word for
  the commits after `cd00519` too ("Yes, push them, And no need to keep asking ...", D-047), but
  **GitHub refused that push**: the active `gh` account's token lacks the `workflow` scope, which a
  commit containing `.github/workflows/ci.yml` needs. Only Bobby can grant it
  (`gh auth refresh -h github.com -s workflow`, an interactive sign-in). He did, and said "Done,
  push now": `k1/kernel` was pushed to `3efd65b` (plain fast-forward) on 2026-11-15. Later commits
  may be local: compare the two hashes. Never force; do not switch `gh` accounts. D-047's reading: fast-forward pushes of `k1/kernel` need no fresh
  yes; a force push, `main`, deploys, accounts, keys, calls, logins, `.env*` files and deletions
  keep their gates.
- **Wave 2 is OPEN** (D-022). It closes only after task 13c (outage path) and task 15 (end of
  call) are implemented, reviewed and gate-green.
- **Decision numbers:** D-022 to D-031 are the second computer's. The first computer's old D-022
  to D-033 are now D-032 to D-043 (shifted by ten; each entry names its old number). D-044 is F2.

## Open fix tasks, with each one's last verdict

| Task | What | Last verdict | Where the work is |
|---|---|---|---|
| `w2-t13c` outage path | R13B-1 to R13B-9 | NOT APPROVED, fix round open: four ways left to lose a caller's words (`stages/07_review/output/2026-11-14-w2-t13c-review.md`) | `task/outage`, second computer only |
| `r1-model-edge` | CORE-1, CORE-2, CORE-9 / SEC-1, HYG-2 | APPROVED after two fix rounds; gate was running; NOT merged | `task/model_edge`, second computer only |
| `r3` boundary check, caps, runtime scope control | SEC-2, SEC-3, SEC-8, D-030 | two failed reviews; third fix round in re-review | `task/caps_boundaries`, second computer only |
| `w2-t15` end of call | W2-1 to W2-4, D-027 | proofs frozen; implementation waits for 13c | `task/hanging`, second computer only |
| F1 callback task overwritten | first computer's triage finding; `src/tools/registry.ts:310` and four callback writers | open, not started; waits for 13c (same files) | nowhere yet |
| `r2-money-leads` | CORE-3 to 7, CORE-10 | APPROVED twice, merged (`c9ee19e`) | on `k1/kernel` |
| F2 unknown tool name | D-044 | APPROVED (`stages/07_review/output/2026-11-15-f2-unknown-tool-name-review.md`), merged | on `k1/kernel` |

Not started, in the second computer's priority order: SEC-4 and SEC-5 (erase and the spool),
SEC-6 and SEC-9 (data at rest, the wrong database). Deferred by plan: SEC-7
(wave 4), CORE-8 and CORE-11.

Carried from F2's review into the model-edge task: a tool name that is not a string should be
refused in the adapter as an unusable response (today `String(name)` can throw).

**Safe here** (first computer, while the task branches are absent): very little is left. The CI
file, the PostgreSQL proofs, the document items and the wave 3 draft plan were done on 2026-11-15.
What remains needs Bobby (`.env.example`, `CLAUDE.md` invariant 4, DOC-118) or the branches.
**Not safe:** F1, SEC-4, SEC-5, SEC-6, SEC-9,
anything in `src/db/client.ts`, the model adapters, the spool, `call_session.ts`.

## The plan from here: the council's direction (D-050, 2026-11-15; replaces D-045's order)

Bobby asked for a council of models to decide how to go forward (D-049). Its record and final
answer: `docs/council/2026-11-15-direction/README.md`. Read it before planning anything.

- **The order followed:** (1) evaluation harness with a caller played by a model, in simulation
  with scripted stand-ins; (2) the 30 functions as a typed registry with a counting test, plus
  the follow-up engine and job-record specification; (3) a local stand-in for CI
  (`pnpm ci:local`) with a machine-written record (`docs/status/gate_runs.jsonl`); (4) the model
  edge, including thinking, stop reasons and strict tools; (5) the first real-model run through
  the harness as soon as a key exists (not at K1 acceptance); (6) close wave 2, then wave 3 cut to
  what a first live call needs; (7) voice spike with a robot caller; (8) operations layer; (9)
  owner tool server, approvals inbox, emergency alert, then the engine and phase 4a in dry run.
- **The absent branches have a limit: 2026-11-18.** Until then work here only in new files. After
  it, rebuild here test-first: model edge, caps and boundaries, outage path, end of call. Wave 2
  is never closed by declaring its open items known limits (invariant 7).
- **What stopped:** detailed plans and plan reviews for waves that cannot start; review rounds for
  document-only changes; hand-written truth passes; hardening rare paths before a real call;
  single decisions queued for Bobby (batch them, each with a default that stands).
- **What only Bobby can do, in one sitting** (the list is at the end of the council's answer):
  push the four branches; settle or waive hosted CI billing; a spend-capped model key no agent
  reads; voice and messaging accounts with two test numbers; a bounded standing grant in his own
  words in `CLAUDE.md`; the batch of defaults.
- **Carried from the first computer's plan into the adapter work, whenever it is done:** thinking
  is on by default on current models and counts toward `max_tokens`, so the judge's
  `max_tokens: 5` would be cut off; thinking blocks must be replayed unchanged while the kernel
  rewrites history on purpose; strict tool definitions. `r1-model-edge` does not cover these. Load
  the `claude-api` skill before briefing that work.
- **The 30 automation functions:** every file-level plan for a wave or phase names, by number,
  each function `docs/superpowers/plans/2026-11-14-automation-functions-plan.md` assigns to it.
  None is dropped or merged away without Bobby's word.

Process, sized by risk (D-032; memory note `lighter-loop-by-risk`), every code, test and review
agent on opus (D-028):
- commit authority, money, personal data, emergency paths, auth, migrations: test author → RED
  commit, frozen → implementer → security reviewer;
- adapters, CI, measurement, tooling: implementer writes tests first + one reviewer;
- docs and gate runs: one sonnet writer or runner, spot-checked;
- at most two fix rounds outside the first group; every Agent call names its model.
Bobby confirmed the lighter loop on 2026-11-15 (D-045).

Frozen: no new wording filters or phrase lists until a real-model run gives numbers; no more
retention or deletion work before a first real call.

## Still open with Bobby (do not assume answers)

1. The GitHub account's Actions billing (payments failed or a spending limit): until he settles
   it, CI starts no job. He also said yes to pushing the four `task/*`
   branches from the second computer; that has to be done there, and as of 2026-11-15 they are
   not on origin.
2. The two overlapping decision pairs he has not ruled on (`knowledge/decisions.md`, 2026-11-15
   heading): D-042 against the 13b re-review, and D-038 against D-027. The order of work, the
   process and PostgreSQL on the first computer were settled on 2026-11-15 (D-045).
3. (settled, D-045: PostgreSQL is installed on the first computer; see the session log.)
4. Negotiation timing (D-017 stands until he says otherwise). PR 2 (`cursor/*` branches): merge
   or close.
5. Every decision marked "FOR BOBBY TO CHECK" (D-022 to D-027, D-030, D-031, D-033 to D-044, D-046, and the
   reading in D-047).
6. Q-34 to Q-41 and the nearest-equivalent functions 12, 22, 23 (in part 11, 13, 14) of the 30.
   From the wave 3 draft plan, the questions only he or the client can answer: Q-W3-1 (the
   appointment types), Q-W3-14 (may a public call ever set the "verified" badge on a lead; held),
   Q-W3-16 (a per-call limit on hold requests), Q-W3-17 (the cost of never moving a number),
   Q-W3-19 (an `act` booking under a spoofed caller ID). D-046's three CI rulings.
7. `CONTEXT.md`'s phase table (phases 0 to 4) against the roadmap; whether `CLAUDE.md` invariant
   4 should name `src/domain/confirmation/`; `.env.example` is stale (lists the retired
   `ADMIN_PASSWORD`; lacks `ADMIN_LOGIN_FILE`, `BRAIN_HOST`, `BRAIN_PORT`, `REPLY_JUDGE_*`).
8. Only he can supply: a model key, a vendor account and test number, the client meeting (the
   business config is empty), a lawyer's answer on jurisdiction and marketing consent.
9. `wip/round2-remediation`: compare its tests with `main`, copy what is missing, retire it on
   his word.
10. The weekly review for 2026-W46 is due (told once on 2026-11-15).

## Standing rules that did not change

No push, deploy, vendor account, API key, real call or login creation without Bobby's word. No
agent creates, reads or types a credential or opens any `.env*` file. Agents never change git
state; the coordinator commits with explicit paths. Never edit
`src/domain/safety/spoken_claims_guard.ts`, `price_context.ts` or `tests/unit/safety/`. Keep a
session log current; finish with the wiki log entry and
`python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`. Stop and ask only for something
irreversible, security-sensitive, leaving the machine, or a plan so broken every path is a guess.
