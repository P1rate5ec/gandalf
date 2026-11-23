# Resume prompt (rewritten 2026-11-23; paste this to start the next session)

Continue the Nick AI OS build (repo `gandalf`, branch `k1/kernel`) as coordinator: you plan,
dispatch, rule and commit; you write no code yourself. Agents: opus for code, tests and reviews of
authority, money, personal data and security; sonnet for mechanical work, gate runs and documents
(global rule 4, D-028). The worker pool on this Mac: `hc` terminal t12 `kimi-gandalf`
(`kimi --auto`, Never Ask) — drive it headless (`kimi -p`, chain with `-S`); never scrape the TUI.
t9 `grok-gandalf` is idle since 2026-11-13 (retire when Bobby agrees).

**State at the pause of 2026-11-23: `main` = `k1/kernel` (the production round `bb9afd1` plus the
2026-11-23 sync commits, all pushed and gated green on this Mac at `bb9afd1`: 544 files, 9,877
tests, 65 fixtures, 433 commits scanned, 27 files and 121 PostgreSQL proofs). Read
`docs/sessions/2026-11-23-main-synced-and-gated.md` first — it is the current truth. The sections
below are from 2026-11-21 and remain useful except where the session log supersedes them (the
lanes' table: the production round landed D-081/D-082, which overlap T4-1 and SCR-6 — reconcile
before building on the lanes).**

Read first, in order:
1. `~/Documents/wiki/agent_os/handoff.md`.
2. `docs/sessions/2026-11-21-wave3-policy.md`, the section "Pause and restart on other models" and
   everything after it (state per lane, the rulings a continuing agent needs), then the rest.
3. `docs/research/2026-11-21-synthesis-what-we-are-missing.md` (the ten gaps, the added order).
4. `knowledge/decisions.md` from D-064; in the lane `var/wt/w3`, D-071 to D-079.
5. `docs/limitations.md`, section "2026-11-18: wave 2 closed".

## Lanes (worktrees under the git-ignored `var/wt/`; every branch is pushed to origin)

Merged into `k1/kernel` on 2026-11-21, simulation layer only: sweep C (`7639d24`), the pre-call
check `pnpm preflight` (`933c01b`) and the voice harness `pnpm voice:loop` (`3ab2a39`, after a third
fix round beyond the usual two). Their limits are in `docs/limitations.md`, section "2026-11-21: sweep
C ...". Their worktrees can be removed when Bobby agrees. On 2026-11-22/23 the production round
(`4017ed5`, now on k1/kernel and main) added: caller ID not authority (D-081), cross-call card
redaction (D-082), production start hardening (D-083), local models and ElevenLabs (D-084), the
owner desk (D-080, FOR BOBBY TO CHECK), the inspection dashboard, Dockerfile and production
runbook. FIRST TASK on resuming: the reconciliation pass — diff the round against `w3/policy` and
`lane/speech` (D-081/D-082 overlap T4-1/SCR-6), rule what each lane keeps, then each lane merges
k1/kernel.

| Lane (branch) | State | Next |
|---|---|---|
| `var/wt/speech` (`lane/speech`) | `src/domain/speech/`; fix round 1 done (`f6dd459`); re-check running; not wired | the re-check's verdict; at most one more round |
| `var/wt/claim` (`lane/claim`) | claim-time planner; round 2 reviewed APPROVED WITH FIXES: CLM-15 and CLM-16 High; last round running; wired to no queue or sender | last round: test author (frozen RED for the amended rule C3), then a different implementer, then the security reviewer |
| `var/wt/w3` (`w3/policy`) | wave 3: tasks 1, 2a (closed, limits L-2A-1 to L-2A-4), 4, 3a and 3b done in the lane; 3a/3b security review APPROVED WITH FIXES (T3-1, T3-2 Medium; seven Low) | the Low fix round, then 5a, 5a2, 5b, 5c, 5e, 2b, 7, 8, 6, 9, 10 (4b and 5d HELD for Bobby); merge when its gate passes |

Open High findings, none reachable on a real call today: T4-1 (a spoofed caller ID can list, move
and cancel an appointment: CLOSED on the call in `w3/policy` only, still OPEN on `k1/kernel` until it
merges; a real-call server refuses to start with scheduling on); BR-1 (an interrupted streaming turn
stays locked: its own lane, with BR-3 and BR-5, not started); CLM-15 and CLM-16 (the claim planner,
not wired). Open Medium of the lane: T3-1 and T3-2 (carried to tasks 5c, 5e and 7; both before any
real call).

Queued lanes: the brain's interrupted turn (BR-1, BR-3, BR-5); the card redaction's digit word
glued to digits (SCR-6, still OPEN after sweep C, three roles); the pricing helper naming the currency in every written
amount (SPR-4, three roles; a precondition for wiring speech); the voice seam's contract (the
`expect` hint, `say` flags and the barge-in ruling, the tool-turn acknowledgement, the fixed lines
rewritten); the owner side; onboarding; the specification of functions 31 onward; the forty
research questions merged into `docs/decisions/open_questions.md`.

## The gate

`PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm ci:local --record`, ALONE
(no agent running tests) and with the main tree clean; in a lane the same without `--record`. Read
`docs/status/gate_runs.jsonl` first. Latest recorded pass: `bb9afd1` (2026-11-23, this Mac):
544 files, 9,877 tests, 65 fixtures, 433 commits scanned, 27 files and 121 PostgreSQL proofs —
the production round's first green record. The run at `3ab2a39` FAILED on two timing tests
(`ci_local.test.ts` F6, `client_crash.test.ts` DB-1) with the machine's load near 100 and passed on
re-run: two tests are sensitive to load, so the gate must run alone; run gates before dispatching, or
pause dispatching for them. The PostgreSQL 17 test cluster under `var/pg17` (port 54329) is RUNNING.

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

1. Every decision marked FOR BOBBY TO CHECK, now including D-071 to D-080 (D-080: Hermes
   Agent not installed as the owner agent, ruled from the production round), the spoken lines
   (Q-W3-28), the claim planner's CLM-3, the four `.gitleaksignore` entries of 2026-11-21, and
   whether a message from a possibly spoofed line is filed under no contact (T4-2).
2. The third voice fix round (beyond the usual two, authorised by the coordinator), and the claim
   planner's rules on the inbound writers, the lease statement, the sender and the STOP confirmation
   (CLM-16 option 1 or 2; CLM-17 with counsel). The three questions of the 3a/3b review: the owner
   task's wording (say plainly that caller ID can be faked; file a request under no contact), SL-4's
   "for them to reach you" (a promise of a call back?), and a guard on the model's words after an
   owner task (can catch "Are we done?").
3. The synthesis's six proposals (function cuts and merges; negotiation in text first; the owner
   alert in K2; functions 31 onward; Hermes Agent as a workbench candidate only; invoice reminders).
4. A spend-capped model key no agent reads; voice and messaging accounts; the client's country and
   channel; hosted CI billing; `.env.example` is stale.
5. The weekly review for 2026-W46 is due.

## Standing rules that did not change

No deploy, merge to `main`, force push, vendor or paid account, API key, real call or message, or
login creation without Bobby's word. No agent creates, reads or types a credential or opens any
`.env*` file. Never edit `src/domain/safety/spoken_claims_guard.ts`, `price_context.ts` or
`tests/unit/safety/`. Keep a session log current; finish with the wiki log entry and
`python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.
