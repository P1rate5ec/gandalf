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

Typecheck, lint, tests green; demo mode and main flows still work.

## Approval

No push or merge; Bobby decides integration.

## Failure Behavior

Red gate: check disk, services and the baseline before blaming the diff; report blockers as blockers.
