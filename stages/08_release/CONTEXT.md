# Stage: 08_release

## Objective

Deploy by numbered runbook and prove it live as a stranger.

## Inputs

Reviewed commit sha; runbook; host decision; secrets placed where the app reads them.

## Process

1. Bobby approves each deploy, store submit, remote DB push and secrets write, unless the project's own instruction file grants standing approval naming the exact commands and scope (APP-006); credentials needing his login are reported as blockers.
2. Stage with `git archive` of the reviewed commit; follow the numbered runbook.
3. Run the kit's read-only verifier where one exists, and `curl` with and without credentials.
4. Walk the public path in a real browser against the production build; both mobile platforms for mobile apps.

## Outputs

Verifier output, revision deployed, runbook step reached, live-check notes.

## Verify

Verifier and live walk pass; status stated by layer.

## Approval

Bobby approves every step that publishes, spends, deploys or sets live keys, except commands and scope that the project's own instruction file names as standing-approved (APP-006).

## Failure Behavior

Stop and report the failure to Bobby; roll back only as a step he approves; record the failure in `knowledge/gotchas.md`; never claim deployed without a host observation.
