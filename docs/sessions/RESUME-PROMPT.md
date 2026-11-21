# Resume prompt (rewritten 2026-11-21, mid wave 3; paste this to start the next session)

Continue the Nick AI OS build (repo `gandalf`, branch `k1/kernel`) as coordinator: you plan,
dispatch, rule and commit; you write no code yourself. Agents: opus for code, tests and reviews of
authority, money, personal data and security; sonnet for mechanical work, gate runs and documents
(global rule 4, D-028). The fable-only instruction of 2026-11-21 was for that session only.

Read first, in order:
1. `~/Documents/wiki/agent_os/handoff.md`.
2. `docs/sessions/2026-11-21-wave3-policy.md`, the section "Pause and restart on other models" and
   everything after it (state per lane, the rulings a continuing agent needs), then the rest.
3. `docs/research/2026-11-21-synthesis-what-we-are-missing.md` (the ten gaps, the added order).
4. `knowledge/decisions.md` from D-064; in the lane `var/wt/w3`, D-071 to D-079.
5. `docs/limitations.md`, section "2026-11-18: wave 2 closed".

## Lanes (worktrees under the git-ignored `var/wt/`; every branch is pushed to origin)

| Lane (branch) | State | Next |
|---|---|---|
| `var/wt/sweep-c` (`lane/sweep-c`) | APPROVED after fix round 1 | whole gate alone, merge `--no-ff`, recorded gate, push |
| `var/wt/doctor` (`lane/doctor`) | `pnpm preflight`; APPROVED for the gate after two rounds; limits L1 to L6 in its review | bring up to date, gate alone, merge, recorded gate, push; limits into `docs/limitations.md` |
| `var/wt/voice` (`lane/voice`) | `pnpm voice:loop`; fix round 2 (last) is a WIP commit, unverified | finish per `stages/05_implement/output/2026-11-21-voice-fix2-handover.md` (sonnet), final re-check (opus), gate, merge (conflict with `w3/policy` in `docs/architecture.md`: keep both rule names) |
| `var/wt/speech` (`lane/speech`) | `src/domain/speech/`; review NOT APPROVED | fix round 1 by the session log's rulings (opus), re-check, at most one more round |
| `var/wt/claim` (`lane/claim`) | claim-time planner implemented; security review: two High | a test author writes the frozen tests for CLM-1 to CLM-9 (rulings in the session log), a different implementer, the security reviewer again (the author's model is in `var/handover/claim_author_scratch`, reviewer only) |
| `var/wt/w3` (`w3/policy`) | wave 3: tasks 1, 2a (two fix rounds; final check not completed), 4 (complete) committed; 3a and 3b test drafts are a WIP commit, NOT RED | finish 2a's final check; a test author completes 3a and 3b per `stages/04_failing_proof/output/2026-11-21-w3-task3a-test-author-handover.md`, RED commit, implementer, security reviewer; then 5a, 5a2, 5b, 5c, 5e, 2b, 7, 8, 6, 9, 10 (4b and 5d HELD for Bobby) |

Open High findings, none reachable on a real call today: T4-1 (a spoofed caller ID can list, move
and cancel an appointment until task 3a; a real-call server refuses to start with scheduling on);
BR-1 (an interrupted streaming turn stays locked: its own lane after sweep C merges, with BR-3 and
BR-5); CLM-1 and CLM-2 (the claim planner, not wired).

Queued lanes: the brain's interrupted turn (BR-1, BR-3, BR-5); the card redaction's digit word
glued to digits (SCR-6, three roles); the pricing helper naming the currency in every written
amount (SPR-4, three roles; a precondition for wiring speech); the voice seam's contract (the
`expect` hint, `say` flags and the barge-in ruling, the tool-turn acknowledgement, the fixed lines
rewritten); the owner side; onboarding; the specification of functions 31 onward; the forty
research questions merged into `docs/decisions/open_questions.md`.

## The gate

`PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm ci:local --record`, ALONE
(no agent running tests) and with the main tree clean; in a lane the same without `--record`. Read
`docs/status/gate_runs.jsonl` first. No gate ran on 2026-11-21 until the pause: ten agents kept the
load between 10 and 110. Run gates before dispatching, or pause dispatching for them. The
PostgreSQL 17 test cluster under `var/pg17` (port 54329) is RUNNING.

## Process, sized by risk (D-032, D-045, D-058, D-063, D-069)

Three roles (test author with a frozen RED commit, a different implementer who may not touch tests,
a security reviewer) for authority, money, personal data, emergency paths, auth, migrations. Two
roles elsewhere, at most two fix rounds. Per lane: review, fix round, the whole gate ALONE, merge.
Agents work only in their worktree, make no git state change, never open `.env*`, never signal a
process by name, and put scratch work in a directory they create themselves with `mktemp -d`
(two agents overwrote a shared folder on 2026-11-21). Secret-looking test strings are built at run
time (the secrets scan flags literals). The coordinator commits with explicit paths.

## Pushing (Bobby, 2026-11-21: "keep pushing and merging at periodic intervals, so work is not lost")

Push a lane branch whenever it gains commits, after a secrets scan; merge each lane into
`k1/kernel` as soon as its gate passes; fast-forward pushes of `k1/kernel` after a recorded green
gate (D-047). Read as not covering a merge to `main`.

## Still open with Bobby (do not assume answers)

1. Every decision marked FOR BOBBY TO CHECK, now including D-071 to D-079, the spoken lines
   (Q-W3-28), the claim planner's CLM-3, the two `.gitleaksignore` entries of 2026-11-21, and
   whether a message from a possibly spoofed line is filed under no contact (T4-2).
2. The synthesis's six proposals (function cuts and merges; negotiation in text first; the owner
   alert in K2; functions 31 onward; Hermes Agent as a workbench candidate only; invoice reminders).
3. A spend-capped model key no agent reads; voice and messaging accounts; the client's country and
   channel; hosted CI billing; `.env.example` is stale.
4. The weekly review for 2026-W46 is due.

## Standing rules that did not change

No deploy, merge to `main`, force push, vendor or paid account, API key, real call or message, or
login creation without Bobby's word. No agent creates, reads or types a credential or opens any
`.env*` file. Never edit `src/domain/safety/spoken_claims_guard.ts`, `price_context.ts` or
`tests/unit/safety/`. Keep a session log current; finish with the wiki log entry and
`python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.
