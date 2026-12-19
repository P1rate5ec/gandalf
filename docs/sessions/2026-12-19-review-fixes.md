# 2026-12-19 — review fixes on the combined lanes (claude/project-thread-9osrae)

Fixes for an independent reviewer's findings 1–7; finding 8 recorded as open (FL-419). Each fix has a test
that failed on the code before it. Claims: implemented and tested in simulation only.

## What changed
1. **Pay-link messages could not be approved (blocker, FL-410, D-191).** `checkDraft` takes
   `trusted_links`; `flagsWith` passes the stored `invoice_pay_links.url` only when it is on the provider's
   checkout host (`PaymentPort.link_hosts`, `PAY_LINK_HOSTS` in `src/adapters/payments/port.ts`); a
   pay-link message counts as carrying its invoice (`payLinksOfMessages` in `link_rows.ts`, used by
   `outbound_approval.ts` list and approve). `createPayLink` refuses a page on another host.
   Cross-lane test `tests/integration/payments/pay_link_draft_check.test.ts`.
2. **Cancelled pages never closed (FL-411).** `src/services/payments/close_pages.ts`
   `closeCancelledPages(deps, port)`; called by `createPayLink`, the phone API's payment and void routes, and
   the phone API's minute beat (`src/cli/phone_api_server.ts`).
3. **One bad event stopped settling (FL-412).** Per-event try/catch in `settlePaymentEvents`, optional
   logger (ids and error class only); the push notifier passes its logger.
4. **Blocked number hid leads (FL-413, D-192).** `screenForSpam` returns nothing when the call left something.
5. **Earlier empty calls (FL-414).** SQL also requires no product request and no task except
   `SCREENED_CALL_TASKS` (the finalize-made review tasks, now constants used by `finalize.ts`).
6. **Dispute race (FL-415).** Dispute in `decide` under the lock; `judgeOnlinePayment({disputed})` →
   unapplied `invoice_disputed`.
7. **Held chat restore (FL-416, FL-417).** Lapsed/over-cap holds end as `limit_reached`; dedupe not
   derivable (message_id not stored) — documented.

## Proof (run 2026-12-19)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm typecheck` — clean.
- `pnpm boundaries` — ok. `npx biome check .` — 2160 files, no fixes.
- `npx vitest run tests/integration/payments/ tests/integration/phone_api/pay_links.test.ts tests/unit/delivery/draft_check.test.ts tests/unit/payments tests/unit/spam/screen.test.ts tests/unit/receptionist/spam_screen.test.ts tests/integration/leadintake tests/integration/livecalls/chat_takeover.test.ts tests/integration/http/admin_approvals.test.ts tests/integration/http/admin_approvals_mend.test.ts` — 17 files, 226 tests pass.
- `npx vitest run tests/integration/phone_api/push.test.ts tests/integration/phone_api/settler.test.ts tests/integration/phone_api/v2.test.ts` — 38 pass.
- Full `pnpm check` not run (another full run in a separate worktree).

## Open
FL-417 (restored chat dedupe), FL-418 (a dispute does not cancel the open link), FL-419 (lead emails trust
From without SPF/DKIM/DMARC). Touched `src/cli/phone_api_server.ts` (not on the do-not-touch list).
