# Session 2026-11-22: production round

Bobby gave the go-ahead to continue from the 2026-11-21 pause and to take the
repository toward production. This session does not merge to `main`. The branch
is `cursor/production-round-a32f`.

## What landed

- Public list, move, and cancel no longer treat caller ID as authority (D-081).
- Card digits are joined across the call, including glued digit words (D-082).
- Production refuses to migrate on startup. A successful admin scrypt check is
  cached for 60 seconds. Failures are not cached (D-083).
- OpenAI-compatible local models and an ElevenLabs adapter, with the reply
  judge defaulting to Haiku (D-084).
- A custom computer-use desk. Hermes Agent was evaluated and not installed
  (D-080).
- The inspection overview uses the dark violet dashboard language, with a call
  heatmap and a desk for approvals.
- `Dockerfile`, `docs/runbooks/production.md`, `docs/LOCAL_MODELS.md`, and a
  current `.env.example`.

## Not done

A real call, a live model run, a proven restore, and merging `w3/policy` or
`lane/speech`. Those lanes were inspected. Speech still has open High findings.
The policy lane is a larger identity change than the call-path rule landed here.

## 2026-11-23: committed, merged to main, gated

The round sat uncommitted until this session. Reviewed and verified
(typecheck, lint, import boundaries, the full suite: 544 files, 9,877 tests),
committed as `4017ed5` on `cursor/production-round-a32f`, and merged into
`main` on Bobby's word ("push and merge to main"). The recorded gate first ran
BLOCKED, not failed: the machine had been rebooted and neither gitleaks nor a
PostgreSQL server existed on it. gitleaks 8.16.0 was installed from Ubuntu
noble, and PostgreSQL 17.12 from apt.postgresql.org, with the throwaway
cluster re-created per the 2026-11-15 recipe (`initdb -D var/pg17
--auth=trust`, on `(throwaway local server; address not recorded, D-114)`, test data only). The re-run is recorded
in `docs/status/gate_runs.jsonl`. Push to GitHub is still waiting on a fresh
token: the one in the remote URL expired 2026-11-22 23:59 UTC and the `gh`
token is invalid; agents do not touch credentials, so Bobby refreshes it.
