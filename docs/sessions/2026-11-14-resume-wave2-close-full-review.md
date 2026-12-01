# Session 2026-11-14: resume on a second machine, close wave 2, full review

Coordinator: Claude Code (main loop). Branch: `k1/kernel`, starting at `35252fc` (code at `df69d1f`).

## Bobby's instruction (in chat)

"resume the work that was being done for my gandalf repo, set everything up that you need to
over here. You have my full permission. Do whatever you need. Do a full review while you're at
it. Make sure everything is going sound. I want you to be a perfectionist."

Read as: set up this machine, finish what the last session left open (wave 2 close), run a full
independent review, fix what it finds. It is not read as approval for anything outside this
machine other than pushing the build branch to his private repository; no deploy, vendor
account, key, real call, real customer message or login creation happens in this session.

## Inherited claims and how each was re-derived (APP-002)

| Claim (from the last session log and wiki) | Re-derivation | Result |
|---|---|---|
| `main` and `k1/kernel` are at the same commit on the remote | `gh api repos/.../branches` | both `35252fc` |
| Gate green at `df69d1f`: 3,490 tests, 65 scenarios | `pnpm check`, `pnpm sim:all` on this machine | see "Baseline" below |
| Task 13b fix round 2 has had no re-review | session log `2026-11-13-k1-build-continued.md`, last entries | true; re-review dispatched this session |
| Wave 2 is not closed (no fresh-clone gate, whole-wave review, docs pass) | same | true |
| The real-PostgreSQL proofs have never run | `pnpm test:pg` needs `PG_TEST_ADMIN_URL`; none existed | true until this session; see "PostgreSQL" below |
| A plan revision ("proof before more kernel") was committed locally on the other machine | wiki log, 2026-11-13 | **not on the remote**; that commit never left the other machine and is not in this clone |

## Setup on this machine

- The repository did not exist here. Cloned from Bobby's private repository into a sibling of his
  other projects; checked out `k1/kernel`.
- Node v26.13.0 was present. pnpm was not; installed 10.33.4 (the version `package.json` pins).
  `pnpm install --frozen-lockfile` exit 0.
- Git on this machine asked the macOS keychain for the GitHub password on every network
  operation. On Bobby's complaint in chat, git's GitHub credential helper was pointed at the
  GitHub CLI he is already signed in to (`gh auth setup-git`, his global git config). No token
  or password was read, typed or printed.

Entries below are appended as the session proceeds.

## Baseline on this machine (before any change)

| Command | Exit | Result |
|---|---|---|
| `pnpm check` at `35252fc` | 0 | 3,490 tests in 226 files (633 s; the machine was under load from the reviewers) |
| `pnpm sim:all` | 0 | 65 fixtures passed, 0 failed |
| `pnpm secrets` | 0 | 155 commits scanned, no leaks |
| `pnpm test:pg` | 0 | **first run ever**: PostgreSQL 17, 46 proofs in 9 files passed (74 s) |

The inherited gate claim holds. The real-PostgreSQL proofs are no longer blocked on this machine
(D-023): the booking race, the commit race, settle-once and the runtime-role proofs ran and passed.
Layer claimed: tested in simulation, plus the PostgreSQL proofs on a local server. Still never
run: a real model, a real call.

## PostgreSQL (D-023)

`brew install postgresql@17`; a cluster under the git-ignored `var/pg17` (`initdb --auth=trust`,
the local OS user as its only login, no password); started with `pg_ctl` on the loopback test server,
no Unix socket, `LC_ALL=en_US.UTF-8` (without it the server refuses to start on this macOS). It is
not registered as a service and does not start at login. The proofs run with
`PG_TEST_ADMIN_URL=postgres://<os user>@(throwaway local server; address not recorded, D-114)/postgres pnpm test:pg`.

## Seven independent reviews (all filed under `stages/07_review/output/2026-11-14-*.md`)

