# Resume prompt (rewritten 2026-11-25 00:15; Bobby types "resume" to start the next session)

Continue the Nick AI OS build (repo `gandalf`) as coordinator: you plan, dispatch, rule and commit;
you write no code yourself. Read, in order: `CLAUDE.md`, `CONTEXT.md` (phase table), the newest
session logs in `docs/sessions/2026-11-24-*.md` (start with `2026-11-24-test-day.md` and
`2026-11-24-finish-features.md`), the last section of `docs/limitations.md`, the tail of
`knowledge/decisions.md` (D-085 to D-098) and `~/Documents/wiki/agent_os/handoff.md`.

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
| `lane/f-final` | `var/wt/f-verify` | EVERYTHING: all lanes, fixa to fixd, docs. The tree to test and gate. On origin |
| `lane/f-docs` | `var/wt/f-docs` | Documents on top of it (this file) |
| `rebuild/ui` | `var/wt/ui` | Kept only because a web server (port 4317, since 17 Nov, not started by us) runs from it; ask Bobby, then remove |
| `k1/kernel` | main checkout | see "Where GitHub stands" |

31 other worktrees were removed on 2026-11-25 on Bobby's word, after checking that each was clean and its commit was on
origin. Every branch remains, local and on origin, `w3/policy` and `lane/speech` (not merged) included.
Once their work is merged, `f-verify` and `f-docs` can go too.

## Where GitHub stands

`origin/lane/f-final` = `2e57c2c` plus document commits, pushed 2026-11-25 00:10 on Bobby's word ("pause push and merge safely to
GitHub"), gitleaks clean. `origin/main` and `origin/k1/kernel` = `67166de`: NOT merged, because the suite had not
passed and the card fix is an unreviewed `wip:` commit. Local `k1/kernel` (main checkout) was fast-forwarded to the
combined work so that this file is there. Bobby's "merge safely" was for that session: ask him again before `main`.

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

1. **Card gaps (invariant 6), lane fixd `5200b51`, a `wip:` commit.** Root cause of the failing card evaluation: the checker read digit WORDS of the system prompt ("one") as card digits; the caller's digits never reached the model there. Found on the way and fixed, NOT independently reviewed: parts of a keyed card left in later requests and rows, a one-digit start, the other-language number, the carrier spool. It also changes the evaluation harness (`reply_mentions_any`): review that change. Open: before a card completes the model sees up to 12 or more digits already given (older than this work; L-14 says 8 and is wrong; a Bobby decision, D-082); card digits the model puts in a proposed phone number are not withdrawn (untested).
2. **Independent re-check of fixa, fixb, fixc, fixd** against `stages/07_review/output/2026-11-24-finish-lanes-review.md` (opus, wrote none of it). fixc items 5, 6 and 7c were never seen failing first. Merge rulings to check: `src/http/site/routes_visit.ts` (count before lookup, `proved` exempt from the limit), `src/services/booking.ts` (written bookings use `reachableContactOfCall`, calls use `getReachableContactForCall`).
3. Failures of the whole suite, listed under "Suite result" below; then `pnpm sim:all`, `pnpm test:pg` (the runtime role changed; last full run 123 of 124 on fixb, that one fixed and its file re-run), then the recorded gate, alone, clean tree: `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm ci:local --record` (last record `bb9afd1`).
4. Boot the test drive again on the declared stand-in (last driven at `b0b0509`, before the fixes).
5. Bobby's real testing (`docs/runbooks/test_day.md`); his notes become tests, RED first.
6. Review what the independent review did not read (last table of `docs/limitations.md`), and a security review of the owner agent and the Mac driver.
7. The automation registry's `status` fields; open FL rows, highest risk first (FL-60, FL-73, FL-74); L-14's text.
8. K1 waves 3 to 5 and acceptance; `w3/policy` and `lane/speech` against D-081 and D-085.
9. Weekly review (2026-W46 was due; check the handoff).

## Suite result

Running on `2e57c2c` in `var/wt/f-verify` when this was written; no result seen. If nothing below this line says
otherwise, run it again: `node_modules/.bin/vitest run --maxWorkers=8` in a clean tree, alone.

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
