# Resume prompt (updated 2026-11-29; Bobby types "resume" to start the next session)

Continue the Nick AI OS build (repo `gandalf`) as coordinator: you plan, dispatch, rule and commit;
you write no code yourself. Read, in order: `CLAUDE.md`, `CONTEXT.md`, `docs/sessions/2026-11-25-competitor-round-and-ui.md`
(the whole day), the plan `docs/superpowers/plans/2026-11-25-competitor-gap-and-ui-plan.md` (approved, D-100), the wave 1
design `docs/superpowers/specs/2026-11-25-wave1-owner-workplace-design.md` (approved, D-103), the tail of `knowledge/decisions.md`
(D-099 to D-107), the newest sections of `docs/limitations.md`, `docs/decisions/open_questions.md` Q-63 to Q-67, and
`~/Documents/wiki/agent_os/handoff.md`.

**Read first: the Handoff below**, then `docs/sessions/2026-11-29-progress-report.md` (what is done, what waits for Bobby, what is next).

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

## Handoff: orch-gandalf, 2026-11-29 21:50 (auto run 18:57 to 21:50, ended by Bobby for a fresh restart, D-117)

Every claim is "implemented and tested in simulation" (PGlite, fakes, a throwaway loopback-only PostgreSQL 17 for `tests/postgres`, D-108;
stopped and deleted at the end). Nothing real was sent, called or deployed. Session log: `docs/sessions/2026-11-29-orch-auto.md`.
**No full `pnpm check` passed tonight**: the machine's load reached 280 and single tests took 800 s (time limits, not code). So nothing
was merged into `main`; every branch below was pushed as a branch only, on the CTO's APPROVED (see `~/Documents/wiki/git/gandalf/log.md`).

**Merge-ready: only `k1/kernel` and `lane/w1-f04`, and those only after a full `pnpm check` on a quiet machine.** `lane/w1-int2`,
`lane/w1-reg`, `lane/w1-f03a` and `lane/w1-f01` are NOT merge-ready: they carry F-01, whose nine red tests (`7735929`) show card numbers
reaching the owner's text (the caller ID is shown with no card check, `src/domain/call_note/details.ts:28,103`, `note.ts:104,191`; a saved
number equal to the caller ID skips the card check, `details.ts:61`). `lane/d10-a` is NOT merge-ready: D-1 is still open (`bcebd2a` is
unreviewed and has a known two-turn leak). The CTO's independent night review: `stages/07_review/output/2026-11-29-cto-night-review.md`.

### Lane table (tips at the handoff)