| Review | Tier | Verdict |
|---|---|---|
| Task 13b fix round 2 (the owed re-review) | deep | NOT APPROVED: 2 High, 4 Medium, 3 Low; 7 failing probes |
| Wave 2 as a whole | deep | NOT READY: safe, not live; 1 High, 1 Medium, 2 Low |
| Core correctness | deep | 1 Critical (sampling parameter), 1 High (pool), 4 Medium, 5 Low |
| Security, whole codebase | deep | no Critical or High; 3 Medium, 6 Low |
| Maintainability and test hygiene | standard | 15 ranked items; no CI |
| Documents against code | standard | 135 numbered items; 33 rulings never reached the decision log |
| The two outside improvement plans | standard | 64 of 83 claims true, 5 false |

Reviewers could not write files (the harness returns their reports as text); the coordinator
filed each report. Reviewers ran their probes in their own clones.

## Remediation, test first (rulings D-024 to D-027)

Each task has its own git worktree and branch. One deep-tier agent writes the failing proofs
(committed red, frozen); a different one implements; a third reviews. The coordinator commits.

| Task | Answers | Proofs frozen at | State when this entry was written |
|---|---|---|---|
| test soundness | HYG-3, HYG-4 | n/a (tests only) | merged `56b5aff`: 77 sites in 51 files; 13 mutations each caught; no production defect surfaced. The scan's HYG-3 list was a false positive (each site already asserted the discriminant); the real holes were loops over possibly-empty collections and optional chains |
| `w2-t13c` outage path | R13B-1..9 | `task/outage` `54ce3ad` | implementing |
| `r1-model-edge` | CORE-1, CORE-2, CORE-9 / SEC-1, HYG-2 | `task/model_edge` `4098ef6` | implementing |
| `r2-money-leads` | CORE-3..7, CORE-10 | `task/money_leads` `3841eb6` | implementing |
| `w2-t15` end of call | W2-1..4 | `task/hanging` `e635589` | proofs frozen; implementation waits for 13c to merge (both change `call_session.ts`) |

Also merged: `allowOnly: false` in both vitest configs (`53a820b`), proved with a probe test.

Not started, in priority order: SEC-4 and SEC-5 (erase and the spool), SEC-6 and SEC-9 (data at
rest, the wrong database), SEC-2 and SEC-3 (caps), SEC-8 (boundary checker), the documents truth
pass, CI workflow file. Deferred by plan: SEC-7 (wave 4), CORE-8 and CORE-11 (recorded for the
limitations register).

## The wiki on this machine

The shared wiki here was last synced on 2026-11-08 and is 17 commits behind. Its sync script
stops because its secret scan flags one line of an older log entry that quotes a test marker
string (a false positive, not a secret). Adding that one fingerprint to the wiki's ignore file was
refused by this session's permission check, so the wiki was left untouched and unsynced; the
project page `nick-ai-os` exists only on the remote. For Bobby to decide.

## Progress (appended later the same day)

- **Bobby in chat:** keep the project separate from the folder this session was started in (done:
  that folder's repository and saved notes were checked and are untouched), and "add all the
  functions from these pictures to the implementation plan we need" (D-029: the 30 automation
  functions are placed in `docs/superpowers/plans/2026-11-14-automation-functions-plan.md`, with
  Q-34 to Q-41). Later: "keep going. Do the job until the job is completely good work."
- **r2-money-leads: APPROVED twice.** First review: all seven rulings hold, 20 of 26 mutations
  killed, four Low findings (`stages/07_review/output/2026-11-14-r2-money-leads-review.md`). All
  were ruled fixed (D-031); the scoped re-review of the fix round approved it, with every re-run
  and new mutation killed. Branch `task/money_leads` at `7698e4e`. Not merged yet: the deciding
  gate has not run on a quiet machine.
