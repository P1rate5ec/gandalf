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

## The owner's Mac, and one yes per task (same day)

His words: "i want it to control my computer" and "one spoken yes per task sending spending and
deleting needs asking".

- `native/mac_computer` (Swift, built by `pnpm mac:build` into `var/bin/`) reads the Accessibility
  tree and acts; `src/adapters/computer/mac_driver.ts` starts it per step with an empty
  environment. On this machine it was compiled and only `status` was run (not trusted, no prompt).
- `OWNER_AGENT_COMPUTER=mac` turns it on; the test drive passes the setting through and leaves it
  off when it is not set. The file `var/owner_computer_off` is the kill switch while it exists.
- Refused whatever was approved: password fields, password and permission windows, settings and
  password apps, our own pages and the owner terminal, captchas, a changed screen or element, card
  digits, secret paths, files that run when opened.
- One `computer_task` approval per task: his own words for the task, 15 minutes. It lives in the
  registry's memory: gone at the end of the task, stop, kill switch, expiry, 200 acts, restart.
  30 acts a minute. Each act under it is audited with its id before it runs.
- `src/domain/computer_use/act_judge.ts` reads the element and window again at the moment of the
  act; only what is known to be plain runs, the rest asks for that exact act.
- Red: the judge's tests failed without the module. The grant's first red run was not valid (the
  test asked for a tool that is not offered without a shell, so it failed before reaching the
  grant). Fixed, then each rule was broken on purpose in the finished code and its tests failed:
  judge always plain (6 tests), no grant needed (1), expiry ignored (1), any task's grant (1),
  ending does nothing (2), an old yes found after a restart (1). Unbroken: 17 of 17.
- The helper's own last-moment checks (Swift) have no automated test: they need a real screen.

### How the judge can be fooled (the weak point)

1. It reads labels. A page or app that calls its Send button "Details" is believed.
2. A language it has no words for, in Latin letters (Turkish, Polish, Swedish), reads as plain.
3. Words nobody listed ("Settle up", "Dispatch", "Nuke it") read as plain.
4. A plain-looking click or tab can have an effect: save on change, a one-click toggle, a row that
   opens and marks as read, an app that sends while you type.
5. Between the last look and the event there is a small gap; in Chrome there is no second look.
6. Typed text goes where the focus is: words typed into a web page reach that page as they are typed.
7. An opened address reaches its server; a short one (under 160 characters) can carry a little data.
8. Text on a screen can talk the model into acts; inside a grant only the judge stands between.
9. Opening an app is plain: what it does when it starts is not judged.

Deliberately strict, so it will ask often: OK/Yes/Next/Save, icon-only buttons, unnamed fields,
Return outside a search box in a page or a document, paste, most shortcuts, VS Code-like editors.
A task may ask at most 20 times in all (the existing cap); after that acts are refused.
