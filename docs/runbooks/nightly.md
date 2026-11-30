# Nightly jobs

`pnpm nightly <gate|evals> [--max-load-per-cpu <n>]` (default limit 1.5).

## Jobs

- `gate`: runs `pnpm ci:local` (the full local CI) under `lockf -k -t 7200 /tmp/agent-team-gate.lock`,
  the shared machine gate lock, waiting at most two hours for it (a timeout exits non-zero and says so).
  It never writes a tracked file: each result is one JSON line in `var/nightly/gate_runs.jsonl`
  (ignored by git), so the checkout stays clean night after night.
- `evals`: runs `pnpm eval:callers --live --max-usd <budget> --repeats 5` under the same lock.

## Load guard

Both jobs read the one-minute load average divided by the cpu count. Above the limit
(or if the load cannot be measured) the job prints the reason and exits 3 without running.

## evals spends real money

It needs Bobby's model key in the environment and his chosen `NIGHTLY_EVAL_MAX_USD`
(a positive decimal, at most 10; anything else exits 3). The `evals` job has never been run.

## Scheduling (Bobby only)

No agent installs the schedule. To schedule the gate job yourself: copy
`scripts/launchd/gandalf-nightly.plist.example` to `~/Library/LaunchAgents/local.gandalf.nightly-gate.plist`,
replace `/PATH/TO/gandalf` in the WorkingDirectory and log paths (create `var/nightly/`),
then run `launchctl load ~/Library/LaunchAgents/local.gandalf.nightly-gate.plist`.
The plist holds no secrets and no environment variables. launchd starts jobs with a minimal PATH, so
`/usr/bin/env pnpm` may not find pnpm: add an `EnvironmentVariables` PATH entry that includes the folder
`which pnpm` prints.