- **r1-model-edge: NOT APPROVED, fix round open.** The rulings hold; the review proved on real
  PostgreSQL that a server which goes silent mid-query hangs the turn without limit
  (`stages/07_review/output/2026-11-14-r1-model-edge-review.md`). Ruled fixed in the task with a
  read deadline in the client layer (D-031). Proofs for the round are being written.
- **r3-caps-boundaries: proofs frozen** (`task/caps_boundaries` `f3ae828`). The test author found
  16 ways around the import-boundary check beyond the review's nine, 13 of them shown to run owner
  code while the check reported clean, and that nothing at run time stops start-up code handing
  the public world an owner tool registry. Invariant 1 gets a runtime control as well (D-030). The
  checker is being implemented; the caps and runtime parts wait for the other branches to merge.
- **w2-t13c: implemented, the implementer is still verifying.** **w2-t15: proofs frozen.**
- **The gate under load.** With several agents running tests at once the machine's load average
  stayed between 40 and 60. Full gate runs then took up to 45 minutes and failed only on 90 s
  timeouts and on wall-clock assertions (`w1_schema_gate` "under 20 s", `brain_streaming` "under
  240 ms"). Those runs are not counted as evidence either way. Implementers were told to stop
  running the full gate; the coordinator runs each deciding gate alone. The wall-clock assertions
  are being replaced (task `timing`), because a gate that fails from load alone is a defect.

## Progress (third entry)

- **Merged to `k1/kernel` and pushed:** the timing rewrite (`4be8585`: 60 wall-clock bounds,
  real-deadline races and sleeps replaced; 12 mutations each caught) and **r2-money-leads**
  (`c9ee19e`), approved in two review rounds.
- **The deciding gate for r2-money-leads**, on the rebased branch: `biome check .` exit 0;
  `tsc --noEmit` exit 0; `pnpm boundaries` ok; `vitest run --testTimeout=900000
  --hookTimeout=900000 --maxWorkers=4` exit 0 with **3,918 tests in 239 files**; `pnpm sim:all`
  65 passed; `pnpm test:pg` 46 passed in 9 files (after the merge).
  The hang-guard timeouts were raised and the workers cut for that run only: the machine's load
  average stayed between 40 and 90 for hours, most of it from another project's compiler jobs,
  and with the committed 90 s timeouts the embedded database's start-up alone timed out. The
  committed configuration is unchanged; raising a hang guard does not change what a test proves.
  Two earlier runs under that load (45 and 53 minutes, failing only on timeouts) are not counted.
- **r1-model-edge: APPROVED** after two fix rounds and a final check. Review round 1 proved on
  real PostgreSQL that a server silent mid-query hung a turn for good; fixed with a read deadline
  in the client layer. The test author then found that a connection dropped mid-transaction
  crashed the process; fixed. Round 2 added a server-side idle-in-transaction limit (a partition
  left a backend holding locks for hours), tracked the last untracked query form, and tightened
  the token and duration checks; the implementer audited every transaction first (all go through
  `inTransaction`, whose body has only the database, clock, ids and config). 75 PostgreSQL
  proofs pass. Gate running; merge follows.
- **w2-t13c: NOT APPROVED, fix round open** (`stages/07_review/output/2026-11-14-w2-t13c-review.md`):
  a rewrite lock broken by age, an old-format record misfiled by position, a failed spool write
  at the end of a call losing the whole call, a partly visible line split in two. A three-way
  card split is pinned as the known residue O-1 for wave 4.
- **r3, the boundary check: two failed reviews, third fix round committed, in re-review**
  (`stages/07_review/output/2026-11-14-r3-boundary-check-review.md`). The first reviewer was
  halted by the session's safety check when it began building bypass fixtures; a second review
  with a narrower brief (imports, resolution, the graph, the rules) completed and found five
  ways a real dependency went unreported; its re-review found the new lockfile trust rule
  fooled by two ordinary layouts. Run-time code generation and process-level behaviour were
  left out of the review on purpose and stay a registered limit of static checking.
- Decisions D-030 and D-031 recorded.
