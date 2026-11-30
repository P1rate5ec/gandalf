# Security review, lane `w1-f04` (F-04, the approvals queue and the Origin check), 2026-11-29

Reviewer: a fresh Opus subagent that wrote none of the code (invariant 10). Frozen copy at `6c03fc9`; mutants in throwaway copies, deleted.
66 mutants against 12 test files (352 tests): 65 killed, 1 survived.

**Verdict: merge after fixes.** Every Origin weakening, removed document, hash or campaign comparison, merged or swallowed try/catch,
Change leaving the old form valid, and second answer turned a test red.

## Findings

- **A-1 should-fix** `src/http/admin/follow_up_actions.ts:133` with `src/services/follow_ups/owner_campaigns.ts:171-175`: `run-cancel` (kept
  by C10 for approved runs) accepts a *prepared* run, so a same-origin POST says No to a waiting campaign outside `/approvals` and with no
  hash (second ruling 8). Probe: `{"before":"prepared","said":{"ok":true},"after":"cancelled"}`. Low risk (login and own Origin needed; a
  No, not a yes). Fix: refuse a run that is not `approved`; a test that posts `run-cancel` for a prepared run expects a refusal and no write.
- **A-2 should-fix** Task 9 steps 1 and 2 not done at `6c03fc9`. *Coordinator's note:* done after the frozen copy in `716aae8` (FL-74, FL-119
  closed; FL-144 to FL-148, the plan's FL-120 to FL-122 renumbered since F-01 took those numbers; runbook section 13; the session log).
  Gate counts are recorded at the lane's end.
- **A-3 nit** `src/http/admin/view_approvals.ts:296`: mutant LA1 (a No shown by its delivery record) survived; no test pins "Declined" when
  delivery records cannot be read. Fix: one test.

## Sound (by reading or probing)

`maxParamLength: 512`: 500-character ids on all 31 parameter routes answer 404, 422 or a known 303, never a 500. No write path skips the
Origin check (one global `onRequest`, multipart parsed after it, the error handler writes nothing). No open redirect (`from` is an enum).
All new markup through `html`, no new `raw()`. The office side only reads `owner_agent_approvals`. No forbidden imports; no new vendor SDK.

## Mutants

Origin (A1 to A6, O1 to O11), documents (D1 to D5), hashes and Change (H1 to H6), automatic messages (W1 to W3), campaigns (C1 to C9),
the list (L1 to L6, X8 to X12), forms (R1 to R9), views (V1 to V5, RT1), delivery words (S1, S2): all killed. LA1: **survived** (A-3).

## Not checked by the reviewer

`tests/postgres/approvals_race.pgtest.ts` (no database for the reviewer; run separately, see the lane log). A clean `pnpm boundaries`
(the frozen copy's symlinked `node_modules` made it unreadable). `pnpm check`. A real browser's `Origin` under `referrer-policy: same-origin`.

## Coordinator's rulings (orch-gandalf, 2026-11-29)

A-1: fix with a failing test first (qa), then the coder. A-3: one guard test (qa). A-2: closed by `716aae8`; counts at the lane's gate.

## Fix round 1 (2026-11-29)

The reviewer wrote none of these commits.

- **A-1: fixed** in `238b982`, its failing test first in `8de5aba`. `run-cancel` passes `approved_only` to `cancelCampaignRun`, which
  refuses (`invalid_transition`) a run that is not `approved` and writes nothing; the assistant's tools and `/approvals` leave it out and
  behave as before. Tests in `tests/integration/http/admin_approvals_edge.test.ts`: "run-cancel refuses a campaign that is still waiting
  for its yes" (no write: the database checksum is unchanged) and "run-cancel on an approved run still cancels it". `docs/limitations.md`
  FL-156.
- **A-2: closed** by `716aae8` (FL-74, FL-119 closed; FL-144 to FL-148; runbook section 13; the session log), as the coordinator's note says.
- **A-3: guarded** in `8de5aba`: "a No stays Declined when the delivery records cannot be read" (`admin_approvals_edge.test.ts`). Mutant
  LA1 is killed by it, as the test author reports.
- **The test author's three findings on the page's words: fixed.** Tests in `4cb2a21` ("what the page says of a change"), fix in `0d8d5b9`:
  an audience with a person erased counts who is left, not the count stored at preparing (`campaign_shown.ts`); a message taken back on its
  own is blamed only on its own estimate, read from the message's own key (`withdrawn.ts`); a follow-up marked sent with no delivery
  record reads "Prepared", not "Sent" (`view_approvals.ts`).

Runs at `238b982` (as the coordinator's card gives them, 2026-11-29): `npx vitest run <the lane's 19 test files>` (the list in
`docs/limitations.md`): 19 files, 431 passed. `pnpm test:pg` on a throwaway PostgreSQL 17: 33 files, 166 passed, which takes in
`tests/postgres/approvals_race.pgtest.ts` (FL-148, closed). Not part of this round: `pnpm check` (the lane's full gate, run separately).
