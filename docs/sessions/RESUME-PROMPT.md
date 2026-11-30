# Resume prompt (updated 2026-11-29; Bobby types "resume" to start the next session)

Continue the Nick AI OS build (repo `gandalf`) as coordinator: you plan, dispatch, rule and commit;
you write no code yourself. Read, in order: `CLAUDE.md`, `CONTEXT.md`, `docs/sessions/2026-11-25-competitor-round-and-ui.md`
(the whole day), the plan `docs/superpowers/plans/2026-11-25-competitor-gap-and-ui-plan.md` (approved, D-100), the wave 1
design `docs/superpowers/specs/2026-11-25-wave1-owner-workplace-design.md` (approved, D-103), the tail of `knowledge/decisions.md`
(D-099 to D-107), the newest sections of `docs/limitations.md`, `docs/decisions/open_questions.md` Q-63 to Q-67, and
`~/Documents/wiki/agent_os/handoff.md`.

**Read first: `docs/sessions/2026-11-29-progress-report.md`** (what is done, what waits for Bobby, what is next).

## Standing instructions from Bobby (2026-11-29)

- "From now you can keep pushing and merging to my github": push lanes and merge into `main` as work passes its review,
  each after a gitleaks scan; no force push. Deploys, real calls or messages, paid accounts and credentials still need his word.
- Keep the local repository in step with GitHub (fast-forward local branches that are behind), and keep
  `~/Documents/wiki/git/gandalf/` (`README.md`, `branches.md`, `log.md`; only this project writes there) current after every push or merge, then run
  `python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.
- The wiki holds a mirror of this repository: `~/Documents/wiki/git/gandalf/gandalf.git`, remote `wiki` (Bobby: "yes copy gandalf to
  wiki", 2026-11-29; wiki decision 0007). After every push or merge to GitHub, push the same branches to `wiki`
  (`git push wiki <branch>`; for all: each `refs/remotes/origin/<b>:refs/heads/<b>`), check the tips match, update
  `git/gandalf/log.md`, then run the wiki sync. Only what is already on GitHub goes there.
- Bobby wants one fresh session per repository; this one covers gandalf only.
- His "yes sync up and keep going" (2026-11-29) is not read as "yes to all": D10, D11, Q-65 to Q-67 stay open until he answers.

## Where things stand (2026-11-25 17:45; all in simulation)

- `main` on GitHub = `lane/w1-int`, merged on Bobby's word ("ok pause and push and merge to github", 2026-11-25). It holds the
  fix lanes (card, rest, fixe), the competitor research, the plans and designs, UI-02 (the new look: six places, phone bar,
  owner's words, dates like "Today, 11:47") and F-02 (the clock, `pnpm clock`, migration 0018). Each was reviewed independently
  (reports in `stages/07_review/output/2026-11-25-*.md`; verdicts "merge").
- **The recorded gate has NOT passed on it.** Three recorded runs (`c766d36`, `4d5796a`, `a1188c8`) failed only on the gate job's
  30 minute limit; secrets, audit and PostgreSQL (153 of 153) passed. A whole-suite run without the limit on `4d5796a`: 12,668
  passed, 4 failed on time limits (all pass alone). A second one on `522c365` was stopped part way at the pause; its 15 failed files,
  run alone, 310 of 310 passed. D1 (merge only after a recorded pass) was set aside by Bobby's word for this merge only.
- Lanes paused part way, on origin as `wip:` commits, NOT reviewed, tests not all green:
  - `lane/w1-f04` (`var/wt/w1-f04`): form protection (Origin check) and F-04, the approvals queue. Tests by the test author done;
    implementer had done tasks 1, 2, 5 and part of 3, 4, 6, 7. Owed: one test for "withdrawn because the visit changed".
  - `lane/w1-f01` (`var/wt/w1-f01`): F-01, the call note (migration 0019). Tests done; implementer had tasks 1 to 8 partly green.
  Resume each with a NEW implementer (opus) on its branch, then the security review (opus, fresh), as in its plan.
- Not started: F-03a (`docs/superpowers/plans/2026-11-25-wave1-f03a-tasks-leads-plan.md`), UI-03 Home, F-03b contacts (own design).

## Waiting for Bobby

1. **D10** digits (D9/D-101): A, a small lane now (complete phone not mixed with other digits; screen inbound texts, FL-98) and the
   full design `docs/superpowers/specs/2026-11-25-digit-withholding-design.md` before any live call (recommended); or B, all now.
2. **D11** the gate's 30 minute limit: A, raise it to 90 (recommended); or B, wait for a quiet machine.
3. **Q-65** (closed urgent items stay closed; recommended yes), **Q-66** (lift an unreadable STOP by hand; yes), **Q-67** (old
   "Estimate sent today" button: keep until estimates are used for real). Q-63, Q-64 before any first real send.
4. The approvals button words differ from the design: "Approve" with "Sending: on. This may go out." (the worker cannot know a
   message's own switch).
5. Machine: the shared PostgreSQL on 54329 hangs (its postmaster waits opening a file in `var/pg17`); lanes used a throwaway one on
   54331 in the session scratchpad, stopped at the pause. Other projects' builds keep the load at 30 to 150.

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

1. Bobby's answers above. Then a recorded gate on `main`'s tip (D11), alone, clean tree:
   `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:<port>/postgres" pnpm ci:local --record`.
2. Finish `lane/w1-f04` and `lane/w1-f01` (new implementers, then security review), then F-03a, UI-03, F-03b, in the design's order.
3. D10's lane (FL-98 first: inbound text bodies are stored unscreened).
4. Boot the test drive; Bobby's real testing (`docs/runbooks/test_day.md`; `pnpm admin:set-login`, `pnpm testdrive`).
5. Wave 2 only after his real-model test drive (D1). iPhone app looked at again after two weeks on his phone (D7).
6. Older open items: FL rows by risk, the automation registry's statuses, review of what the independent review did not read,
   weekly review (2026-W46 was due), remove `var/wt/f-sec` and the scratch Astryx clone.

## Process rules

- D-032: proof first. A failing test (RED) before the code; implemented, deployed and verified are different claims.
- The lighter loop (by risk): three roles (test author, a different implementer, a security reviewer) only for authority, money, personal data and safety; two roles or one elsewhere; at most two fix rounds.
- Speedrun ruling (Bobby, 2026-11-24, `docs/council/2026-11-24-speedrun/README.md`): working features first, hardening after. It lifted process weight only. The hard gates stay: nothing leaves this machine, no logins by agents, no secrets, money in `src/domain/pricing/`, two worlds apart.
- Every `Agent` call names a model: opus writes all code and tests and does every security review; sonnet for gates, docs and mechanical work. No agent runs tests beside a gate (the gate runs alone; lanes ran at load 100 to 150 and timing tests failed on load alone, D-069).
- Agents work only in their own worktree, make no git state change beyond their own commits, never open `.env*`, never use bare `git stash`. The coordinator commits with explicit paths, messages ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Keep a session log current; finish with the wiki log entry and `python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.

## The gate

`pnpm check` in a lane; the recorded one is the command in item 1 of the open list. Last recorded pass: `bb9afd1` (2026-11-23).
