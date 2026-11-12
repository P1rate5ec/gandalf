# Stage: 01_discovery

## Objective

Lock the open product decisions and re-derive every inherited claim before any build work.

## Inputs

Rulebook (read in full this session); `CLAUDE.md`; latest `docs/sessions/*.md`; `knowledge/decisions.md`; any handoff or pasted summary (treated as unverified).

## Process

1. Read the rulebook with the Read tool.
2. Re-derive each inherited claim (git state, test run, check in the named place) and log the command.
3. Interview Bobby on open decisions; record each with the rejected option; keep recommendation and override side by side with mitigation and cost.
4. Number open legal or policy questions Q-xx for Bobby or counsel.

## Outputs

Dated decision record in `docs/decisions/`; list of re-derived claims; Q-xx list.

## Verify

Every open decision has an answer or an owner; no inherited claim remains unverified.

## Approval

Bobby answers the interview; he alone resolves Q-xx items.

## Failure Behavior

Stop and report the gap to Bobby; never explain a missing source away or build on it.
