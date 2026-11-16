# Stage: 08_release

## Objective

Deploy by numbered runbook and prove it live as a stranger.

## Inputs

Reviewed commit sha; runbook; host decision; secrets placed where the app reads them.

## Process

1. Bobby approves each deploy, remote DB push and secrets write (`CLAUDE.md` invariant 8: there is no standing approval); credentials needing his login are reported as blockers.
2. Stage with `git archive` of the reviewed commit; follow the numbered runbook.
3. Run any read-only verifier the runbook names, and `curl` with and without credentials.
4. Walk the public path in a real browser against the production build.

## Outputs

Verifier output, revision deployed, runbook step reached, live-check notes.

## Verify

Verifier and live walk pass; status stated by layer.

## Approval

Bobby approves every step that publishes, spends, deploys or sets live keys; there is no standing approval (`CLAUDE.md` invariant 8).

## Failure Behavior

Stop and report the failure to Bobby; roll back only as a step he approves; record the failure in `knowledge/gotchas.md` (not created yet; it exists after the first entry); never claim deployed without a host observation.
