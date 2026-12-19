# 2026-12-19 lane leadintake

Resumed a lane cut off by a usage limit. The previous agent left uncommitted domain code (lead_email,
service_area, spam, pricing/trip_fee, migration 0034, finalize screening) with unit tests passing but a broken
typecheck (`inspection.ts` imports). Its edit to the client's `config/business/business.yaml` (a comment
block) was reverted; the file is unchanged on this branch.

## Built
- Domain (kept, reviewed): `src/domain/lead_email/`, `src/domain/lead/source.ts`, `src/domain/service_area/`,
  `src/domain/spam/`, `src/domain/pricing/trip_fee.ts`; config schema `service_area`, `lead_intake`, `spam`
  in `src/config/business.ts`; migration `0034_leadintake` (`leads.source`, `calls.spam_reason`,
  `blocked_numbers`), checked with `pnpm db:generate` ("No schema changes").
- Gmail import (`src/services/connections/sync.ts`): notification mails become leads for the customer in the
  body; no drafted reply to a marketplace. `src/services/intake.ts` records phone/website as source.
- Spam: `src/services/spam_screen.ts`, `src/receptionist/finalize.ts` (screen on end),
  `src/services/owner/blocked_numbers.ts`, text-back skips spam (`follow_ups/builders_calls.ts`), reports
  leave spam leads out (`reports/report.ts`), inspection lists too.
- Phone API `src/owner/phone_api/routes_spam.ts` (block, unblock, not-spam) registered from `routes_v2.ts`;
  `spam` on call list and call view; `source`/`source_words` on `/leads`.
- Public tool `src/tools/public/check_service_area.ts` (tier 0), roster and tool-count tests updated.
- CRM: Source column on leads and contact pages; report cell lists sources.
- Mobile: call screen block/unblock/not-spam card, Spam pill in calls list, lead source on leads list,
  report "By email from"; mock and types; `mobile/src/lib/refusals.ts` shows the server's words for
  `urgent_call`/`no_number`.
- Docs: `docs/mobile/api-contract.md` (leadintake section), `config/business/README.md` rows,
  `docs/limitations.md`, `knowledge/decisions.md` D-187, D-188.

## Proof
- `npx vitest run tests/unit/lead_email tests/unit/service_area tests/unit/spam tests/unit/receptionist/spam_screen.test.ts tests/integration/leadintake` — 8 files, 93 passed.
- Related existing: connections/services + contacts_intake (56 passed), phone_api/v2 + reports/report +
  follow_ups/due_control (35 passed), admin_tables/views/reviews (57 passed), public_scope, prompt,
  tool_speech, registry (64 passed), strict_tools_registry + w2_r3_public_list_frozen (13 passed), six
  receptionist ending tests (54 passed).
- Mobile: `npx tsc --noEmit` clean; `npx jest src/__tests__/call_spam.test.tsx src/__tests__/screens_v2.test.tsx` (26 passed), a11y + reviews + client (142 passed).
- `pnpm typecheck`, `pnpm boundaries`, `npx biome check <changed files>` clean.
- New integration tests were run against the old code with the change stashed: they fail there.

## Left
FL-400, FL-405, FL-407, FL-408, FL-409 (see docs/limitations.md). Full `pnpm check` not run (shared CPU).
