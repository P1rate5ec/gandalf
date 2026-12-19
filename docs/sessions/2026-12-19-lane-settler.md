# 2026-12-19 lane settler

Resumed from an agent cut off mid-work; its uncommitted work (minute tick, lead-won, review retention,
their tests) was checked, found sound and green, and committed as it was. Usage was not started; built here.

## Built

- FL-272 background settler: `settleAnswersTick` in `src/services/office/quote_answers.ts`, run by
  `OwnerDay.tick` (`src/owner/day.ts`) and by `ownerMinuteTick` (`src/services/owner/minute_tick.ts`)
  on the phone API's 60-second timer (`src/cli/phone_api_server.ts`). `src/cli/owner_server.ts` untouched.
- FL-273 Mark lead won: `src/services/office/lead_won.ts`; `GET /estimates/:id` `suggestion` and
  `POST /estimates/:id/lead-won` (`src/owner/phone_api/routes_v2_office.ts`); phone card and one tap in
  `mobile/src/screens/EstimateScreen.tsx`.
- Usage: `src/services/owner/usage.ts`, `src/owner/phone_api/routes_usage.ts` (registered in
  `src/owner/phone_api/app.ts`); phone `mobile/src/screens/UsageScreen.tsx`, `mobile/src/app/usage.tsx`,
  More entry (`mobile/src/lib/moreMenu.ts`), Today warning (`mobile/src/screens/TodayScreen.tsx`),
  client and mock (`mobile/src/api/usage.ts`, `client.ts`, `mock.ts`, `types.ts`).
- FL-310 age purge: `src/services/reviews/retention.ts`, `retention.review_days` in
  `src/config/business.ts`, `pnpm retention:purge` line (`src/cli/retention_purge.ts`), read-side skip and
  purge in `src/services/reviews/sync.ts`.

## Proof (each run alone)

- `npx vitest run tests/integration/office/quote_settler.test.ts tests/integration/phone_api/settler.test.ts tests/integration/reviews/retention.test.ts tests/unit/config/business.test.ts` 37/37 (before the usage route test was added; settler.test.ts is now 4/4)
- `npx vitest run tests/integration/owner/usage.test.ts` 4/4
- `npx vitest run tests/integration/phone_api/settler.test.ts` 4/4
- Related: retention_purge (2 files) 8/8, reviews 15/15, office/quotes 17/17, owner/day 10/10,
  phone_api/quotes 18/18, phone_api/reviews 8/8
- `cd mobile && npx tsc --noEmit` clean; `npx jest src/__tests__/settler.test.tsx` 9/9; quotes, redesign,
  a11y, field, render_budget, screens, pushvoice, perf 140/140
- `pnpm typecheck` clean, `pnpm boundaries` ok, biome clean on changed server files

## Left

FL-380 to FL-383 (docs/limitations.md). D-183, D-184.
