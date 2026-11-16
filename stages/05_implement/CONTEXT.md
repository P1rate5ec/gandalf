# Stage: 05_implement

## Objective

Make the failing proof pass in small commits.

## Inputs

Failing tests; plan task; `CLAUDE.md` invariants.

## Process

1. One focused commit per chunk, explicit files staged, never `git add .`.
2. Dispatch every subagent with an explicit model; the implementer of a task is never its verifier.
3. Run typecheck, lint and relevant tests before each commit; check the environment and a baseline when a gate is red.

## Outputs

Commits; implementer manifest (a claim under test, not evidence).

## Verify

Typecheck, lint, tests green; `pnpm sim:all` still passes.

## Approval

No push or merge; Bobby decides integration.

## Loop

The loop contract for the K1 waves is the `## Loop` section of `docs/superpowers/plans/2026-11-13-k1-kernel-index.md` (unit, check, round, stops enforced by the coordinator, rollback, human gates). Work outside a wave is a single pass.

## Failure Behavior

Red gate: check disk, services and the baseline before blaming the diff; report blockers as blockers.
