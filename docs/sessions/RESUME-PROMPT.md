# Resume prompt (rewritten 2026-11-24 evening; paste this to start the next session)

Continue the Nick AI OS build (repo `gandalf`) as coordinator: you plan, dispatch, rule and commit;
you write no code yourself. Read, in order: `CLAUDE.md`, `CONTEXT.md` (phase table), the newest
session logs in `docs/sessions/2026-11-24-*.md` (start with `2026-11-24-test-day.md` and
`2026-11-24-finish-features.md`), the last section of `docs/limitations.md`, the tail of
`knowledge/decisions.md` (D-085 to D-097) and `~/Documents/wiki/agent_os/handoff.md`.

## What the product is now (2026-11-24, all in simulation)

An AI receptionist for a construction company that also resells products: the brain (text, typed
tools, read-back before anything is saved), a test phone with local speech, a phone-line transport
and message senders (off by default), an owner assistant that can drive the Mac after one spoken yes
per task, a follow-up engine (30 functions, all off, simulated outbox), a resale desk, a back office
(price book, estimates, invoices, suppliers, job photos), a public website with chat and booking,
and an inspection UI. **Layer: implemented and tested in simulation.** Never a real model, call,
message, microphone, browser walk, real click or deployed database. The client's facts are unknown;
the test drive uses a fictional business (`testdrive/business.yaml`).

## Branches and worktrees (git-ignored `var/wt/`)

| Branch | Where | State |
|---|---|---|
| `lane/f-final` | `var/wt/f-verify` | The merged lanes plus fixa, fixb and turns (`a3f4ca3`). The tree to test and gate |
| `lane/f-merge` | `var/wt/f-merge` | The seven lanes merged, before the fixes (`f59397d`); pushed to origin earlier |
| `lane/f-fixc` | `var/wt/f-fixc` | NOT merged (`89b7268`): spoken approvals in words, site limits as configuration, withdrawn drafts, a taken port named. No log yet |
| `lane/f-docs` | `var/wt/f-docs` | This documents lane |
| `k1/kernel` | main checkout | `e049ce2`; `main` is `67166de`; neither has the lanes |
| `lane/f-turns`, `-carrier`, `-website`, `-office`, `-resale`, `-ownerside`, `-int`, `-fixa`, `-fixb` | `var/wt/f-<name>` | Merged; can be removed when Bobby agrees |
| `w3/policy`, `lane/speech`, `lane/claim` | `var/wt/w3`, `speech`, `claim` | Old K1 lanes, not merged, not reconciled with D-081 and D-085 |

## How to run the test drive

`pnpm admin:set-login` once (Bobby), then `pnpm testdrive` in Bobby's own terminal (it asks for the
model key, hidden; `--fresh` resets its database, `--no-voice`, `--no-open`). The full guide is
`docs/runbooks/test_day.md`. An agent never reads the key and never creates a login (invariants 6, 12).

## Only Bobby can

Paste the model key; run `pnpm admin:set-login`; grant macOS Accessibility; create the third database
role (`docs/database_roles.md`) and run `pnpm db:grant-runtime` on any real server; open accounts, buy
a number, make a public address (`docs/runbooks/carrier.md`); say yes to any push, merge to `main`,
deploy, real call or real message (invariant 8: the standing push word is not a standing approval
for a new push); answer Q-51 to Q-62 and the older open ones; revoke the key he once pasted in chat;
read every decision marked FOR BOBBY TO CHECK.

## The open list, in order

1. Run the gate on `lane/f-final`, alone, main tree clean: `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm ci:local --record`. Also `pnpm test:pg` (the runtime-role change of lane ownerside and fixb is unproven on a server). Read `docs/status/gate_runs.jsonl` first: its last line is `bb9afd1`.
2. Bobby's real testing (`docs/runbooks/test_day.md`); his notes become tests, RED first.
3. Lane `fixc`: write its log, review it, merge it into `lane/f-final`, add its FL rows and D-098 (places are marked).
4. Review what the independent review did not read (list in `docs/limitations.md`, last table) and a security review of the owner agent and the Mac driver (opus, an actor that wrote none of it).
5. Bring the automation registry's `status` fields up to date with the engine (`run/runnable.ts` has 26 triggers).
6. Open FL rows of `docs/limitations.md`, highest risk first (FL-60 append-only tables, FL-73 role grants, FL-74 admin writes without `Sec-Fetch-Site`).
7. K1 waves 3 to 5 and acceptance; reconcile `w3/policy` and `lane/speech` with D-081 and D-085.
8. Weekly review (2026-W46 was due; check the handoff).

## Process rules

- D-032: proof first. A failing test (RED) before the code; implemented, deployed and verified are different claims.
- The lighter loop (by risk): three roles (test author, a different implementer, a security reviewer) only for authority, money, personal data and safety; two roles or one elsewhere; at most two fix rounds.
- Speedrun ruling (Bobby, 2026-11-24, `docs/council/2026-11-24-speedrun/README.md`): working features first, hardening after. It lifted process weight only. The hard gates stay: nothing leaves this machine, no logins by agents, no secrets, money in `src/domain/pricing/`, two worlds apart.
- Every `Agent` call names a model: opus writes all code and tests and does every security review; sonnet for gates, docs and mechanical work. No agent runs tests beside a gate (the gate runs alone; lanes ran at load 100 to 150 and timing tests failed on load alone, D-069).
- Agents work only in their own worktree, make no git state change beyond their own commits, never open `.env*`, never use bare `git stash`. The coordinator commits with explicit paths, messages ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Keep a session log current; finish with the wiki log entry and `python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.

## The gate

`pnpm check` (biome, tsc, import boundaries, vitest) in a lane; the recorded one is the command in item 1.

**Final gate result of 2026-11-24: <!-- PLACE FOR THE GATE RESULT: commit, date, test files, tests, fixtures, commits scanned, PostgreSQL files and proofs, verdict, copied from docs/status/gate_runs.jsonl; "not run" until it is. -->not run.**