| Branch | Tip | State | Proof (commands, counts, exit) | Next |
|---|---|---|---|---|
| `main` | `4d0e7a0` | unchanged tonight | recorded pass still `bb9afd1` (2026-11-23) | recorded gate once lanes merge |
| `k1/kernel` | this commit | D11 (ci.yml gate 30 to 90 min, `c0e3acf` test first), D-108 to D-117, session log, this handoff | D11 tests 153 passed, exit 0 | merge into `main` with the first lane merge |
| `lane/w1-f04` (F-04 approvals queue, Origin check) | `ab0fd10` | reviewed (fresh Opus, merge after fixes), fix round 1 done: A-1 `238b982`, A-2 `716aae8`, A-3 `8de5aba`, page words `0d8d5b9`; docs `ab0fd10` | lane's 19 files 431 passed exit 0 (at `238b982`); `pnpm test:pg` 33 files 166 passed exit 0; `pnpm check` NOT completed (stopped at load 282) | `pnpm check` alone on a quiet machine, then merge into `main` (CTO-checked) |
| `lane/w1-f01` (F-01 call note, migration 0019) | `69ac64b` | reviewed, fix round 1 done (`73b6874` tests, `870e6f9` S-1 to S-8, `93db763` labels); qa's 9 edge tests `7735929` RED (card digits reach the owner's text); round-2 rulings D-116 in the review file | acceptance 8 files 343 passed exit 0 (at `870e6f9`); `pnpm test:pg` 35 files 159 passed exit 0; `pnpm check` at `1cd5bba` exit 1: `admin_said` (fixed `93db763`) and `ui_preview` (the evening seed, fixed on F-04 `6c03fc9`) | fix round 2 (the last): coder (Opus) makes `tests/integration/delivery/call_note_edge.test.ts` pass under D-116; else park and leave F-01 out of `main` |
| `lane/d10-a` (D10 option A, FL-98) | `6d846c1` | reviewed (D-1 blocker), round-1 REDs `1f2ab78`, round-1 source `bcebd2a` **wip, not reviewed**; state in `stages/07_review/output/2026-11-29-d10-a-security-review.md` "Fix round 1" | 7 lane files 212 passed exit 0; tsc, biome, boundaries 0; neighbour sweep 32 of 35 batches, 2 red at 800 s (load?) | rule on the gap `["my number is 424 242 4242","42424299"]`; finish the sweep; fresh Opus re-review; docs |
| `lane/w1-int2` | `60d251b` | **NOT merge-ready** (M-1: carries F-01's leaks). `k1/kernel` + F-04 (to `238b982`; its docs `ab0fd10` not yet in) + F-01 (to `93db763`) + test-day guide `7522181` + resume/progress `60d251b` | tsc, biome, boundaries 0 at `bbe86ca`; no full gate | rebuild after F-04's gate and F-01's round 2; then the merge into `main` |
| `lane/w1-f03a` (F-03a tasks and leads) | `101924b` | plan rulings of 2026-11-29 and qa's map `stages/03_plan/output/2026-11-29-f03a-map.md` | docs only | REDs Tasks 1 to 3 (qa) |
| `lane/w1-reg` (automation registry) | `d6eb468` | NOT merge-ready (red; sits on int2's F-01 code). Audit `95da63f` (22 entries wrongly `not_built`); REDs `d6eb468` (104 red, 1353 others green; 1 pin changed: entry 4's `max_sends` now a db setting) | `npx vitest run tests/unit/automations`: 104 failed (by design), 1353 passed | GREEN by the coder (Opus): registry.ts and needs.ts only |

Worktrees: the main checkout is on `k1/kernel`. Lanes at `~/Documents/gandalf-lanes/{int2,f03a,reg}` and `var/wt/w1-f01`. The D10 lane's
worktree and `f04r`, `k1` (detached) are in a session scratchpad and will vanish: run `git worktree prune`, then
`git worktree add ~/Documents/gandalf-lanes/d10 lane/d10-a` and `pnpm install --frozen-lockfile --prefer-offline` there. Nothing removed tonight.

### Next units, in order (both workers carded at all times)

First, the CTO night review's findings (`stages/07_review/output/2026-11-29-cto-night-review.md`), each test first:

1. **M-1 (major), F-01 fix round 2** (coder, Opus): make the nine tests in `tests/integration/delivery/call_note_edge.test.ts` pass under
   D-116 (the rulings, last part of `stages/07_review/output/2026-11-29-w1-f01-security-review.md`): a card check on the caller ID
   (`details.ts:28,103`) and on a saved number equal to it (`details.ts:61`), CJK numerals and digit words counted as digits. Then a fresh
   Opus check, then rebuild int2 (`k1/kernel` + F-04 + F-01) or, if round 2 fails, park F-01 and rebuild int2 from `k1/kernel` + F-04 only.
2. **m-1 (minor), F-01**: the reminder note's 500 ms is per statement, not per note (`source_alert.ts:97,180,191`; about 10 reads).
   Enforce a deadline (the time left set before each read, refuse when none is left) with a pgtest of several slow reads, or reword the
   ruling and the comment to "about N x 0.5 s".
3. **B-1 (blocker), D10 D-1**: finish fix round 1 (`bcebd2a`): a ruling on the two-turn gap `["my number is 424 242 4242", "42424299"]`
   (a red test and a rule change, or a named limit Bobby accepts); the last 3 neighbour batches and the 2 red receptionist files alone;
   a fresh Opus re-review (incl. `card_stream.ts` in depth). With it:
   - **m-2**: a window that holds the whole phone is kept unless card-shaped (`complete_phone.ts:113-121`), below main's Luhn-only rule
     (`card_brands.ts:3-7`); rule Luhn-only for those windows (as main), or keep the shape rule with a named limit and widen 6-prefix
     lengths to 16 to 19.
   - **m-3**: inbound texts are screened one message at a time (a card split over two texts, or a security code in a second text, is
     stored as it came): screen with the previous body from the same address in a short window, or a named FL row when FL-98 closes.
   - **m-4**: add the `GIVEN` ("my number is <phone>") cases back beside `BARE` in `card_short_answers.test.ts` and `number_not_kept.test.ts`.
   - **n-2**: say in FL-98's closing text that the stored body is the NFKC-normalised text.
4. **F-04 merge**: `pnpm check` alone on a quiet machine on `lane/w1-f04`; then `ready-to-push` with the merge of `k1/kernel` and F-04 into `main`.
5. **Registry GREEN** (`lane/w1-reg`; the test author's notes: 17 and 21 name `src/tools/public/appointment_type.ts`, 10 names
   `builders_calls.ts` and `src/services/delivery/source_alert.ts`, 14 names `sequence_tasks.ts`; `SERVICES_CATALOGUE` is shared with 7 and 22).
   Rebase or re-merge it onto whatever int2 becomes.
6. **F-03a REDs** (qa, `gandalf-lanes/f03a`, Tasks 1 to 3 from the map's RED list: `tests/unit/office/act_common.test.ts`,
   `tests/integration/office/act_rows.test.ts`, `task_acts.test.ts`, `urgent_close.test.ts`); then the coder; then a fresh Opus review.
7. Then: `pnpm test:pg` and `pnpm ci:local --record` on `main` (one gate at a time, `lockf -k /tmp/agent-team-gate.lock`); Q-66 lane;
   UI-03 Home; F-03b; Bobby's test day (`docs/runbooks/test_day.md`, "What is new to try (2026-11-29)").
8. Out of tonight's scope, noted by the CTO: the owner voice tools (`src/tools/owner/follow_up_tools.ts`) approve and cancel campaign runs
   without a content hash (they have their own owner confirmation); judge it in a later review.

### Decisions taken tonight (all in `knowledge/decisions.md`)

D-108 throwaway PostgreSQL (Bobby via CTO). D-109 D10 option A (Bobby via CTO). D-110 D11 limit 90 minutes (Bobby via CTO). D-111 Q-65
yes, Q-66 yes in its own lane, Q-67 the button stays (Bobby via CTO). D-112 push and merge only on the CTO's "APPROVED <commit>" (Bobby via
CTO). D-113 F-01 S-8 page only (Bobby via CTO). D-114 the guard after Bobby's fix (Bobby via CTO). D-115 never wait on a block; lanes at
`~/Documents/gandalf-lanes/` until the patch (Bobby via CTO). D-116 F-01 round 2 (coordinator's ruling). D-117 the session end (Bobby via CTO).
Open: the rows Q-65 to Q-67 in `docs/decisions/open_questions.md` still read "open" (the lead may not edit that file; the answers are D-111).

### Parked residuals

- `pnpm check` on every lane (machine load). The shared loopback test server still hangs; use a throwaway one in the scratchpad (D-108).
- F-01 named limits (FL-149 to FL-155: "Mary St. Clair", names with 5 or more digits, extension shown, the call_note pass not time-limited).
- D10's glued-group gap above; FL-98 open until D10 merges.
- `/approvals` button words differ from the design ("Approve" with "Sending: on. This may go out.").
- Leftover worktrees to judge later under D-114's rule: `var/wt/f-sec`, `var/wt/w1-f04` (detached), `/private/tmp/claude-501/d10main`.

### Standing rules for the next session

- Push or merge only after `team-msg ready-to-push "<branch> <commit> <gates + exit codes> <what into what>"` and the CTO's
  "APPROVED <commit>", exactly that commit, gitleaks (`pnpm secrets`) right before; no force push, no PR merged on GitHub, no deploy.
  After each push: mirror to the `wiki` remote, update `~/Documents/wiki/git/gandalf/`, run the wiki sync.
- Never wait on a block (D-115): safe default, record it, team-msg it, card the idle worker at once. Never route around the guard.
- Subagent shell stays plain: no zsh array expansions or parameter tricks; one plain command per batch, or a bash script file in the scratchpad.
- coder-gandalf is a Claude agent on Opus: no `/model` lines on cards. qa-gandalf is Grok: word attack cards neutrally ("edge-case tests").
  Kimi (kimi-gandalf) is out until its window clears; it holds no card.
- Every Agent call names a model (opus for code, tests and security review; sonnet for mechanical work). The implementer never verifies.
- Only the lead may run `pnpm test:pg` and `ci:local --record` against its throwaway server; the address (interface and port) is never
  written down, in a file, log, commit or message (n-1). Older 2026-11-25 lane logs still name one; history is not rewritten.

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

## Process rules

- D-032: proof first. A failing test (RED) before the code; implemented, deployed and verified are different claims.
- The lighter loop (by risk): three roles (test author, a different implementer, a security reviewer) only for authority, money, personal data and safety; two roles or one elsewhere; at most two fix rounds.
- Speedrun ruling (Bobby, 2026-11-24, `docs/council/2026-11-24-speedrun/README.md`): working features first, hardening after. It lifted process weight only. The hard gates stay: nothing leaves this machine, no logins by agents, no secrets, money in `src/domain/pricing/`, two worlds apart.
- Every `Agent` call names a model: opus writes all code and tests and does every security review; sonnet for gates, docs and mechanical work. No agent runs tests beside a gate (the gate runs alone; lanes ran at load 100 to 150 and timing tests failed on load alone, D-069).
- Agents work only in their own worktree, make no git state change beyond their own commits, never open `.env*`, never use bare `git stash`. The coordinator commits with explicit paths, messages ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Keep a session log current; finish with the wiki log entry and `python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.

## The gate

`pnpm check` in a lane; the recorded one is the command in item 1 of the open list. Last recorded pass: `bb9afd1` (2026-11-23).
