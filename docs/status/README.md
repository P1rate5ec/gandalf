# docs/status

`gate_runs.jsonl` is an append-only record of local gate runs, one compact JSON object per
line. It is written by `pnpm ci:local --record` and never by hand. Do not edit or remove lines.

## Reading a line

- `date` (UTC) and `commit`: when and at which commit the run started.
- `args`: the flags it ran with. `--record` cannot be combined with `--job`, so a line is
  always about the whole workflow; `--no-pg` and `--no-audit` can be recorded.
- `complete`: `true` only when every job of the workflow ran and passed.
- `verdict`: `passed` only when `complete` is true. Otherwise `failed` (a command failed),
  `blocked` (a precondition was missing: gitleaks not installed, no PostgreSQL in
  `PG_TEST_ADMIN_URL`, no network for the audit), or `incomplete` (nothing failed or was
  blocked, but a job was skipped by a flag). Only `passed` means the gate was green.
- `jobs`: each job's verdict (`passed`, `failed`, `blocked`, `skipped`), the reason when it
  did not pass, and the counts its commands printed (test files and tests, fixtures, commits
  scanned, vulnerabilities).

## What a line proves

Only what its commands observed on the computer that ran them, at that commit. It is not a
hosted CI run: no fresh runner, no service containers, no dependency reinstall. A line is
written only when the working tree was clean before and after the run and the commit did not
change.

The full record of each run, dirty runs included, is `var/ci/<commit>.json` with its log
(git-ignored, local only); a run that was not clean throughout is `var/ci/<commit>-dirty.json`.
