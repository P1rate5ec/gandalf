# Stage: 09_record

## Objective

Leave the next session an accurate state and update the wiki.

## Inputs

Session file `docs/sessions/YYYY-MM-DD-<topic>.md` (opened at session start); verdicts; decisions.

## Process

1. Finish the session log: objective, completed, artifacts, verification, push status, blockers, next steps.
2. Update the dated status record (`docs/limitations.md` or README table) and `knowledge/decisions.md`.
3. Update the wiki project page (status by layer, `## Lessons learned`) and append the wiki log entry `## YYYY-MM-DD - Title`.
4. Write the handoff as claims to re-derive, not facts.

## Outputs

Session log, limitations and decisions updates, wiki page and log entry, handoff.

## Verify

Push-status line is true; wiki page status matches the repo; no secrets, hostnames or personal data in the wiki.

## Approval

None beyond the wiki duty; do not edit the methods folder.

## Failure Behavior

If the wiki page and repo disagree, write 'unknown' and say which was read.
