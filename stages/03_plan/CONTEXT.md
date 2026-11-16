# Stage: 03_plan

## Objective

Turn the spec into a task checklist ordered by dependency, ending in verify-and-record.

## Inputs

Approved spec; `docs/plan_errata.md`; `knowledge/gotchas.md` (not created yet; it exists after the first entry).

## Process

1. Write `docs/superpowers/plans/YYYY-MM-DD-<slug>.md` as `[ ]` tasks, each with files and the test that proves it.
2. Mark which tasks need a separate security reviewer.
3. Last task: update limitations, decisions and session evidence.

## Outputs

Plan file with sequencing; reviewer findings.

## Verify

Independent plan review finds no sequencing blocker; every task maps to a criterion.

## Approval

Per-slice approval recorded in the stage output, or a standing approval in the project's own instruction file naming the exact commands and scope.

## Failure Behavior

A blocker returns the plan to rewrite; late scope goes to errata, not into tasks silently.
