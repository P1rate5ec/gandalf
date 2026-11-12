# Stage: 06_verify

## Objective

Judge the work against the original acceptance criteria by executing them.

## Inputs

Spec criteria; git diff for the branch; manifest as claims only. The plan is deliberately not an input.

## Process

1. Confirm the verifier did not implement; else BLOCKED.
2. Record branch and head commit; mismatch with the manifest is BLOCKED.
3. Run the gates and each criterion; PASS / FAIL / BLOCKED with command and exit code; mobile needs both platforms.
4. Re-check the verifier's own findings before applying them.

## Outputs

Verdict file under `output/`.

## Verify

Every criterion has an executed method; assume failure until evidence proves otherwise.

## Approval

A PASS does not authorize merge, push or deploy.

## Failure Behavior

FAIL returns to 05_implement; a criterion's text changes only through a documented supersession recorded before re-verification.
