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

## Where things stand (2026-11-29 evening; all in simulation)

Every claim below is "implemented and tested in simulation" (PGlite, fakes, and a throwaway local PostgreSQL 17 for the
`tests/postgres` proofs, D-108). Nothing real was sent, called or deployed. Session log: `docs/sessions/2026-11-29-orch-auto.md`.

- **`main` on GitHub** is `4d0e7a0`, the tip of `k1/kernel` at the start of this run (UI-02 and F-02 included, as on 2026-11-25).
  `k1/kernel` on GitHub is `920bca6`: it adds D11 (the gate job's limit is 90 minutes, `.github/workflows/ci.yml` job `gate`, D-110;
  tests `tests/security/ci_workflow.test.ts`, `tests/unit/cli/ci_local.test.ts`: 153 passed) and the decision records D-108 to D-114.
- **`lane/w1-int2`** (`k1/kernel` + F-04 + F-01, worktree `gandalf-lanes/int2`): **ready to push, not pushed.** It waits for the CTO's
  check (D-112: `team-msg ready-to-push`, then exactly the commit the CTO approves, the secret scan right before).
  - **F-04, the approvals queue and the Origin check** (`lane/w1-f04`). Fresh Opus security review: merge after fixes
    (`stages/07_review/output/2026-11-29-w1-f04-security-review.md`); fix round 1 done (A-1 the follow-up page's cancel acts only on a run
    with its yes, `238b982`; A-2 documents, `716aae8`; A-3 a guard test, `8de5aba`; the test author's three page-words findings, `0d8d5b9`).
    Proof at `238b982`: the lane's 19 test files, 431 passed; `pnpm test:pg` 33 files, 166 passed (incl. `approvals_race.pgtest.ts`).
    Limits: `docs/limitations.md`, "2026-11-29: the approvals queue and the Origin check" (FL-144 to FL-148). Its update after the fix
    round (the proof above, FL-148 closed, FL-156 for A-1) is `ab0fd10` on `lane/w1-f04`, not yet merged into int2. Runbook section 13.
  - **F-01, the call note** (`lane/w1-f01`, migration 0019). Fresh Opus security review: merge after fixes
    (`stages/07_review/output/2026-11-29-w1-f01-security-review.md`); fix round 1 done (`73b6874` tests, `870e6f9` fixes: S-1 a card in a
    number's extension never shows, S-2 the reminder's note within 500 ms, S-3 to S-7, S-8 page only by D-113), then `93db763` (the labels
    pass the house words check). Proof at `870e6f9`: 8 files, 343 passed; `pnpm test:pg` 35 files, 159 passed. Limits: `docs/limitations.md`,
    "2026-11-25: the note of a call" (FL-130 to FL-143, FL-149 to FL-155). Its text to the owner is off by default (the fifth switch).
  - Not claimed: a recorded gate. The last recorded pass is still `bb9afd1` (2026-11-23); no `pnpm ci:local --record` has run on int2.
- **Lanes in progress, not merged:**
  - `lane/d10-a` (D10 option A, D-109): inbound texts screened for card numbers (FL-98) and a complete phone number not mixed with other
    digits. Tests and source done (`74d7374`, `39adbad`); fresh Opus review: merge after fixes (D-1 blocker: after phone words a card
    whose first ten digits look like a phone reached the model); in its first fix round.
  - `lane/w1-f03a` (F-03a, tasks and leads): tests being written.
  - `lane/w1-reg` (the automation registry's statuses): the audit `95da63f` found 22 entries marked `not_built` whose builders exist and
    pass in simulation (20 would be built, 2 partly built) and 6 partly built entries out of date; tests for the correction being written.
  - Q-66 (the owner lifts an unreadable STOP by hand): its own lane, not started.
- **Decisions answered today** (`knowledge/decisions.md`):
  - D-108: a throwaway local PostgreSQL for this run's proofs only; its address is never written down.
  - D-109: D10 is option A (the small lane now; the full digit-withholding design before any live call).
  - D-110: D11 is option A (the gate job's limit 30 to 90 minutes).
  - D-111: Q-65 yes, Q-66 yes (own lane), Q-67 later (the "Estimate sent today" button stays for now).
  - D-112: push and merge only on the CTO's "APPROVED <commit>"; no pull request merged on GitHub; no deploy.
  - D-113: F-01's S-8, page only: an unconfirmed value stays on the call-note page, out of the owner's text.
  - D-114: lane worktrees follow the repo's normal rules; the orchestrator may run the PostgreSQL proofs, workers may not.
  - The rows of Q-65 to Q-67 in `docs/decisions/open_questions.md` still read "open"; their answers are in D-111. The list
    "Waiting for Bobby" below predates D-108 to D-114: D10, D11 and Q-65 to Q-67 there are answered.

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
What is new since the last test day (approvals, the call note, the Origin rule): `docs/runbooks/test_day.md`, "What is new to try (2026-11-29)".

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
