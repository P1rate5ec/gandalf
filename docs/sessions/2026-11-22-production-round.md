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
