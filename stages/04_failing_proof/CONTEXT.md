# Stage: 04_failing_proof

## Objective

Prove each defect or criterion with a test that fails for the stated reason.

## Inputs

Plan task; spec criterion; the code path under test.

## Process

1. Write the test; run it; record the RED output.
2. Confirm it fails for the expected reason (pin the clock if time matters).
3. Add negative controls that pass before and after; add a seam test across the real boundary for any cross-module flow.

## Outputs

Failing tests plus recorded RED output.

## Verify

A test that passed on first run is explained or discarded.

## Approval

Spike exemptions need Bobby each time.

## Failure Behavior

If the suite cannot run here, write 'not run' and do not imply a regression check.
