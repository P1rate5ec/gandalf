# Session 2026-11-21: wave 3 (policy) re-anchored and started

Coordinator session on `k1/kernel` (the main session plans, dispatches, rules and commits; it
writes no code).

## Bearings

- Git: `k1/kernel` at `1f89b89`, clean, equal to `origin/k1/kernel`.
- Last recorded gate (`docs/status/gate_runs.jsonl`): commit `333c1c6`, passed, complete: 469
  files, 7,937 tests passed and 1 skipped, 65 fixtures, 353 commits scanned with no leaks, audit
  passed, 26 files and 111 PostgreSQL proofs. `1f89b89` is the gate line itself.
- The inspection UI lane (`rebuild/ui`) is merged as `333c1c6`, gated and pushed. Its own session
  log (`2026-11-17-inspection-ui-redesign.md`) stops before the merge; this line records it.
- The PostgreSQL 17 test cluster under `var/pg17` (port 54329) is running. The computer is on
  mains; load about 1.7.
- Read: the rulebook, the hand-over (generated 2026-11-12, stale), `CONTEXT.md`, the resume
  prompt, the council's answer, the K1 index, the wave 3 draft plan's scope and design choices.
  No daily note for today.

## Bobby's word for this session (2026-11-21, in chat)

- "for this run id like you to run all agents and subagents on fable ... only for this run dont
  make it a hard rule". So every agent of this session runs on `fable`, in place of opus and
  sonnet (D-028 and global rule 4 stand again after this session). Not saved as a memory.
- "continue gandalf where you got stopped ... be a perfectionist ... maintain this repo for the
  long run ... the best voice assistant/top employee of the company".

## Plan

1. Wave 3 is next in the council's order (step 7): the draft plan
   `docs/superpowers/plans/2026-11-15-k1-w3-policy.md` was anchored at `cd00519`, before the wave 2
   lanes. It is re-anchored against `1f89b89` in the lane `var/wt/w3` (branch `w3/policy`), read
   by a second agent that wrote none of it, then built task by task under three roles (authority
   and personal data).
2. In parallel, a read-only survey of what the council's steps 8 to 10 and the follow-up engine's
   queue and sender (E-21 to E-27) have in code and in specification, and which of them can be
   built beside wave 3 without touching its files.
3. Loop check (principle 17): an executable check exists (`pnpm check`, `pnpm sim:all`,
   `pnpm test:pg`), units are the plan's tasks, rollback is a lane, more than four rounds are
   ahead: the loop is the index's `## Loop` contract with the rules of D-058, D-063 and D-069.

## Log

- Lane `var/wt/w3` created on branch `w3/policy` from `1f89b89`.
- Dispatched (both `fable`, in the background): a planner that re-anchors the wave 3 draft in
  the lane and recommends, task by task, build now or defer (it writes only the plan file, no
  code, no git change); a read-only survey of steps 8 to 10, E-21 to E-27, the evaluation
  harness's first-run command and the registered sweep list.
