# Session 2026-11-16 (evening): rebuild the stranded wave 2 work on this computer

Coordinator: Claude Code (main loop, fable). Branch `k1/kernel`, starting at `8431cce` (clean, equal
to `origin/k1/kernel`). First computer (no `task/*` branches; PostgreSQL 17 under `var/pg17`).

## Bobby's instruction (typed in the session)

"resume and make the resonable decisions for your questions and just dont stop until youre done
and refined" and "do not ask me for further questions just take resonable measures to complete
the goal".

Read as: continue from `docs/sessions/RESUME-PROMPT.md`; where the record says "ask Bobby" for a
choice an agent may make, the coordinator decides, records the decision with its reason and marks
it for him to check. It is **not** read as lifting any hard gate: no deploy, no merge to `main`,
no force push, no vendor or paid account, no API key, no real call or message, no login creation,
no `.env*` file, no deletion of his data (CLAUDE.md invariants 8 and 12; D-047).

## Bearings (confirmed at start)

| Check | Command | Result |
|---|---|---|
| Git state | `git status --short`, `git rev-parse HEAD`, `git ls-remote --heads origin` | clean; `8431cce`; `origin/k1/kernel` is the same commit |
| The four task branches | `git ls-remote --heads origin` | still absent (`task/outage`, `task/model_edge`, `task/hanging`, `task/caps_boundaries` are not on the remote) |
| Last recorded gate | `tail -1 docs/status/gate_runs.jsonl` | `859df65`, passed, complete: 302 files, 5,511 tests, 65 fixtures, 46 PostgreSQL proofs |
| Kill switch | `ls ~/.claude/PAUSE` | absent |
| Shared handoff | `~/Documents/wiki/agent_os/handoff.md` | generated 2026-11-12; nothing newer for this project; weekly review W46 due (told on 2026-11-15) |

## Decision at the start: the limit on the absent branches is brought forward (D-053)

The council's limit was 2026-11-18 (D-050): until then, new files only. Today nearly everything
left waits for the files those branches change. Bobby's instruction above hands the open question
to the coordinator. Ruling: rebuild here now, test first, in the council's order. Recorded as
D-053 with what happens if the branches arrive later.

## Loop check (rulebook principle 17)

Each lane is a bounded loop with an executable check (the lane's tests, then `pnpm ci:local`),
checkable units (one finding, one test), a cheap rollback (a worktree branch that is merged only
when approved) and stops enforced by the coordinator: at most two fix rounds for two-role lanes;
three rounds for three-role lanes; what is left becomes a listed follow-up. No agent judges its
own output: reviews are by an agent that wrote none of the code.

## Lanes (each in its own git worktree under the git-ignored `var/wt/`, local branches only)

| Lane | Branch | Scope | Roles (all opus) |
|---|---|---|---|
| A model edge | `rebuild/model-edge` | CORE-1, CORE-2, F2-R2, thinking and effort, `max_tokens`, stop reasons, strict tools, the judge | implementer writes tests first; one reviewer |
| B database edge | `rebuild/db-edge` | CORE-9 / SEC-1 with D-031's rulings | implementer writes tests first; one reviewer |
| C boundaries, then caps | `rebuild/boundaries` | SEC-8 and the boundary rules for `src/evals` and `src/domain/automations`; then SEC-2, SEC-3 and D-030's runtime control | checker: two roles; caps and runtime control: three roles |
| D call path | `rebuild/callpath` | task 13c (R13B-1 to R13B-9, D-024) with F1; then task 15 (W2-1 to W2-4, D-027) | three roles: test author, implementer, security reviewer |

Safety rules in every brief (from the two incidents of 2026-11-16): work only inside the lane's
worktree; scratch work is real copies outside any checkout, never symlinks; destructive commands
use absolute paths and a guarded `cd`; no `rm -rf` on a relative path; no git state change by an
agent; no `.env*` file opened; no credential read, created or typed; no network call to a model
provider.

## Log

