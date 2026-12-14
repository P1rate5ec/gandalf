# Review: claude/app-today (round 2 + mobile redesign) vs origin/main

Reviewer: independent (wrote none of this code). Worktree /home/claude/wt/round2 was read only; `git status` is clean.

## What I checked and ran
- Migrations: `_journal.json` idx 25-29 are in order and `when` strictly increases (1797133261034, then 1797152342231 to 1797152346231 in steps of 1000). Snapshot chain 0024 -> 0025 -> ... -> 0029 is linked by prevId. `drizzle-kit generate` against the branch schema (run in a temp copy outside the repo) says "No schema changes", so the snapshots match `src/db/schema*.ts`. The SQL has no destructive DDL. The DROP/ADD CHECK pairs in 0025 and 0028 sit in the same migration and only widen the allowed values. `tests/integration/db/{migrations,migration_check,retention_coverage}`: 11/11 pass.
- Grants (`src/db/runtime_role.ts`, `runtime_role_check.ts`):
  - Public role writes only `estimate_answers` (the site's customer answer) and `live_call_request_outcomes` (the brain). `live_call_requests` is read-only for it.
  - `owner_job_notes`, `weekly_brief_settings` and `business_review*` are no-access for the public role.
  - `owner_agent_phone_idempotency` is covered by the `owner_agent_phone_` no-access prefix for both kinds.
  - Office DELETE was widened to exactly the two review tables, by exact name.
  - Every writer of a table its role cannot write runs as office or owner: retention purge as owner, weekly brief from the owner and phone API timers, review sync and forget through connections, quote-answer settling on the office side.
- Phone API auth: the root `onRequest` hook in `src/owner/phone_api/app.ts:209-255` needs a Bearer device token for every path except `/healthz` and `/pair`, and refuses browser Origin/Sec-Fetch-Site. All five new route modules are registered inside the scoped plugin under that hook. The admin's twelve new POSTs are in `admin_auth.test.ts` "behind the login and refuses another site's form".
- Owner/public boundary: `pnpm boundaries` is ok. `tests/security` + runtime_role unit/integration: 995 pass. Only BR-9/BC-9 fail, as expected (the container runs as root).
- Real sends and money:
  - A Google review reply posts only on an exact-hash yes (`services/reviews/replies.ts:299`), re-runs the gate, and is claimed once. The phone list uses `clean()`, which only differs when a card number is present, and that case is refused.
  - Missed-call text-back and reply-by-text go through the existing follow-up engine and approvals. Owner lines spoken into a live call pass `ownerLineProblem` (figure guard, no card numbers).
  - The estimate drafter's output is schema-closed, carries no price field, has money and percent stripped, and is re-checked against the price book.
  - The customer estimate link is HMAC-tokenized. The site only inserts an answer. The office applies it under a lock, checking version, `sent` state and shown hash.
  - Money stays in integer minor units through `domain/pricing` (`checkMarkup`, `reportMoneyText`). The report SQL sums integers and `num()` refuses non-safe integers.
- Website import fetcher pins the resolved IP (no DNS-rebinding second lookup) and re-checks every redirect.
- Mobile: `npm --prefix mobile test`: 22 suites, 397 tests pass. Every `Stack.Screen` in `_layout.tsx` has a route file. Every href in the drawer, More menu and push links resolves to a route. Unpair clears the sealed offline cache and its key. The practice-approval bypass only exists for mock mode on web.
- Targeted vitest: `tests/integration/phone_api`, `tests/integration/livecalls`, `tests/integration/http/site/estimate_link.test.ts`: 23 files, 223 tests pass.

## Blockers
None found.

## Deferred
1. `src/http/brain/text_conversations.ts:126` / `live_calls.ts:225`: if the call has ended or been reaped between `isLive` and `ownerTurn`, `liveOrNotFound` throws a 404. `/v1/text/updates` then fails, and the site answers the visitor 502 "down" instead of `ended`. Catch `BrainHttpError(404)` there and return `{ended: true}`.
2. `live_calls.ts:230`: `liveOrNotFound` refreshes `lastActivityMs`, so a web chat tab that keeps polling `/chat/updates` keeps an idle conversation's session alive indefinitely. The poll is rate-limited per IP. Consider not counting a poll as activity.
3. `src/services/owner/phone_idempotency.ts:91`: any 5xx drops the claim on the assumption that "nothing was done". A 500 thrown after a partial write would let a queued retry repeat it. The six replayable actions look transactional, so the risk is low; consider keeping 5xx claims as `unsure`.
4. `src/owner/phone_api/review_approvals.ts:64-81`: a reply that expired between list and decide falls through with a zero hash and is reported as `changed`, not `expired`. Only the wording is wrong.
5. `mobile/src/session/SessionContext.tsx:84-93`: `unpair` clears the stored pairing before `kit.clear()`. If clearing the offline store throws, the UI state is never reset. Wrap it in try/finally.
6. `src/http/brain/text_routes.ts:67`: a bare `deps.calls();` call whose result is unused. It is either a readiness side effect that needs a comment, or dead code.
7. `estimate_answers.addressHash` is erased to `"0"*64` on contact delete. That is fine, but document the value as reserved.
8. Commit history carries four `wip(...)` checkpoints marked "lane unfinished; not reviewed". The integration merge supersedes them; consider squashing them when merging.

## Verdict
Merge. No blockers found against the CLAUDE.md invariants on the paths checked. The deferred items can follow in a later round.
