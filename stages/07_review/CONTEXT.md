# Stage: 07_review

## Objective

Security and quality review before merge.

## Inputs

Diff; `docs/threat_model.md` (security controls); audit defects list; dependency audit output.

## Process

1. Separate security reviewer (not the author of the change) for anything touching auth, database grants, payments, money, location, PII or secrets.
2. Run `pnpm audit --prod` and the secret scan.
3. Grep for hard-coded credentials in deploy scripts and secrets or tokens in logs.

## Outputs

Review report with Critical / High / Medium / Low findings.

## Verify

Findings recorded by severity; each fixed defect has a regression test.

## Approval

Bobby decides merge; Lows go to the next task that owns the file.

## Failure Behavior

Report every open Critical or High finding to Bobby, who decides merge.
