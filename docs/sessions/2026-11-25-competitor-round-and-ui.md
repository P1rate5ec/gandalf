# Session log: competitor research round, UI direction, iPhone question (2026-11-25)

Worktree: `var/wt/f-docs`, branch `lane/f-docs`, from `ef22aae`. Coordinator session: Opus 5.5.

## The request (Bobby, 2026-11-25, his words)

"resume, and i want you to do a research round looking at what our best competitors are doing, then spawn a fable
agent to review that research and bring it to me so i can approve its plan to add features and other things that our
competitors are doing that were not, and we need to do some real work on the ui, use meta
https://github.com/meta/astryx to guide you and reference for our ui, then we can discuss if we need an iphone app, or
if this can remain browser based"

Reading: research (sonnet, parallel) -> Fable review that writes a plan -> Bobby approves -> only then specs and code.
The iPhone question is a discussion: we bring facts and a recommendation, he decides. No code, no install of any
package, no push in this round.

## Log

- Session start: the suite begun by the last session on `2e57c2c` was STILL running in `var/wt/f-verify` (pid 23185),
  machine load about 120 (other projects' Rust builds too). Left alone; no tests started beside it.
- Read: RESUME-PROMPT, test-day log, 2026-11-21 research synthesis, tail of limitations, UI redesign log (2026-11-17),
  the admin UI's tokens. Known before the research: the admin UI is server-rendered HTML strings with inline CSS and a
  `default-src 'none'` CSP (no JavaScript); Astryx is React 19 + pre-built CSS, MIT, Beta. That mismatch is the main
  UI decision.
- Six sonnet researchers finished; reports in `docs/research/2026-11-25-*.md` (receptionists, suites, owner agents,
  Astryx and UI patterns, iPhone or browser, our own inventory). Each says its evidence is mostly page extractions and
  search summaries: no product was used or called. The inventory read code and ran nothing.
- UI preview rendered (`pnpm ui:preview`, 39 pages, fictional data, no login) and the overview looked at at 1440: an
  engineering console (mono capitals, 31 nav items, "48 turns", "read-only" badge, UTC heat map, decoration), not a
  contractor's workplace.
- Next: one Fable reviewer, read-only on code, writes the review and the plan for Bobby's approval.
- Looked at by the coordinator (call, assistant, phone width): call facts timestamps run past the card's edge; on the
  simulated gas call the receptionist says "I've asked the team to call you back" twice in one reply
  (`src/tools/public/request_callback.ts:60`, `src/receptionist/lines.ts:54`).
- **Suite on `2e57c2c` finished 00:55 (started by the last session, load 120 to 160):** 12,064 tests, 12,058 passed,
  4 failed, 2 skipped. Failed: `integration/evals/eval_callers_cli` (whole scenario set), `integration/owner/voice`
  (a spoken yes approves exactly what was read out), `unit/db/runtime_role` (expects one table, gets 18),
  `integration/services/w1_purge_activity_race` (90 s timeout, probably load; not re-run). The first three are not timeouts.
- Fable finished: `docs/superpowers/plans/2026-11-25-competitor-gap-and-ui-plan.md` (for approval) and
  `-research-review.md` (what held, what was wrong). Coordinator's note on the plan: its idea that a spoken yes on a
  phone call approves only small things is narrower than Bobby's ruling of 2026-11-24 ("voice answers always approve
  actions"); it stays a question to him, not a change.
- Opus re-check of fixa to fixd running (read-only). Fix lane for the suite failures: `lane/f-fixe`, `var/wt/f-fixe`.
- Opus re-check done (traced, no tests run): `stages/07_review/output/2026-11-25-fix-lanes-recheck.md`. The card fix is
  NOT closed: N-1 (High, withdrawn card digits re-read by code and a "yes" stores them as a phone), N-2 (High, model can
  see 15 of 16 digits; Bobby's decision), N-3 to N-9 Medium, eight Low. Both merge rulings correct. Next: a card lane
  (test author, then a different implementer) for N-1, N-3, N-4, N-5.
- Card lane: test author's commit `c437c31` on `lane/f-card` (4 files: 65 failed, 25 passed; every red an assertion).
  Wider than reported: hanging up alone stores 12 card digits, no "yes" needed; the reply judge also receives them.
  Coordinator's ruling: all tests stay, N-16 tens included unless it damages ordinary speech. A different opus agent
  implements; N-2 asked of Bobby as D9 (recommended: hold digits back until code knows they are not a card).
- **Bobby: "approve all"** (plan, the coordinator's two changes, D1 to D9 as recommended): D-100, D-101. Next: the UI-01
  trial outside the repository (opus), then the wave 1 design for his approval. Wave 1 code waits for the gate (D1).
- Lane fixe finished (`635038a`): items 1 to 3 stale tests or scenario, item 4 load only (101 s alone, guard 90 s), item 5 a
  code fix (`said_again.ts`). Its own runs: 2,399 of 2,399 in 147 files; not the full suite; not independently reviewed.
  Lane `f-rest` opened on top of it: failing tests for N-6 to N-9 and splitting the timing-out test (FL-84).
- UI-01 done, hybrid holds (trial note committed). Wave 1 design drafted; builder check (opus) next.
- Builder check back (opus): fifteen contradictions with the code and eight privacy or security holes; the main ones verified by the coordinator and all answered in the design; five questions left for Bobby (section 12).
- Lane rest: tests committed (`97ecae3`): N-7 24 red (wider: a negation quoted in full is missed too), N-8 5 red, N-9 5 red, N-6 holds
  as D-099 documents (2 passed on a throwaway local PostgreSQL 17; the shared loopback test server did not answer in 20 s), FL-84 split
  (48 statements before and after). Implementer (opus) dispatched. Wave 1 design waits for Bobby.
- Card lane implemented (`0ca1e22`): the four files 90 of 90; implementer's own wider runs 95 files 1,738 passed and 231 files 2,790 passed;
  tsc, biome, boundaries clean. Not the whole suite. Nine open limits CD-1 to CD-9; CD-2 (a true spoken phone can be withdrawn in 3 to 20% of
  measured cases when keys follow) and CD-6, CD-8 given to the security reviewer (opus), with lane fixe.
- Lane rest implemented (`2eaa6e1`): 34 red now green (60 of 60 in the three files); its wider run 79 files, 1,488 passed; tsc, biome, boundaries clean.
  No schema change. Coordinator's ruling on FL-88: removing text that holds exactly the erased person's own digits is acceptable. Security
  review (opus, own worktree f-sec2) running beside the card review (f-sec).
- Security review of lane rest: merge with named limits; M-1 to M-5 Medium. M-5 contradicts the implementer and what the coordinator told Bobby:
  a delivery worker on the test-drive database did send (fake sender) on the fictional consent (older than the lane). Second and last
  fix round: the same test author writes tests for M-1 to M-5, then the implementer.
- Lane rest round 2 tests (`dd45cbe`): 78 of 157 red (M-1 to M-5, L-1), nine N-7 mutations killed; implementer resumed.
- Lane rest round 2 implemented (`f61a877`): six files 217 passed; 87 files 1,741 passed; tsc, biome, boundaries clean; no schema change. Ruling:
  a statement beginning with "now" starts a new price (the older test stands). Remaining limits FL-86 to FL-89 (whose price it is, other
  customers' figures, English only) are named, not fixed: the owner approves every read-out amount. Waiting on the card security review.
- Card and fixe security review back: fixe merge with limits (L-1: a safety sentence ending "right away" can be dropped); card merge
  with named limits for integration only, N-1 not fully closed. S-1 High (a filler sentence or wrong key between parts: 12 digits stored),
  S-2 High, older (one 2,000-character message blocks a turn 30 s, `GAP` regex), S-3 regression (unlisted brands). Branches combined in
  `lane/f-int2`; last card round there.
- Card round 2 tests on `lane/f-int2` (`467a61f`): 110 of 235 red. Coordinator's ruling (FOR BOBBY TO CHECK): when digits burn as a possible card, an
  open unconfirmed read-back holding 7 of them is closed and the number asked again (a true number may be asked twice); a confirmed phone is
  never touched; on a hang-up the lead is kept by a task that says a number was given but not kept. Implementer resumed.
- Card round 2 implemented (`34cfe77`, 109 of 110; the last a faulty test, its author fixing it); reviewer's round-2 re-check: merge once R2-1 to R2-3
  are fixed or named, no High. Measured: an unconfirmed true phone is asked again in 27 to 93% of some shapes.
- D-101 design written (`docs/superpowers/specs/2026-11-25-digit-withholding-design.md`): a number vault, five lanes, about 6,000 lines. New finding:
  inbound SMS and WhatsApp bodies are stored unscreened. Coordinator's recommendation to Bobby (D10): a small lane now (a complete phone with phone evidence
  closes its group and is left out of card windows; screen inbound texts), the full vault after his test drive and before any live call.
- `lane/f-int2` now holds the merged documents and the named limits (`c766d36`, FL-90 to FL-98, D-102). Recorded gate on it: **failed**, the suite ran past
  the 30 minute limit under load from other work; secrets, audit and PostgreSQL (126) passed on a throwaway cluster in the scratchpad (a second loopback test server: stop and remove
  it). The usual loopback test server hangs opening a file in its own folder; left as it is. The suite is running again without the limit.
- Bobby: "approve" = the wave 1 design with Q1 to Q5 as answered (D-103). D10 (digits: split or all at once) is not answered. Build plans: UI-02 and F-02 first,
  the later steps when the interfaces they stand on exist.
- Plans written: UI-02 (`737a130`), F-02 (`771142d`); rulings appended to each; Q-63 added. Building waits for the suite.
- Whole suite without the limit on `4d5796a` (87 minutes, load 25 to 75 from other work): 12,668 passed, 4 failed (all time limits; the four files alone: 28
  passed in 50 s), 2 skipped. `sim:all` 71 of 71. Second recorded gate on `4d5796a`: failed, the 30 minute limit again; the other three jobs passed. No limit was
  raised. Building of UI-02 (`lane/w1-ui02`) and F-02 (`lane/w1-f02`) starts; nothing of wave 1 merges before a recorded pass (D1).
- UI-02 built (`e94ac6b`), reviewed: fix first (1 High, 9 Medium, 10 Low), round 1 with the builder. Rulings: label "Prepared"; dates "Today, 11:47".
- F-02: tests (`2049116`), code (`abedd83`), security review: one fix round. Tests for it at `b5f802e` (41 red), implementer working. Coordinator's rulings (FOR
  BOBBY TO CHECK): an off worker never overwrites on; words queued before `DELIVERY_SINCE` are prepared and never delivered (cautious answer to Q-63); recent
  carrier attempts make it "Sending: not known"; a pass where every row fails is not a good pass.
- Plans written with rulings: F-01 (`8b8117f`), F-04 and F-03a (`706801c`). Q-64 to Q-67 asked of Bobby.
- F-02 re-check: merge (`f072a5b`). UI-02 round 2 done; both joined on `lane/w1-int` (`a1188c8`): 54 files 1,358 passed, preview 44, four pgtests 27. Third recorded
  gate started on it alone at 15:22. Ruling: the foot of the other pages reads the sending state in UI-03 (FL-111); it claims nothing false until then.
- 17:30 Bobby: "ok pause and push and merge to github". Agents and the suite stopped; `lane/w1-f04` and `lane/w1-f01` saved as `wip:` commits;
  gitleaks clean on all three branches; the partial suite's 15 failed files passed alone (310 of 310). `main` fast-forwarded to `lane/w1-int`
  without a recorded gate pass, on his word. RESUME-PROMPT rewritten.
- 2026-11-29 Bobby: standing word to push and merge to GitHub; keep the local repository and a wiki `git/` folder current; pause and
  report. Pushed the 28 branches with no GitHub copy (all in `main`, gitleaks clean); fast-forwarded local `lane/f-final`; wrote
  `~/Documents/wiki/git/` (added `git` to the wiki sync's allowlist; its 26 tests pass); progress report and resume prompt.
