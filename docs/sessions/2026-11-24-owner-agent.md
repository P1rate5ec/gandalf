# 2026-11-24 Owner agent (worktree lane)

Task: build the owner agent, running (loop, owner tools, computer ports, approvals in code, Assistant
page, terminal command). Bobby's word in chat on 2026-11-24; D-016, D-080.

- Read: CLAUDE.md invariants, D-016, D-080 to D-084, the owner tool server specification, approvals,
  computer use, admin, registries, LLM port, import-boundary rules.
- Plan: pure rules in `src/domain/owner_agent`; records in migration 0010; enforcement in
  `OwnerToolRegistry` (a gated tool runs only after it claims an approved row, byte for byte);
  drivers in `src/adapters/computer`; loop in `src/owner`; page in `src/http/admin`.

## What was built (branch worktree-agent-a379953ec6c3c02fb)

| Commit | What |
|---|---|
| 4c7bf62 | slice 1: orchestrator, specialists, ask_owner, approvals, event stream, restart, migration 0010 |
| 20f0e54 | slice 2: workspace, macOS sandboxed shell, skills, compaction, spoken approvals |
| cd30525 | slice 3: owner server and voice page, Sonnet and Haiku, browser driver |
| later | package pin, retention of the agent's record, terminal `pnpm owner` |

## Settings of `pnpm owner:server` (names only)

| Name | Meaning |
|---|---|
| OWNER_API_TOKEN | required, 32 characters or more, made per run by the starter; must differ from BRAIN_API_TOKEN |
| OWNER_DATABASE_URL | required; the owner connection; the schema must already be migrated |
| OWNER_PORT | default 4320, always 127.0.0.1 |
| ANTHROPIC_API_KEY | without it the server starts and says the assistant is off (`/readyz` 503) |
| OWNER_AGENT_MODEL, OWNER_AGENT_CHEAP_MODEL | default claude-sonnet-5-5 and claude-haiku-5-5 |
| OWNER_AGENT_LLM_TIMEOUT_MS | default 120000 |
| OWNER_BUSINESS_CONFIG | business file; default config/business |
| VOICEBOX_PORT | the local voice box; unset is typing only |
| OWNER_AGENT_WORKSPACE | default var/owner_workspace |
| OWNER_AGENT_SHELL | `sandbox` turns commands on |
| OWNER_AGENT_BROWSER | `chrome` turns the real browser on; unset is the simulated screen |
| OWNER_AGENT_SKILLS_DIR, OWNER_AGENT_SKILL_SEARCH | a local skills folder; `github` allows asking to search online |

`/healthz` is up, `/readyz` is database and model present. The page takes the token from the
address's fragment: `http://127.0.0.1:4320/#token=<token>`.

## Not proven

A live model, a real microphone, the voice box, real Chrome, real GitHub, the browser page in a
real browser. The page's script was run against a fake browser; the server was started for real
on a throwaway PostgreSQL without a key.

## Not done

The Assistant page inside the inspection UI, the container driver, an owner database role (the
public brain's role can still write these tables), a login for the owner server beyond its token.
