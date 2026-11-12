# Stage: 02_spec

## Objective

Write the dated spec with numbered acceptance criteria that a verifier can execute.

## Inputs

Decision record; PRD or kickoff docs; `references/` (tokens, voice, security controls, money model).

## Process

1. Write `docs/superpowers/specs/YYYY-MM-DD-<slug>.md` with criteria R1..Rn, each with its verification method.
2. Name which money, risk and authority decisions live in the single server-side module.
3. Have an independent reviewer (not the author) read the spec.

## Outputs

Spec file; reviewer findings and fixes.

## Verify

Reviewer passes; each criterion names the command or script that proves it.

## Approval

Bobby approves scope and any change to money, fees or refund limits.

## Failure Behavior

Reviewer FAIL returns to the author; criteria are never loosened to pass.
